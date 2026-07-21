/**
 * Manually resend rejected or pending orders from `ai_trading_orders` to Alpaca.
 *
 * Call with no body (or `{}`) to retry today's rejected orders.
 * Call with `{ "as_of": "2026-05-05" }` to target a specific date.
 * Call with `{ "as_of": "2026-05-05", "tickers": ["XLE","MSFT"] }` to retry
 * specific tickers only.
 * Call with `{ "as_of": "2026-05-05", "status_filter": ["rejected","pending"] }`
 * to control which order statuses are retried (default: ["rejected"]).
 *
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (auto),
 *          ALPACA_API_KEY, ALPACA_API_SECRET, ALPACA_BASE_URL (paper default).
 */
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALPACA_API_KEY = Deno.env.get("ALPACA_API_KEY")!;
const ALPACA_API_SECRET = Deno.env.get("ALPACA_API_SECRET")!;
const ALPACA_BASE_URL = Deno.env.get("ALPACA_BASE_URL") ??
  "https://paper-api.alpaca.markets";

/* ─── util ─────────────────────────────────────────────────── */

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

/* ─── Alpaca ───────────────────────────────────────────────── */

function alpacaHeaders(): Record<string, string> {
  return {
    "APCA-API-KEY-ID": ALPACA_API_KEY,
    "APCA-API-SECRET-KEY": ALPACA_API_SECRET,
    "Content-Type": "application/json",
  };
}

interface StoredOrder {
  id: number;
  run_id: string;
  as_of: string;
  ticker: string;
  side: "buy" | "sell";
  qty: number;
  order_type: "market" | "limit";
  time_in_force: "day" | "gtc";
  limit_price: number | null;
  status: string;
  error_message: string | null;
}

async function submitOrder(
  order: StoredOrder,
): Promise<Record<string, unknown>> {
  const effectiveOrderType =
    order.order_type === "limit" && order.limit_price != null
      ? "limit"
      : "market";

  const body: Record<string, unknown> = {
    symbol: order.ticker,
    qty: String(order.qty),
    side: order.side,
    type: effectiveOrderType,
    time_in_force: order.time_in_force,
  };
  if (effectiveOrderType === "limit" && order.limit_price != null) {
    body.limit_price = String(order.limit_price);
  }

  const res = await fetch(`${ALPACA_BASE_URL}/v2/orders`, {
    method: "POST",
    headers: alpacaHeaders(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await res.json();
  if (!res.ok) {
    throw new Error(JSON.stringify(j));
  }
  return j as Record<string, unknown>;
}

/* ─── HTTP ────────────────────────────────────────────────── */

Deno.serve(async (req) => {
  if (!ALPACA_API_KEY || !ALPACA_API_SECRET) {
    return jsonError("alpaca_keys_unset", 500, "Set ALPACA_API_KEY and ALPACA_API_SECRET");
  }

  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text) body = JSON.parse(text);
  } catch {
    return jsonError("invalid_json_body", 400, "Request body must be valid JSON");
  }

  const asOf = typeof body.as_of === "string" ? body.as_of : nyCalendarDateIso();
  const tickerFilter = Array.isArray(body.tickers)
    ? (body.tickers as string[]).map((t) => String(t).toUpperCase())
    : null;
  const statusFilter = Array.isArray(body.status_filter)
    ? (body.status_filter as string[])
    : ["rejected"];

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);

  let query = sb
    .from("ai_trading_orders")
    .select("*")
    .eq("as_of", asOf)
    .in("status", statusFilter)
    .order("id", { ascending: true });

  if (tickerFilter && tickerFilter.length > 0) {
    query = query.in("ticker", tickerFilter);
  }

  const { data: orders, error: loadErr } = await query;
  if (loadErr) {
    return jsonError("orders_load_failed", 500, loadErr);
  }
  if (!orders || orders.length === 0) {
    return new Response(
      JSON.stringify({
        ok: true,
        as_of: asOf,
        status_filter: statusFilter,
        message: "No orders found matching the filter.",
        retried: 0,
        results: [],
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }

  const results: Array<{
    id: number;
    ticker: string;
    side: string;
    qty: number;
    order_type: string;
    status: string;
    alpaca_order_id?: string;
    error?: string;
  }> = [];

  for (const raw of orders as StoredOrder[]) {
    try {
      const alpacaOrder = await submitOrder(raw);
      const oid = alpacaOrder.id != null ? String(alpacaOrder.id) : null;
      const st = alpacaOrder.status != null ? String(alpacaOrder.status) : "submitted";

      await sb.from("ai_trading_orders").update({
        alpaca_order_id: oid,
        status: st,
        error_message: null,
        order_type: raw.order_type === "limit" && raw.limit_price == null
          ? "market"
          : raw.order_type,
      }).eq("id", raw.id);

      console.log("retry_submitted", { id: raw.id, ticker: raw.ticker, oid });
      results.push({
        id: raw.id,
        ticker: raw.ticker,
        side: raw.side,
        qty: raw.qty,
        order_type: raw.order_type === "limit" && raw.limit_price == null
          ? "market"
          : raw.order_type,
        status: "submitted",
        alpaca_order_id: oid ?? undefined,
      });
    } catch (err) {
      const msg = String(err);
      await sb.from("ai_trading_orders").update({
        status: "rejected",
        error_message: msg,
      }).eq("id", raw.id);

      console.error("retry_rejected", { id: raw.id, ticker: raw.ticker, error: msg });
      results.push({
        id: raw.id,
        ticker: raw.ticker,
        side: raw.side,
        qty: raw.qty,
        order_type: raw.order_type,
        status: "rejected",
        error: msg,
      });
    }
  }

  return new Response(
    JSON.stringify({
      ok: true,
      as_of: asOf,
      status_filter: statusFilter,
      retried: results.length,
      submitted: results.filter((r) => r.status === "submitted").length,
      rejected: results.filter((r) => r.status === "rejected").length,
      results,
    }),
    { headers: { "Content-Type": "application/json" } },
  );
});
