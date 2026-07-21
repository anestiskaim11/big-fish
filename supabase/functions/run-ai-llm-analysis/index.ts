/**
 * LLM overlay + Alpaca paper execution for the daily RL ensemble output.
 *
 * 1. Load today's `ai_trading` rows (America/New_York calendar date).
 * 2. Call Claude Sonnet with the CIO prompt + web_search tool in a SINGLE request.
 *    Claude searches for news on top movers inline as part of its analysis.
 * 3. Compute tilt-preserving final weights, upsert `ai_trading_llm`.
 * 4. Unless halted: compute trades vs Alpaca positions, submit orders, upsert `ai_trading_orders`.
 *
 * Single-call design avoids double-billing on the 30k input-token/min rate limit.
 *
 * Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (auto), ANTHROPIC_API_KEY,
 * ALPACA_API_KEY, ALPACA_API_SECRET, ALPACA_BASE_URL (paper default).
 */
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY")!;
const ALPACA_API_KEY = Deno.env.get("ALPACA_API_KEY")!;
const ALPACA_API_SECRET = Deno.env.get("ALPACA_API_SECRET")!;
const ALPACA_BASE_URL = Deno.env.get("ALPACA_BASE_URL") ??
  "https://paper-api.alpaca.markets";
const ALPACA_DATA_URL = Deno.env.get("ALPACA_DATA_URL") ??
  "https://data.alpaca.markets";
const ANTHROPIC_MODEL = Deno.env.get("ANTHROPIC_MODEL") ??
  "claude-sonnet-4-6";

const MIN_TRADE_USD = 100;
const REQUEST_TIMEOUT_MS = Number(Deno.env.get("ANTHROPIC_TIMEOUT_MS") ?? 90_000);
const ANTHROPIC_MAX_RETRIES = Number(Deno.env.get("ANTHROPIC_MAX_RETRIES") ?? 2);
const ANTHROPIC_RETRY_BASE_DELAY_MS = Number(
  Deno.env.get("ANTHROPIC_RETRY_BASE_DELAY_MS") ?? 1_500,
);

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

function nyWeekdayLong(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
  }).format(now);
}

interface ContentBlock {
  type: string;
  text?: string;
}

interface AnthropicMessageResponse {
  content: ContentBlock[];
  stop_reason: string | null;
}

function textFromAnthropicResponse(msg: AnthropicMessageResponse): string {
  return msg.content
    .filter((c): c is ContentBlock & { text: string } =>
      c.type === "text" && typeof c.text === "string"
    )
    .map((c) => c.text)
    .join("");
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const t = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/m.exec(t);
  const inner = fence ? fence[1].trim() : t;
  const start = inner.indexOf("{");
  const end = inner.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no_json_object");
  return JSON.parse(inner.slice(start, end + 1)) as Record<string, unknown>;
}

/* ─── Anthropic ─────────────────────────────────────────────── */

