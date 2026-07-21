import { computeEquityCurve, nyCalendarDate } from "@/lib/portfolio";
import { createClient } from "@supabase/supabase-js";
import type {
  AiTradingLlmRow,
  AiTradingOrderRow,
  AiTradingRow,
  AlpacaAccountRow,
  AlpacaCurrentHoldingRow,
  AlpacaEquityTickRow,
  AlpacaPositionRow,
  Candle15Row,
  Candle1dRow,
  TickerAnalysis,
  TickerRow,
} from "@/lib/types";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

if (!url || !anon) {
  throw new Error("Missing Supabase env vars: NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY");
}

export const supabase = createClient(url, anon);

const CANDLE15_PAGE_SIZE = 1000;
const CANDLE1D_PAGE_SIZE = 1000;
const IN_QUERY_TICKER_CHUNK = 60;

/** Daily OHLC candles for multiple tickers since `sinceIso` (paginated per chunk). */
export async function getCandles1daySinceBulk(
  symbols: string[],
  sinceIso: string,
): Promise<{ ticker: string; timestamp: string; close: number }[]> {
  const unique = [...new Set(symbols.map((s) => s.toUpperCase()))].filter(Boolean);
  const out: { ticker: string; timestamp: string; close: number }[] = [];

  for (let i = 0; i < unique.length; i += IN_QUERY_TICKER_CHUNK) {
    const chunk = unique.slice(i, i + IN_QUERY_TICKER_CHUNK);
    let from = 0;
    for (;;) {
      const { data, error } = await supabase
        .from("candles_1day")
        .select("ticker,timestamp,close")
        .in("ticker", chunk)
        .gte("timestamp", sinceIso)
        .order("timestamp", { ascending: true })
        .range(from, from + CANDLE1D_PAGE_SIZE - 1);
      if (error) throw error;
      const page = (data ?? []) as { ticker: string; timestamp: string; close: number | null }[];
      for (const row of page) {
        const cl = Number(row.close ?? NaN);
        if (!Number.isFinite(cl)) continue;
        out.push({ ticker: String(row.ticker).toUpperCase(), timestamp: row.timestamp, close: cl });
      }
      if (page.length < CANDLE1D_PAGE_SIZE) break;
      from += CANDLE1D_PAGE_SIZE;
    }
  }

  return out;
}

/** Pull all `candles_15min` rows with `.range` paging (PostgREST default max rows). */
async function fetchCandles15PagedForTicker(tickerUpper: string, sinceIso: string): Promise<Candle15Row[]> {
  const rows: Candle15Row[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("candles_15min")
      .select("ticker,timestamp,open,high,low,close,volume")
      .eq("ticker", tickerUpper)
      .gte("timestamp", sinceIso)
      .order("timestamp", { ascending: true })
      .range(from, from + CANDLE15_PAGE_SIZE - 1);
    if (error) throw error;
    const page = (data ?? []) as Candle15Row[];
    rows.push(...page);
    if (page.length < CANDLE15_PAGE_SIZE) break;
    from += CANDLE15_PAGE_SIZE;
  }
  return rows;
}

