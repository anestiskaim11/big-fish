/**
 * Daily ensemble inference orchestrator.
 *
 * Pulls the last 450 calendar days of `candles_1day` for every active ticker,
 * posts the OHLCV bundle to the Modal endpoint defined in `api.py`, and stores
 * one row per ticker in `ai_trading` (upsert on `(as_of, ticker)`).
 * `as_of` is the **New York** calendar date (not Modal’s last-bar date) so it
 * matches `run-ai-llm-analysis`, which loads rows by the same NY date.
 *
 * Invoked daily by the `run-ai-trading-daily` pg_cron job (13:00 UTC Mon-Fri).
 */
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MODAL_API_URL = Deno.env.get("MODAL_API_URL")!;

const HISTORY_DAYS = 450;
const MIN_BARS_REQUIRED = 300;
const MODAL_TIMEOUT_MS = 120_000;
const CANDLES_PAGE_SIZE = 1000;

interface CandleRow {
  ticker: string;
  timestamp: string;
  open: string | number;
  high: string | number;
  low: string | number;
  close: string | number;
  volume: string | number;
}

interface PredictTicker {
  symbol: string;
  agent0_score: number;
  agent1_score: number;
  agent2_score: number;
  combined_score: number;
  portfolio_weight: number;
}

interface PredictResponse {
  as_of: string;
  combiner_weights: { agent0: number; agent1: number; agent2: number };
  cash_weight: number;
  tickers: PredictTicker[];
}

function jsonError(code: string, status: number, extra: unknown): Response {
  console.error(code, extra);
  return new Response(
    JSON.stringify({ ok: false, error: code, detail: extra }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

/**
 * UTC instant corresponding to the most recent NY-midnight (start of today in
 * America/New_York). Candles in `candles_1day` strictly before this instant
 * cover yesterday's close and earlier.
 */
function nyMidnightUtc(now: Date): Date {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = fmt.formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return new Date(`${get("year")}-${get("month")}-${get("day")}T00:00:00-04:00`);
}

/** YYYY-MM-DD in America/New_York — used for `ai_trading.as_of` (aligns with LLM job). */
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

async function loadCandles(
  sb: ReturnType<typeof createClient>,
  symbols: string[],
  startCutoff: Date,
  nyTodayMidnight: Date,
): Promise<{ bars: CandleRow[] | null; error: unknown }> {
  const bars: CandleRow[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await sb
      .from("candles_1day")
      .select("ticker, timestamp, open, high, low, close, volume")
      .in("ticker", symbols)
      .gte("timestamp", startCutoff.toISOString())
      .lt("timestamp", nyTodayMidnight.toISOString())
      .order("timestamp", { ascending: true })
      .range(from, from + CANDLES_PAGE_SIZE - 1);

    if (error) return { bars: null, error };
    if (!data?.length) break;

    bars.push(...(data as CandleRow[]));
    if (data.length < CANDLES_PAGE_SIZE) break;
    from += CANDLES_PAGE_SIZE;
  }

  return { bars, error: null };
}

Deno.serve(async (_req) => {
  if (!MODAL_API_URL) {
    return jsonError("modal_api_url_unset", 500, "Set MODAL_API_URL secret");
  }

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);
  const runId = crypto.randomUUID();

  const { data: tickerRows, error: tErr } = await sb
    .from("tickers")
    .select("symbol")
    .eq("active", true)
    .order("sort_order", { ascending: true });
  if (tErr || !tickerRows) {
    return jsonError("ticker_load_failed", 500, tErr);
  }
  const symbols = tickerRows.map((r) => r.symbol as string);

  const nyTodayMidnight = nyMidnightUtc(new Date());
  const startCutoff = new Date(
    nyTodayMidnight.getTime() - HISTORY_DAYS * 86_400_000,
  );

  const { bars, error: bErr } = await loadCandles(
    sb,
    symbols,
    startCutoff,
    nyTodayMidnight,
  );
  if (bErr || !bars) {
    return jsonError("candles_load_failed", 500, bErr);
  }

  const ohlcv: Record<string, Array<Record<string, number | string>>> = {};
  for (const sym of symbols) ohlcv[sym] = [];
  for (const row of bars) {
    const ts = String(row.timestamp);
    ohlcv[row.ticker].push({
      date: ts.slice(0, 10),
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close),
      volume: Number(row.volume),
    });
  }

  const undersized = symbols
    .map((s) => ({ symbol: s, bars: ohlcv[s].length }))
    .filter((x) => x.bars < MIN_BARS_REQUIRED);
  if (undersized.length > 0) {
    return jsonError("insufficient_history", 502, {
      required: MIN_BARS_REQUIRED,
      undersized,
    });
  }

  let modalResponse: Response;
  try {
    modalResponse = await fetch(MODAL_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ohlcv }),
      signal: AbortSignal.timeout(MODAL_TIMEOUT_MS),
    });
  } catch (err) {
    return jsonError("modal_fetch_failed", 502, String(err));
  }
  if (!modalResponse.ok) {
    const detail = await modalResponse.text();
    return jsonError("modal_inference_failed", 502, {
      status: modalResponse.status,
      detail,
    });
  }

  const result = (await modalResponse.json()) as PredictResponse;
  if (!result || !result.tickers || !result.combiner_weights) {
    return jsonError("modal_response_malformed", 502, result);
  }

  const w = result.combiner_weights;
  const asOfNy = nyCalendarDateIso();
  const rows = result.tickers.map((t) => ({
    run_id: runId,
    as_of: asOfNy,
    ticker: t.symbol,
    agent0_score: t.agent0_score,
    agent1_score: t.agent1_score,
    agent2_score: t.agent2_score,
    combined_score: t.combined_score,
    combiner_weight_agent0: w.agent0,
    combiner_weight_agent1: w.agent1,
    combiner_weight_agent2: w.agent2,
    portfolio_weight: t.portfolio_weight,
    cash_weight: result.cash_weight,
  }));

  const { error: upErr } = await sb
    .from("ai_trading")
    .upsert(rows, { onConflict: "as_of,ticker" });
  if (upErr) {
    return jsonError("ai_trading_upsert_failed", 500, upErr);
  }

  return new Response(
    JSON.stringify({
      ok: true,
      run_id: runId,
      as_of: asOfNy,
      rows_written: rows.length,
      combiner_weights: w,
      cash_weight: result.cash_weight,
    }),
    { headers: { "Content-Type": "application/json" } },
  );
});