async function anthropicMessages(
  body: Record<string, unknown>,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<AnthropicMessageResponse> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const txt = await res.text();
  if (!res.ok) {
    throw new Error(`anthropic_http_${res.status}: ${txt.slice(0, 500)}`);
  }
  return JSON.parse(txt) as AnthropicMessageResponse;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableAnthropicError(err: unknown): boolean {
  const msg = String(err).toLowerCase();
  const name = err instanceof Error ? err.name.toLowerCase() : "";
  if (name.includes("timeout") || name.includes("abort")) return true;
  if (msg.includes("timed out") || msg.includes("signal timed out")) return true;
  if (msg.includes("anthropic_http_408") || msg.includes("anthropic_http_429")) return true;
  return msg.includes("anthropic_http_5");
}

async function anthropicMessagesWithRetry(
  body: Record<string, unknown>,
): Promise<AnthropicMessageResponse> {
  let attempt = 0;
  let lastErr: unknown = null;
  const maxAttempts = Math.max(1, ANTHROPIC_MAX_RETRIES + 1);

  while (attempt < maxAttempts) {
    const timeoutMs = REQUEST_TIMEOUT_MS + (attempt * 20_000);
    try {
      return await anthropicMessages(body, timeoutMs);
    } catch (err) {
      lastErr = err;
      const retryable = isRetryableAnthropicError(err);
      const isLastAttempt = attempt >= maxAttempts - 1;
      if (!retryable || isLastAttempt) {
        throw err;
      }
      const backoffMs = ANTHROPIC_RETRY_BASE_DELAY_MS * (2 ** attempt);
      console.warn("anthropic_retrying", {
        attempt: attempt + 1,
        max_attempts: maxAttempts,
        timeout_ms: timeoutMs,
        backoff_ms: backoffMs,
        error: String(err),
      });
      await sleep(backoffMs);
    }
    attempt += 1;
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}


const CIO_SYSTEM_PROMPT = `You are the Chief Investment Officer of a systematic trading fund. \
You receive daily output from the Technical Agent ensemble with portfolio weight recommendations \
and pre-fetched news summaries for the top-mover tickers. Use the provided news to inform your analysis.

RULES:
- NEVER flip the Technical Agent direction. Overweight stays overweight (you may reduce the tilt).
- overall_risk_multiplier: 0.5–1.5. Per-ticker llm_risk_multiplier: 0.5–1.5.
- Crisis (flash crash, war, pandemic): set halt_trading=true.
- Narratives: 2–3 sentences, no fluff. Your only sizing lever is scaling tilts via those multipliers (0.5× = strongest cut, 1.5× = strongest add); weights cannot be driven to literal zero by this step. Do not write "zero out", "toward zero", "full exit", or "the Technical Agent's exit from [ticker]"—say reduced/increased tilt or maximum risk reduction (0.5×) instead.
- Final output: ONLY valid JSON, no markdown fences, no preamble, no commentary.

Output this exact JSON structure (one ticker_analyses entry per ticker, all tickers):
{"market_regime":"risk_on|risk_off|transitioning|crisis","regime_confidence":0.0,"overall_risk_multiplier":1.0,"halt_trading":false,"halt_reason":"","market_narrative":"...","portfolio_narrative":"...","trade_plan_narrative":"...","ticker_analyses":[{"ticker":"NVDA","llm_risk_multiplier":1.0,"event_flag":null,"trade_urgency":"normal","order_type":"market","llm_reasoning":"One sentence.","sentiment_score":0.0,"news_summary":"One sentence."}]}`;

/* ─── Validation & weights ─────────────────────────────────── */

interface TickerAnalysisRaw {
  ticker: string;
  llm_risk_multiplier: number;
  event_flag: string | null;
  trade_urgency: string;
  order_type: string;
  llm_reasoning: string;
  sentiment_score: number;
  news_summary: string | null;
}

interface LLMResponseParsed {
  market_regime: string;
  regime_confidence: number | null;
  overall_risk_multiplier: number;
  halt_trading: boolean;
  halt_reason: string;
  market_narrative: string;
  portfolio_narrative: string;
  trade_plan_narrative: string;
  ticker_analyses: TickerAnalysisRaw[];
}

const VALID_REGIMES = new Set(["risk_on", "risk_off", "transitioning", "crisis"]);
const VALID_URGENCY = new Set(["immediate", "normal", "delay"]);
const VALID_ORDER_TYPES = new Set(["market", "limit"]);
const KNOWN_EVENT_FLAGS = new Set([
  "earnings_in_3_days", "ex_dividend", "fda_decision", "fomc", null,
]);

/**
 * Coerce, clamp, and fill-in-the-blanks so that a slightly-off Claude response
 * still produces a valid LLMResponseParsed rather than throwing validation_failed.
 * Only rejects truly unrecoverable responses (no ticker_analyses array, etc).
 */
function sanitizeLLMResponse(
  raw: unknown,
  expectedTickers: Set<string>,
  rlWeights: Record<string, number>,
): LLMResponseParsed {
  if (!raw || typeof raw !== "object") throw new Error("response_not_object");
  const r = raw as Record<string, unknown>;

  const toNum = (v: unknown, fallback: number) =>
    typeof v === "number" ? v : (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const clamp = (v: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, v));
  const toStr = (v: unknown, fallback = "") =>
    typeof v === "string" ? v : fallback;

  // Top-level regime
  const regimeRaw = toStr(r.market_regime, "transitioning");
  const market_regime = VALID_REGIMES.has(regimeRaw) ? regimeRaw : "transitioning";

  const rc = r.regime_confidence != null ? toNum(r.regime_confidence, 0.5) : null;
  const regime_confidence = rc != null ? clamp(rc, 0, 1) : null;

  const overall_risk_multiplier = clamp(toNum(r.overall_risk_multiplier, 1), 0.5, 1.5);

  const halt_trading = r.halt_trading === true || r.halt_trading === "true";
  const halt_reason = toStr(r.halt_reason, "");

  const market_narrative = toStr(r.market_narrative, "No market narrative provided.");
  const portfolio_narrative = toStr(r.portfolio_narrative, "No portfolio narrative provided.");
  const trade_plan_narrative = toStr(r.trade_plan_narrative, "No trade plan provided.");

  if (!Array.isArray(r.ticker_analyses)) throw new Error("no_ticker_analyses_array");

  // Build a lookup from what Claude returned
  const byTicker = new Map<string, Record<string, unknown>>();
  for (const ta of r.ticker_analyses as unknown[]) {
    if (ta && typeof ta === "object") {
      const t = (ta as Record<string, unknown>).ticker;
      if (typeof t === "string" && expectedTickers.has(t)) {
        byTicker.set(t, ta as Record<string, unknown>);
      }
    }
  }

  const ticker_analyses: TickerAnalysisRaw[] = [];
  for (const ticker of expectedTickers) {
    const ta = byTicker.get(ticker) ?? {};

    const mult = clamp(toNum(ta.llm_risk_multiplier, 1), 0.5, 1.5);

    const efRaw = ta.event_flag ?? null;
    const event_flag = (typeof efRaw === "string" && efRaw.length > 0)
      ? efRaw  // accept any non-empty string — store as-is
      : null;

    const urgencyRaw = toStr(ta.trade_urgency, "normal");
    const trade_urgency = VALID_URGENCY.has(urgencyRaw) ? urgencyRaw : "normal";

    const otRaw = toStr(ta.order_type, "market");
    const order_type = VALID_ORDER_TYPES.has(otRaw) ? otRaw : "market";

    const ss = clamp(toNum(ta.sentiment_score, 0), -1, 1);

    ticker_analyses.push({
      ticker,
      llm_risk_multiplier: mult,
      event_flag,
      trade_urgency,
      order_type,
      llm_reasoning: toStr(ta.llm_reasoning, "No reasoning provided."),
      sentiment_score: ss,
      news_summary: ta.news_summary != null ? toStr(ta.news_summary) : null,
    });
  }

  return {
    market_regime,
    regime_confidence,
    overall_risk_multiplier,
    halt_trading,
    halt_reason,
    market_narrative,
    portfolio_narrative,
    trade_plan_narrative,
    ticker_analyses,
  };
}

function computeFinalWeights(
  rlWeights: Record<string, number>,
  overallMultiplier: number,
  tickerMultipliers: Record<string, number>,
): { weights: Record<string, number>; cashWeight: number } {
  const n = Object.keys(rlWeights).length;
  const baseline = 1 / (n + 1);
  const adjusted: Record<string, number> = {};

  for (const [ticker, rlWeight] of Object.entries(rlWeights)) {
    const tilt = rlWeight - baseline;
    const tm = tickerMultipliers[ticker] ?? 1;
    let adjustedTilt = tilt * overallMultiplier * tm;
    if (tilt > 0 && adjustedTilt < 0) adjustedTilt = 0;
    if (tilt < 0 && adjustedTilt > 0) adjustedTilt = 0;
    adjusted[ticker] = Math.max(0, baseline + adjustedTilt);
  }

  let total = Object.values(adjusted).reduce((a, b) => a + b, 0);
  if (total > 1) {
    const s = 1 / total;
    for (const k of Object.keys(adjusted)) adjusted[k] *= s;
    total = 1;
  }
  const cashWeight = Math.max(0, 1 - total);
  return { weights: adjusted, cashWeight };
}

/* ─── Alpaca ───────────────────────────────────────────────── */

interface AlpacaPosition {
  symbol: string;
  qty: string;
  side?: string;
  avg_entry_price?: string;
  current_price: string;
  market_value: string;
  cost_basis?: string;
  unrealized_pl?: string;
  unrealized_plpc?: string;
  change_today?: string;
}

interface TradeInstruction {
  ticker: string;
  side: "buy" | "sell";
  qty: number;
  orderType: "market" | "limit";
  timeInForce: "day" | "gtc";
  limitPrice?: number;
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

async function getAlpacaPositions(): Promise<AlpacaPosition[]> {
  const res = await fetch(`${ALPACA_BASE_URL}/v2/positions`, {
    headers: alpacaHeaders(),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`alpaca_positions_${res.status}: ${JSON.stringify(j)}`);
  return j as AlpacaPosition[];
}

async function getLatestTradePrice(symbol: string): Promise<number> {
  const res = await fetch(
    `${ALPACA_DATA_URL}/v2/stocks/${encodeURIComponent(symbol)}/trades/latest`,
    { headers: alpacaHeaders(), signal: AbortSignal.timeout(15_000) },
  );
  const j = (await res.json()) as { trade?: { p?: number | string } };
  if (!res.ok) return 0;
  const p = j?.trade?.p;
  return p != null ? Number(p) : 0;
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

function buildPositionSnapshot(
  p: AlpacaPosition,
  asOf: string,
): Record<string, unknown> {
  const num = (v: unknown) => (v != null ? Number(v) : null);
  return {
    as_of: asOf,
    symbol: p.symbol,
    qty: num(p.qty),
    side: p.side ?? null,
    avg_entry_price: num(p.avg_entry_price),
    current_price: num(p.current_price),
    market_value: num(p.market_value),
    cost_basis: num(p.cost_basis),
    unrealized_pl: num(p.unrealized_pl),
    unrealized_plpc: num(p.unrealized_plpc),
    change_today: num(p.change_today),
    raw: p as unknown as Record<string, unknown>,
  };
}

async function computeTrades(
  targetWeights: Record<string, number>,
  currentPositions: Record<
    string,
    { qty: number; marketValue: number; currentPrice: number }
  >,
  equity: number,
  minTradeValue: number,
): Promise<TradeInstruction[]> {
  const needPrice = Object.keys(targetWeights).filter((t) =>
    (currentPositions[t]?.currentPrice ?? 0) <= 0
  );
  const fetched = await Promise.all(
    needPrice.map(async (s) => [s, await getLatestTradePrice(s)] as const),
  );
  const extraPx = Object.fromEntries(fetched);

  const trades: TradeInstruction[] = [];
  for (const [ticker, targetWeight] of Object.entries(targetWeights)) {
    const targetValue = equity * targetWeight;
    const cur = currentPositions[ticker];
    const currentValue = cur?.marketValue ?? 0;
    let currentPrice = cur?.currentPrice ?? 0;
    if (currentPrice <= 0) currentPrice = extraPx[ticker] ?? 0;
    if (currentPrice <= 0) continue;
    const diffValue = targetValue - currentValue;
    const diffShares = Math.floor(Math.abs(diffValue) / currentPrice);
    if (diffShares < 1 || Math.abs(diffValue) < minTradeValue) continue;
    trades.push({
      ticker,
      side: diffValue > 0 ? "buy" : "sell",
      qty: diffShares,
      orderType: "market",
      timeInForce: "day",
    });
  }
  trades.sort((a, b) => {
    if (a.side === "sell" && b.side === "buy") return -1;
    if (a.side === "buy" && b.side === "sell") return 1;
    return 0;
  });
  return trades;
}

/**
 * Maps Alpaca's verbose order status vocabulary to the simplified set stored
 * in ai_trading_orders.status. Any unrecognised value falls back to "submitted".
 */
function normalizeAlpacaStatus(raw: string): string {
  switch (raw) {
    case "filled":           return "filled";
    case "partially_filled": return "partially_filled";
    case "rejected":         return "rejected";
    case "cancelled":
    case "canceled":         return "cancelled";
    case "expired":          return "expired";
    case "replaced":         return "replaced";
    case "new":              return "new";
    case "accepted":         return "accepted";
    case "accepted_for_bidding": return "accepted_for_bidding";
    case "pending_new":      return "pending_new";
    case "pending_cancel":   return "pending_cancel";
    case "pending_replace":  return "pending_replace";
    case "done_for_day":     return "done_for_day";
    case "held":             return "held";
    case "stopped":          return "stopped";
    case "suspended":        return "suspended";
    case "calculated":       return "calculated";
    default:                 return "submitted";
  }
}

async function submitAlpacaOrder(
  trade: TradeInstruction,
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {
    symbol: trade.ticker,
    qty: String(trade.qty),
    side: trade.side,
    type: trade.orderType,
    time_in_force: trade.timeInForce,
  };
  if (trade.orderType === "limit" && trade.limitPrice != null) {
    body.limit_price = String(trade.limitPrice);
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

/* ─── Prompt builder ───────────────────────────────────────── */

interface RLRow {
  run_id: string;
  as_of: string;
  ticker: string;
  agent0_score: number;
  agent1_score: number;
  agent2_score: number;
  combined_score: number;
  portfolio_weight: number;
  cash_weight: number;
}

function fmt4(n: number): string {
  return n.toFixed(4);
}

function buildUserPrompt(
  rlRows: RLRow[],
  account: Record<string, unknown>,
  positions: AlpacaPosition[],
  asOf: string,
): string {
  const n = rlRows.length;
  const baseline = 1 / (n + 1);
  const cashW = Number(rlRows[0]?.cash_weight ?? 0);

  const sorted = [...rlRows].sort((a, b) =>
    Number(b.portfolio_weight) - Number(a.portfolio_weight)
  );
  // Compact table: 4 sig-fig numbers to stay well under the token limit
  const tableRows = sorted.map(
    (r) =>
      `${r.ticker} comb=${fmt4(Number(r.combined_score))} w=${fmt4(Number(r.portfolio_weight))}`,
  );

  const posLines = positions.length === 0
    ? "none"
    : positions.map((p) => `${p.symbol} qty=${p.qty} val=$${p.market_value}`).join("; ");

  return (
    `TECHNICAL AGENT OUTPUT ${asOf} (baseline=${fmt4(baseline)}, cash=${fmt4(cashW)}):\n` +
    tableRows.join("\n") +
    `\n\nPORTFOLIO: equity=$${account.equity} bp=$${account.buying_power}\n` +
    `Positions: ${posLines}\n\n` +
    `Output your JSON analysis for ALL ${n} tickers.\n` +
    `Today: ${nyWeekdayLong()}, ${asOf}. Market closes 16:00 ET.`
  );
}

/* ─── Failure row ─────────────────────────────────────────── */

function buildFailureAnalysisRow(
  rlRows: RLRow[],
  reason: string,
  runId: string,
  asOf: string,
): Record<string, unknown> {
  const rlWeights = Object.fromEntries(
    rlRows.map((r) => [r.ticker, r.portfolio_weight]),
  );
  return {
    run_id: runId,
    as_of: asOf,
    ticker_analyses: rlRows.map((r) => ({
      ticker: r.ticker,
      rl_weight: r.portfolio_weight,
      rl_combined_score: r.combined_score,
      llm_risk_multiplier: 1,
      llm_adjusted_weight: r.portfolio_weight,
      event_flag: null,
      trade_urgency: "delay",
      order_type: "market",
      llm_reasoning: reason,
      sentiment_score: 0,
      news_summary: null,
    })),
    market_regime: "transitioning",
    regime_confidence: null,
    overall_risk_multiplier: 1,
    halt_trading: true,
    halt_reason: reason,
    market_narrative:
      "Automated analysis halted due to an upstream error; no qualitative overlay applied.",
    portfolio_narrative:
      "Portfolio remains at RL weights until the LLM step succeeds.",
    trade_plan_narrative: "No trades executed while halted.",
    final_weights: rlWeights,
    final_cash_weight: Number(rlRows[0]?.cash_weight ?? 0),
  };
}

/* ─── HTTP ────────────────────────────────────────────────── */

Deno.serve(async (_req) => {
  if (!ANTHROPIC_API_KEY) {
    return jsonError("anthropic_key_unset", 500, "Set ANTHROPIC_API_KEY secret");
  }
  if (!ALPACA_API_KEY || !ALPACA_API_SECRET) {
    return jsonError("alpaca_keys_unset", 500, "Set ALPACA_API_KEY and ALPACA_API_SECRET");
  }

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);
  const today = nyCalendarDateIso();

  const { data: rlRows, error: rlErr } = await sb
    .from("ai_trading")
    .select("*")
    .eq("as_of", today)
    .order("portfolio_weight", { ascending: false });

  if (rlErr) {
    return jsonError("rl_load_failed", 500, rlErr);
  }
  if (!rlRows?.length) {
    return jsonError(
      "no_rl_data",
      404,
      `No ai_trading rows for ${today} (America/New_York calendar date).`,
    );
  }

  const rows = rlRows as RLRow[];
  const rlRunId = String(rows[0].run_id);

  let account: Record<string, unknown>;
  let positions: AlpacaPosition[];
  try {
    account = await getAlpacaAccount();
    positions = await getAlpacaPositions();
  } catch (e) {
    const failRow = buildFailureAnalysisRow(
      rows,
      `Alpaca load failed: ${String(e)}`,
      rlRunId,
      today,
    );
    await sb.from("ai_trading_llm").upsert(failRow, { onConflict: "as_of" });
    return jsonError("alpaca_load_failed", 502, String(e));
  }

  // Snapshot Alpaca state to Supabase. Failures here are logged but non-fatal —
  // the LLM/trade flow should not be blocked by an analytics write.
  try {
    await sb.from("alpaca_account_snapshots").upsert(
      buildAccountSnapshot(account, today),
      { onConflict: "as_of" },
    );
    // Wipe today's stale position rows first so a re-run with a different
    // portfolio composition can't leave orphans.
    await sb.from("alpaca_position_snapshots").delete().eq("as_of", today);
    if (positions.length > 0) {
      await sb.from("alpaca_position_snapshots").insert(
        positions.map((p) => buildPositionSnapshot(p, today)),
      );
    }
  } catch (e) {
    console.warn("alpaca_snapshot_failed", e);
  }

  const userPrompt = buildUserPrompt(rows, account, positions, today);

  const rlWeightMap = Object.fromEntries(
    rows.map((r) => [r.ticker, Number(r.portfolio_weight)]),
  );

  let llmParsed: LLMResponseParsed;
  try {
    const msg = await anthropicMessagesWithRetry({
      model: ANTHROPIC_MODEL,
      max_tokens: 8192,
      system: CIO_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userPrompt }],
    });
    const rawText = textFromAnthropicResponse(msg);
    console.log("claude_raw_text", rawText.slice(0, 800));
    const parsed = extractJsonObject(rawText);
    const tickers = new Set(rows.map((r) => r.ticker));
    llmParsed = sanitizeLLMResponse(parsed, tickers, rlWeightMap);
  } catch (e) {
    console.error("claude_failed", e);
    const failRow = buildFailureAnalysisRow(rows, String(e), rlRunId, today);
    const { error: upErr } = await sb.from("ai_trading_llm").upsert(failRow, {
      onConflict: "as_of",
    });
    if (upErr) console.error("fail_row_upsert", upErr);
    return jsonError("llm_failed", 502, String(e));
  }

  const tickerMults = Object.fromEntries(
    llmParsed.ticker_analyses.map((t) => [t.ticker, t.llm_risk_multiplier]),
  );
  const { weights: finalWeights, cashWeight } = computeFinalWeights(
    rlWeightMap,
    llmParsed.overall_risk_multiplier,
    tickerMults,
  );

  const enrichedAnalyses = llmParsed.ticker_analyses.map((ta) => ({
    ...ta,
    rl_weight: rlWeightMap[ta.ticker],
    rl_combined_score: Number(
      rows.find((r) => r.ticker === ta.ticker)?.combined_score ?? 0,
    ),
    llm_adjusted_weight: finalWeights[ta.ticker] ?? 0,
  }));

  const { error: llmUpErr } = await sb.from("ai_trading_llm").upsert(
    {
      run_id: rlRunId,
      as_of: today,
      ticker_analyses: enrichedAnalyses,
      market_regime: llmParsed.market_regime,
      regime_confidence: llmParsed.regime_confidence ?? null,
      overall_risk_multiplier: llmParsed.overall_risk_multiplier,
      halt_trading: llmParsed.halt_trading,
      halt_reason: llmParsed.halt_reason ?? "",
      market_narrative: llmParsed.market_narrative,
      portfolio_narrative: llmParsed.portfolio_narrative,
      trade_plan_narrative: llmParsed.trade_plan_narrative,
      final_weights: finalWeights,
      final_cash_weight: cashWeight,
    },
    { onConflict: "as_of" },
  );
  if (llmUpErr) {
    return jsonError("ai_trading_llm_upsert_failed", 500, llmUpErr);
  }

  if (llmParsed.halt_trading) {
    return new Response(
      JSON.stringify({
        ok: true,
        run_id: rlRunId,
        as_of: today,
        halted: true,
        reason: llmParsed.halt_reason,
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }

  const equity = Number(account.equity);
  const posMap: Record<
    string,
    { qty: number; marketValue: number; currentPrice: number }
  > = {};
  for (const p of positions) {
    posMap[p.symbol] = {
      qty: Number(p.qty),
      marketValue: Number(p.market_value),
      currentPrice: Number(p.current_price),
    };
  }

  let trades = await computeTrades(finalWeights, posMap, equity, MIN_TRADE_USD);

  trades = trades.map((t) => {
    const analysis = llmParsed.ticker_analyses.find((x) => x.ticker === t.ticker);
    if (analysis?.order_type === "market") {
      t.orderType = "market";
    } else if (analysis?.order_type === "limit" && t.limitPrice != null) {
      t.orderType = "limit";
    }
    // If Claude said "limit" but we have no limit price, keep the default "market"
    return t;
  }).filter((t) => {
    const analysis = llmParsed.ticker_analyses.find((x) => x.ticker === t.ticker);
    return analysis?.trade_urgency !== "delay";
  });

  const orderResults: Array<
    {
      ticker: string;
      status: string;
      orderId?: string;
      error?: string;
      db_persist_error?: string;
    }
  > = [];
  const orderPersistFailures: Array<{ ticker: string; error: string }> = [];

  for (const trade of trades) {
    try {
      const order = await submitAlpacaOrder(trade);
      const oid = order.id != null ? String(order.id) : null;
      const st = order.status != null
        ? normalizeAlpacaStatus(String(order.status))
        : "submitted";
      const { error: oErr } = await sb.from("ai_trading_orders").insert({
        run_id: rlRunId,
        as_of: today,
        ticker: trade.ticker,
        side: trade.side,
        qty: trade.qty,
        order_type: trade.orderType,
        time_in_force: trade.timeInForce,
        limit_price: trade.limitPrice ?? null,
        alpaca_order_id: oid,
        status: st,
        error_message: null,
      });
      if (oErr) {
        const errStr = JSON.stringify(oErr);
        console.error("order_insert", oErr);
        orderPersistFailures.push({ ticker: trade.ticker, error: errStr });
        orderResults.push({
          ticker: trade.ticker,
          status: "submitted",
          orderId: oid ?? undefined,
          db_persist_error: errStr,
        });
      } else {
        orderResults.push({
          ticker: trade.ticker,
          status: "submitted",
          orderId: oid ?? undefined,
        });
      }
    } catch (err) {
      const msg = String(err);
      const { error: oErr } = await sb.from("ai_trading_orders").insert({
        run_id: rlRunId,
        as_of: today,
        ticker: trade.ticker,
        side: trade.side,
        qty: trade.qty,
        order_type: trade.orderType,
        time_in_force: trade.timeInForce,
        limit_price: trade.limitPrice ?? null,
        alpaca_order_id: null,
        status: "rejected",
        error_message: msg,
      });
      if (oErr) {
        const errStr = JSON.stringify(oErr);
        console.error("order_reject_insert", oErr);
        orderPersistFailures.push({ ticker: trade.ticker, error: errStr });
        orderResults.push({
          ticker: trade.ticker,
          status: "rejected",
          error: msg,
          db_persist_error: errStr,
        });
      } else {
        orderResults.push({ ticker: trade.ticker, status: "rejected", error: msg });
      }
    }
  }

  const persistFailed = orderPersistFailures.length > 0;
  return new Response(
    JSON.stringify({
      ok: !persistFailed,
      run_id: rlRunId,
      as_of: today,
      regime: llmParsed.market_regime,
      trades_submitted: orderResults.filter((o) =>
        o.status === "submitted" && !o.db_persist_error
      ).length,
      trades_rejected: orderResults.filter((o) => o.status === "rejected").length,
      orders: orderResults,
      narrative: llmParsed.trade_plan_narrative,
      order_persist_errors: persistFailed ? orderPersistFailures : undefined,
    }),
    {
      status: persistFailed ? 500 : 200,
      headers: { "Content-Type": "application/json" },
    },
  );
});