export async function getLatestAnalysis(): Promise<AiTradingLlmRow | null> {
  const { data, error } = await supabase.from("ai_trading_llm").select("*").order("as_of", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return (data as AiTradingLlmRow) ?? null;
}

export async function getLlmHistory() {
  const { data, error } = await supabase
    .from("ai_trading_llm")
    .select("as_of,final_weights,final_cash_weight,market_regime,market_narrative,portfolio_narrative,trade_plan_narrative,ticker_analyses")
    .order("as_of", { ascending: true });
  if (error) throw error;
  return (data ?? []) as AiTradingLlmRow[];
}

const RECENT_LLM_WEIGHT_ROWS = 720;

/** Recent runs only (`as_of` + `final_weights`) for ticker weight overlay — avoids full-table wide payloads. */
export async function getRecentLlmWeightHistory(
  limit = RECENT_LLM_WEIGHT_ROWS,
): Promise<Pick<AiTradingLlmRow, "as_of" | "final_weights">[]> {
  const { data, error } = await supabase
    .from("ai_trading_llm")
    .select("as_of,final_weights")
    .order("as_of", { ascending: false })
    .limit(limit);
  if (error) throw error;
  const rows = (data ?? []) as Pick<AiTradingLlmRow, "as_of" | "final_weights">[];
  return rows.slice().reverse();
}

export async function getTickerMetaRow(symbolUpper: string): Promise<TickerRow | null> {
  const upper = symbolUpper.toUpperCase();
  const { data, error } = await supabase.from("tickers").select("*").eq("symbol", upper).maybeSingle();
  if (error) throw error;
  return (data as TickerRow | null) ?? null;
}

/** `tickers.primary_key` is `symbol` — do not select a nonexistent `id` column (PostgREST surfaces that as flaky RSC errors). */
export async function getActiveTickerCount(): Promise<number> {
  const { count, error } = await supabase
    .from("tickers")
    .select("symbol", { count: "exact", head: true })
    .eq("active", true);
  if (error) throw error;
  return typeof count === "number" && count > 0 ? count : 0;
}

/** Per-day equity from Alpaca account snapshots (read-only). */
export async function getAccountEquityCurve(): Promise<{ time: string; value: number }[]> {
  const { data, error } = await supabase
    .from("alpaca_account_snapshots")
    .select("as_of,equity")
    .order("as_of", { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as { as_of: string; equity: number | null }[];
  return rows
    .filter((r) => r.equity != null && Number(r.equity) > 0)
    .map((r) => ({ time: r.as_of.slice(0, 10), value: Math.round(Number(r.equity) * 100) / 100 }));
}

/** Equity curve from `ai_trading_llm` weights + `candles_1day` when Alpaca snapshots are unavailable. */
export async function getComputedEquityCurve(initialCapital = 100_000): Promise<{ time: string; value: number }[]> {
  const { data: llmRows, error: e1 } = await supabase
    .from("ai_trading_llm")
    .select("as_of,final_weights,final_cash_weight")
    .order("as_of", { ascending: true });
  if (e1) throw e1;
  const dailyWeights = (llmRows ?? []) as Pick<AiTradingLlmRow, "as_of" | "final_weights" | "final_cash_weight">[];
  if (dailyWeights.length === 0) return [];

  const firstDate = dailyWeights[0].as_of.slice(0, 10);
  const { data: candleRows, error: e2 } = await supabase
    .from("candles_1day")
    .select("ticker,timestamp,close")
    .gte("timestamp", `${firstDate}T00:00:00.000Z`)
    .order("timestamp", { ascending: true });
  if (e2) throw e2;

  const candles = (candleRows ?? []).map((c) => ({
    ticker: String(c.ticker).toUpperCase(),
    timestamp: c.timestamp,
    close: Number(c.close ?? 0),
  }));
  return computeEquityCurve(dailyWeights, candles, initialCapital);
}

export async function getAllAccountSnapshots(): Promise<AlpacaAccountRow[]> {
  const { data, error } = await supabase.from("alpaca_account_snapshots").select("*").order("as_of", { ascending: true });
  if (error) throw error;
  return (data ?? []) as AlpacaAccountRow[];
}

export async function getLatestAccountSnapshot(): Promise<AlpacaAccountRow | null> {
  const { data, error } = await supabase.from("alpaca_account_snapshots").select("*").order("as_of", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return (data as AlpacaAccountRow) ?? null;
}

/** Equity ticks from `alpaca_account_equity_ticks` (alpaca-account-tick-2m job). */
export async function getAlpacaEquityTicksSince(sinceIso: string): Promise<AlpacaEquityTickRow[]> {
  const { data, error } = await supabase
    .from("alpaca_account_equity_ticks")
    .select("sampled_at,equity,portfolio_value,cash,raw")
    .gte("sampled_at", sinceIso)
    .order("sampled_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as AlpacaEquityTickRow[];
}

export async function getLatestAlpacaEquityTick(): Promise<AlpacaEquityTickRow | null> {
  const { data, error } = await supabase
    .from("alpaca_account_equity_ticks")
    .select("sampled_at,equity,portfolio_value,cash,raw")
    .order("sampled_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as AlpacaEquityTickRow) ?? null;
}

/** Latest-only Alpaca holdings mirror, refreshed every ~2 minutes by `sync-alpaca-account-tick`. */
export async function getCurrentAlpacaHoldings(): Promise<AlpacaCurrentHoldingRow[]> {
  const { data, error } = await supabase
    .from("alpaca_current_holdings")
    .select("*")
    .order("symbol", { ascending: true });
  if (error) throw error;
  return (data ?? []) as AlpacaCurrentHoldingRow[];
}

/** Single-symbol row from `alpaca_current_holdings` (same source as dashboard holdings table). */
export async function getCurrentAlpacaHolding(symbol: string): Promise<AlpacaCurrentHoldingRow | null> {
  const upper = symbol.toUpperCase();
  const { data, error } = await supabase.from("alpaca_current_holdings").select("*").eq("symbol", upper).maybeSingle();
  if (error) throw error;
  return (data as AlpacaCurrentHoldingRow | null) ?? null;
}

/** Latest batch of position snapshots (same `as_of` as the most recent row). */
export async function getLatestPositions(): Promise<AlpacaPositionRow[]> {
  const { data: latest, error: e1 } = await supabase
    .from("alpaca_position_snapshots")
    .select("as_of")
    .order("as_of", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (e1) throw e1;
  const asOf = latest?.as_of;
  if (!asOf) return [];
  const { data, error } = await supabase.from("alpaca_position_snapshots").select("*").eq("as_of", asOf).order("symbol", { ascending: true });
  if (error) throw error;
  return (data ?? []) as AlpacaPositionRow[];
}

/** 15m candles for symbols since `sinceIso` (UTC); batched `.in()` and paged `.range()` for full rows. */
export async function getIntradayCandles15m(symbols: string[], sinceIso: string): Promise<Candle15Row[]> {
  const unique = [...new Set(symbols.map((s) => s.toUpperCase()))].filter(Boolean);
  if (unique.length === 0) return [];
  const out: Candle15Row[] = [];

  for (let i = 0; i < unique.length; i += IN_QUERY_TICKER_CHUNK) {
    const chunk = unique.slice(i, i + IN_QUERY_TICKER_CHUNK);
    let from = 0;
    for (;;) {
      const { data, error } = await supabase
        .from("candles_15min")
        .select("ticker,timestamp,open,high,low,close,volume")
        .in("ticker", chunk)
        .gte("timestamp", sinceIso)
        .order("timestamp", { ascending: true })
        .range(from, from + CANDLE15_PAGE_SIZE - 1);
      if (error) throw error;
      const page = (data ?? []) as Candle15Row[];
      out.push(...page);
      if (page.length < CANDLE15_PAGE_SIZE) break;
      from += CANDLE15_PAGE_SIZE;
    }
  }

  out.sort((a, b) => {
    const ta = new Date(a.timestamp).getTime();
    const tb = new Date(b.timestamp).getTime();
    if (ta !== tb) return ta - tb;
    return String(a.ticker ?? "").localeCompare(String(b.ticker ?? ""));
  });
  return out;
}

/** Build `{ time, value }` series of risk-adjusted target weight for one ticker across `as_of` dates (`final_weights`). */
export function llmWeightTimeseries(llmHistory: Pick<AiTradingLlmRow, "as_of" | "final_weights">[], ticker: string): { time: string; value: number }[] {
  const sym = ticker.toUpperCase();
  const out: { time: string; value: number }[] = [];
  for (const row of llmHistory) {
    const w = row.final_weights?.[sym];
    if (w == null) continue;
    const v = Number(w);
    if (!Number.isFinite(v)) continue;
    out.push({ time: row.as_of.slice(0, 10), value: v });
  }
  return out;
}

export async function getLatestHoldings(): Promise<{
  asOf: string;
  holdings: AiTradingRow[];
  llm: AiTradingLlmRow | null;
}> {
  const latest = await getLatestAnalysis();
  if (latest?.as_of) {
    const { data, error } = await supabase
      .from("ai_trading")
      .select("*")
      .eq("as_of", latest.as_of)
      .order("portfolio_weight", { ascending: false });
    if (error) throw error;
    return { asOf: latest.as_of, holdings: (data ?? []) as AiTradingRow[], llm: latest };
  }

  const { data: latestRow, error: e2 } = await supabase
    .from("ai_trading")
    .select("as_of")
    .order("as_of", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (e2) throw e2;
  const asOf = latestRow?.as_of ?? new Date().toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("ai_trading")
    .select("*")
    .eq("as_of", asOf)
    .order("portfolio_weight", { ascending: false });
  if (error) throw error;
  return { asOf, holdings: (data ?? []) as AiTradingRow[], llm: null };
}

/** Approximate daily return from last two daily closes per ticker (for holdings P&L when no broker position). */
export async function getTickerDayMovePct(tickers: string[]): Promise<Record<string, number>> {
  const symbols = [...new Set(tickers.map((t) => t.toUpperCase()))].filter(Boolean);
  if (symbols.length === 0) return {};

  const since = new Date();
  since.setDate(since.getDate() - 14);

  const { data, error } = await supabase
    .from("candles_1day")
    .select("ticker,timestamp,close")
    .in("ticker", symbols)
    .gte("timestamp", since.toISOString())
    .order("timestamp", { ascending: true });
  if (error) throw error;

  const byTicker = new Map<string, { date: string; close: number }[]>();
  for (const row of data ?? []) {
    const sym = String(row.ticker).toUpperCase();
    const date = row.timestamp.slice(0, 10);
    const close = Number(row.close ?? 0);
    if (!Number.isFinite(close) || close <= 0) continue;
    const arr = byTicker.get(sym) ?? [];
    arr.push({ date, close });
    byTicker.set(sym, arr);
  }

  const out: Record<string, number> = {};
  for (const [sym, arr] of byTicker) {
    if (arr.length < 2) continue;
    const prev = arr[arr.length - 2]!;
    const last = arr[arr.length - 1]!;
    if (prev.close > 0) out[sym] = (last.close - prev.close) / prev.close;
  }
  return out;
}

export async function getRecentTrades(limit = 10) {
  const { data, error } = await supabase.from("ai_trading_orders").select("*").order("submitted_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data ?? []) as AiTradingOrderRow[];
}

export async function getTickers() {
  const { data, error } = await supabase.from("tickers").select("*").eq("active", true).order("sort_order", { ascending: true });
  if (error) throw error;
  return (data ?? []) as TickerRow[];
}

export function llmMultiplierMap(analyses: TickerAnalysis[] | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of analyses ?? []) {
    const symbol = String(item.ticker ?? item.symbol ?? "").toUpperCase();
    if (!symbol) continue;
    const mult = Number(item.llm_risk_multiplier ?? 1);
    out[symbol] = Number.isFinite(mult) ? mult : 1;
  }
  return out;
}

/** ~40 calendar days covers 1M window (~30 trading days worth of bars) plus buffer for filters. */
const TICKER_PAGE_15M_LOOKBACK_DAYS = 40;

export async function getTickerPageData(symbol: string) {
  const upper = symbol.toUpperCase();
  const nyToday = nyCalendarDate();
  const sinceIso = new Date(Date.now() - TICKER_PAGE_15M_LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const [
    { data: candles, error: candlesErr },
    { data: trades, error: tradesErr },
    { data: weights, error: weightsErr },
    latestLlm,
    llmWeightHistory,
    tickerMetaRow,
    activeTickerCount,
    candles15,
    currentHolding,
  ] = await Promise.all([
    supabase.from("candles_1day").select("timestamp,open,high,low,close,volume,ticker").eq("ticker", upper).order("timestamp", { ascending: true }),
    supabase
      .from("ai_trading_orders")
      .select("*")
      .eq("ticker", upper)
      .eq("status", "filled")
      .order("submitted_at", { ascending: false, nullsFirst: false })
      .order("as_of", { ascending: false }),
    supabase
      .from("ai_trading")
      .select("as_of,portfolio_weight,agent0_score,agent1_score,agent2_score,combined_score,ticker")
      .eq("ticker", upper)
      .order("as_of", { ascending: true }),
    getLatestAnalysis(),
    getRecentLlmWeightHistory(RECENT_LLM_WEIGHT_ROWS),
    getTickerMetaRow(upper),
    getActiveTickerCount(),
    fetchCandles15PagedForTicker(upper, sinceIso),
    getCurrentAlpacaHolding(upper),
  ]);

  if (candlesErr) throw candlesErr;
  if (tradesErr) throw tradesErr;
  if (weightsErr) throw weightsErr;

  const tickerMeta = tickerMetaRow;
  const analysis = (latestLlm?.ticker_analyses ?? []).find((a) => String(a.ticker ?? a.symbol ?? "").toUpperCase() === upper) ?? null;
  const llmWeightOverlay = llmWeightTimeseries(llmWeightHistory, upper);
  const baselineWeight = activeTickerCount > 0 ? 1 / activeTickerCount : 1 / 17;

  return {
    candles: (candles ?? []) as Candle1dRow[],
    candles15: (candles15 ?? []) as Candle15Row[],
    trades: (trades ?? []) as AiTradingOrderRow[],
    weights: (weights ?? []) as AiTradingRow[],
    tickerMeta,
    latestLlm,
    analysis,
    llmWeightOverlay,
    currentHolding,
    nyToday,
    baselineWeight,
  };
}
