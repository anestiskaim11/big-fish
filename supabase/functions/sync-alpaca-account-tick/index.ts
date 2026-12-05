/**
 * Polls Alpaca GET /v2/account and GET /v2/positions every ~2 min (via pg_cron), appends
 * `alpaca_account_equity_ticks`, upserts `alpaca_account_snapshots` for NY today, and
 * refreshes `alpaca_current_holdings` so the dashboard stays broker-aligned without any
 * local recomputation.
 *
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ALPACA_API_KEY, ALPACA_API_SECRET,
 * ALPACA_BASE_URL (paper default).
 */
import { createClient } from "@supabase/supabase-js";

const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ALPACA_API_KEY = Deno.env.get("ALPACA_API_KEY")!;
const ALPACA_API_SECRET = Deno.env.get("ALPACA_API_SECRET")!;
const ALPACA_BASE_URL = Deno.env.get("ALPACA_BASE_URL") ??
  "https://paper-api.alpaca.markets";

function jsonError(code: string, status: number, detail: unknown): Response {
  console.error(code, detail);
  return new Response(
    JSON.stringify({ ok: false, error: code, detail }),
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

async function getAlpacaAccount(): Promise<Record<string, unknown>> {
  const res = await fetch(`${ALPACA_BASE_URL}/v2/account`, {
    headers: alpacaHeaders(),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`alpaca_account_${res.status}: ${JSON.stringify(j)}`);
  return j as Record<string, unknown>;
}

async function getAlpacaPositions(): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${ALPACA_BASE_URL}/v2/positions`, {
    headers: alpacaHeaders(),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`alpaca_positions_${res.status}: ${JSON.stringify(j)}`);
  return Array.isArray(j) ? (j as Record<string, unknown>[]) : [];
}

function buildAccountSnapshot(
  acc: Record<string, unknown>,
  asOf: string,
): Record<string, unknown> {
  const num = (k: string) => (acc[k] != null ? Number(acc[k]) : null);
  const bool = (k: string) => acc[k] === true || acc[k] === "true";
  return {
    as_of: asOf,
    equity: num("equity"),
    last_equity: num("last_equity"),
    cash: num("cash"),
    buying_power: num("buying_power"),
    portfolio_value: num("portfolio_value"),
    long_market_value: num("long_market_value"),
    short_market_value: num("short_market_value"),
    daytrade_count: acc.daytrade_count != null ? Number(acc.daytrade_count) : null,
    pattern_day_trader: bool("pattern_day_trader"),
    account_blocked: bool("account_blocked"),
    trading_blocked: bool("trading_blocked"),
    raw: acc,
  };
}

function buildCurrentHoldingRow(
  p: Record<string, unknown>,
  syncedAt: string,
): Record<string, unknown> | null {
  const symbol = typeof p.symbol === "string" ? p.symbol.toUpperCase() : null;
  if (!symbol) return null;
  const num = (k: string) => {
    const v = p[k];
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const str = (k: string) => {
    const v = p[k];
    return typeof v === "string" && v.length > 0 ? v : null;
  };
  return {
    symbol,
    synced_at: syncedAt,
    asset_id: str("asset_id"),
    exchange: str("exchange"),
    asset_class: str("asset_class"),
    qty: num("qty"),
    side: str("side"),
    avg_entry_price: num("avg_entry_price"),
    current_price: num("current_price"),
    market_value: num("market_value"),
    cost_basis: num("cost_basis"),
    unrealized_pl: num("unrealized_pl"),
    unrealized_plpc: num("unrealized_plpc"),
    unrealized_intraday_pl: num("unrealized_intraday_pl"),
    unrealized_intraday_plpc: num("unrealized_intraday_plpc"),
    change_today: num("change_today"),
    raw: p,
  };
}

Deno.serve(async (_req) => {
  if (
    !SUPABASE_URL ||
    !SERVICE_KEY ||
    !ALPACA_API_KEY ||
    !ALPACA_API_SECRET
  ) {
    return jsonError("secrets_unset", 500, "Missing Supabase / Alpaca env vars");
  }

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);
  const nyToday = nyCalendarDateIso();

  let account: Record<string, unknown>;
  let positions: Record<string, unknown>[];
  try {
    [account, positions] = await Promise.all([
      getAlpacaAccount(),
      getAlpacaPositions(),
    ]);
  } catch (e) {
    return jsonError("alpaca_load_failed", 502, String(e));
  }

  const equityRaw = Number(account.equity);
  const portfolioRaw = Number(account.portfolio_value ?? account.equity);
  const cashRaw = Number(account.cash ?? 0);
  const equity = Number.isFinite(equityRaw)
    ? Math.round(equityRaw * 100) / 100
    : null;
  const portfolioValue = Number.isFinite(portfolioRaw)
    ? Math.round(portfolioRaw * 100) / 100
    : null;
  const cash = Number.isFinite(cashRaw) ? Math.round(cashRaw * 100) / 100 : null;

  if (equity == null) {
    return jsonError("invalid_equity", 502, { account_keys: Object.keys(account) });
  }

  const syncedAt = new Date().toISOString();
  const holdingRows = positions
    .map((p) => buildCurrentHoldingRow(p, syncedAt))
    .filter((r): r is Record<string, unknown> => r !== null);
  const heldSymbols = holdingRows
    .map((r) => r.symbol)
    .filter((s): s is string => typeof s === "string");

  try {
    // `raw` is NOT NULL with default '{}'; omit to avoid storing full Alpaca account JSON on every tick.
    const { error: tickErr } = await sb.from("alpaca_account_equity_ticks").insert({
      equity,
      portfolio_value: portfolioValue,
      cash,
    });
    if (tickErr) throw tickErr;

    await sb.from("alpaca_account_snapshots").upsert(buildAccountSnapshot(account, nyToday), {
      onConflict: "as_of",
    });

    if (holdingRows.length > 0) {
      const { error: upsertErr } = await sb
        .from("alpaca_current_holdings")
        .upsert(holdingRows, { onConflict: "symbol" });
      if (upsertErr) throw upsertErr;
    }

    // Drop any rows for symbols Alpaca no longer reports as held so the latest-only
    // mirror exactly matches the broker's current positions.
    if (heldSymbols.length > 0) {
      const { error: deleteErr } = await sb
        .from("alpaca_current_holdings")
        .delete()
        .not("symbol", "in", `(${heldSymbols.join(",")})`);
      if (deleteErr) throw deleteErr;
    } else {
      const { error: wipeErr } = await sb
        .from("alpaca_current_holdings")
        .delete()
        .gte("synced_at", "1970-01-01");
      if (wipeErr) throw wipeErr;
    }
  } catch (e) {
    return jsonError("db_write_failed", 500, e);
  }

  return new Response(
    JSON.stringify({
      ok: true,
      sampled_equity: equity,
      ny_as_of: nyToday,
      position_count: holdingRows.length,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
});
