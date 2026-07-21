/**
 * Sync fill data from Alpaca back into ai_trading_orders.
 *
 * Runs 30 min after run-ai-llm-analysis (13:45 UTC Mon–Fri, ≈9:45 ET in EDT).
 * For every today's order that has an alpaca_order_id and is not yet in a
 * terminal state, fetches the live order from Alpaca and patches the DB row
 * with: status, filled_at, filled_price, filled_qty.
 *
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (auto),
 *          ALPACA_API_KEY, ALPACA_API_SECRET, ALPACA_BASE_URL (paper default).
 */
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALPACA_API_KEY = Deno.env.get("ALPACA_API_KEY")!;
const ALPACA_API_SECRET = Deno.env.get("ALPACA_API_SECRET")!;
const ALPACA_BASE_URL =
  Deno.env.get("ALPACA_BASE_URL") ?? "https://paper-api.alpaca.markets";

/** Statuses that mean the order lifecycle is complete — no point re-querying. */
const TERMINAL_STATUSES = new Set([
  "filled",
  "partially_filled",
  "rejected",
  "cancelled",
  "canceled",
  "expired",
  "replaced",
  "done_for_day",
]);

function jsonError(code: string, status: number, extra: unknown): Response {
  console.error(code, extra);
  return new Response(
    JSON.stringify({ ok: false, error: code, detail: extra }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

function nyCalendarDateIso(now: Date = new Date()): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = fmt.formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function alpacaHeaders(): Record<string, string> {
  return {
    "APCA-API-KEY-ID": ALPACA_API_KEY,
    "APCA-API-SECRET-KEY": ALPACA_API_SECRET,
    "Content-Type": "application/json",
  };
}

/**
 * Maps Alpaca's verbose order status vocabulary to the simplified set stored
 * in ai_trading_orders.status. Any unrecognised value falls back to "submitted".
 */
function normalizeAlpacaStatus(raw: string): string {
  switch (raw) {
    case "filled":               return "filled";
    case "partially_filled":     return "partially_filled";
    case "rejected":             return "rejected";
    case "cancelled":
    case "canceled":             return "cancelled";
    case "expired":              return "expired";
    case "replaced":             return "replaced";
    case "new":                  return "new";
    case "accepted":             return "accepted";
    case "accepted_for_bidding": return "accepted_for_bidding";
    case "pending_new":          return "pending_new";
    case "pending_cancel":       return "pending_cancel";
    case "pending_replace":      return "pending_replace";
    case "done_for_day":         return "done_for_day";
    case "held":                 return "held";
    case "stopped":              return "stopped";
    case "suspended":            return "suspended";
    case "calculated":           return "calculated";
    default:                     return "submitted";
  }
}

interface AlpacaOrder {
  id: string;
  status: string;
  filled_at: string | null;
  filled_avg_price: string | null;
  filled_qty: string | null;
}

async function fetchAlpacaOrder(orderId: string): Promise<AlpacaOrder> {
  const res = await fetch(`${ALPACA_BASE_URL}/v2/orders/${encodeURIComponent(orderId)}`, {
    headers: alpacaHeaders(),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await res.json();
  if (!res.ok) {
    throw new Error(`alpaca_order_${res.status}: ${JSON.stringify(j)}`);
  }
  return j as AlpacaOrder;
}

interface OrderRow {
  id: number;
  alpaca_order_id: string;
  status: string;
  ticker: string;
}

Deno.serve(async (_req) => {
  if (!ALPACA_API_KEY || !ALPACA_API_SECRET) {
    return jsonError("alpaca_keys_unset", 500, "Set ALPACA_API_KEY and ALPACA_API_SECRET");
  }

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);
  const today = nyCalendarDateIso();

  // Load today's orders that have a known Alpaca order ID and are not yet terminal.
  const { data: rows, error: fetchErr } = await sb
    .from("ai_trading_orders")
    .select("id, alpaca_order_id, status, ticker")
    .eq("as_of", today)
    .not("alpaca_order_id", "is", null);

  if (fetchErr) {
    return jsonError("db_load_failed", 500, fetchErr);
  }

  const pending = (rows as OrderRow[]).filter(
    (r) => !TERMINAL_STATUSES.has(r.status),
  );

  if (pending.length === 0) {
    return new Response(
      JSON.stringify({ ok: true, as_of: today, synced: 0, message: "no_pending_orders" }),
      { headers: { "Content-Type": "application/json" } },
    );
  }

  const results: Array<{
    id: number;
    ticker: string;
    alpaca_order_id: string;
    status: string;
    error?: string;
  }> = [];

  for (const row of pending) {
    try {
      const order = await fetchAlpacaOrder(row.alpaca_order_id);

      const status = normalizeAlpacaStatus(order.status);
      const filled_at = order.filled_at ?? null;
      const filled_price = order.filled_avg_price != null
        ? Number(order.filled_avg_price)
        : null;
      const filled_qty = order.filled_qty != null
        ? Math.round(Number(order.filled_qty))
        : null;

      const patch: Record<string, unknown> = { status };
      if (filled_at !== null)    patch.filled_at    = filled_at;
      if (filled_price !== null) patch.filled_price = filled_price;
      if (filled_qty !== null)   patch.filled_qty   = filled_qty;

      const { error: updateErr } = await sb
        .from("ai_trading_orders")
        .update(patch)
        .eq("id", row.id);

      if (updateErr) {
        throw new Error(`db_update: ${JSON.stringify(updateErr)}`);
      }

      results.push({ id: row.id, ticker: row.ticker, alpaca_order_id: row.alpaca_order_id, status });
    } catch (err) {
      console.error("sync_fill_error", { id: row.id, ticker: row.ticker, error: String(err) });
      results.push({
        id: row.id,
        ticker: row.ticker,
        alpaca_order_id: row.alpaca_order_id,
        status: row.status,
        error: String(err),
      });
    }
  }

  const errors = results.filter((r) => r.error);
  return new Response(
    JSON.stringify({
      ok: errors.length === 0,
      as_of: today,
      synced: results.length - errors.length,
      errors: errors.length > 0 ? errors : undefined,
      orders: results,
    }),
    {
      status: errors.length > 0 ? 207 : 200,
      headers: { "Content-Type": "application/json" },
    },
  );
});
