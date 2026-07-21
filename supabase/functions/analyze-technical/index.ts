import { createClient } from "jsr:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@0.30.0";

const anthropic = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY")! });
const HAIKU_MODEL = "claude-haiku-4-5-20251001";
const CHALLENGE_RETRIES = 3;
const CHALLENGE_BACKOFF_MS = 1500;
const NY_TZ = "America/New_York";

const SUBMIT_REPORTS_TOOL = {
  name: "submit_technical_reports",
  description:
    "Submit structured predictive technical reports for all tickers analyzed in this cycle (3-hour forward horizon).",
  input_schema: {
    type: "object",
    properties: {
      reports: {
        type: "array",
        items: {
          type: "object",
          properties: {
            ticker: { type: "string" },
            trend_state: { type: "string", enum: ["strong_up", "up", "sideways", "down", "strong_down"] },
            momentum_state: {
              type: "string",
              enum: ["accelerating_up", "positive", "neutral", "negative", "accelerating_down"],
            },
            volatility_regime: { type: "string", enum: ["compressed", "normal", "elevated", "extreme"] },
            mean_reversion_signal: {
              type: "string",
              enum: ["overbought", "stretched_up", "neutral", "stretched_down", "oversold"],
            },
            technical_score: { type: "number", minimum: -1, maximum: 1 },
            confidence: { type: "number", minimum: 0, maximum: 1 },
            key_observations: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  observation: { type: "string" },
                  weight: { type: "number", minimum: 0, maximum: 1 },
                  direction: { type: "string", enum: ["bullish", "bearish", "neutral"] },
                },
                required: ["observation", "weight", "direction"],
              },
              minItems: 2,
              maxItems: 5,
            },
            narrative: { type: "string" },
            predicted_return_bps: { type: "number" },
            predicted_direction: { type: "string", enum: ["long", "short", "no_signal"] },
            signal_clarity: {
              type: "string",
              enum: ["clear", "mixed", "conflicting", "no_signal"],
            },
            regime_type: {
              type: "string",
              enum: [
                "trending_up",
                "trending_down",
                "range_bound",
                "breakout_attempt",
                "compressed",
                "volatile_chop",
              ],
            },
            edge_thesis: { type: "string" },
          },
          required: [
            "ticker",
            "trend_state",
            "momentum_state",
            "volatility_regime",
            "mean_reversion_signal",
            "technical_score",
            "confidence",
            "key_observations",
            "narrative",
            "predicted_return_bps",
            "predicted_direction",
            "signal_clarity",
            "regime_type",
            "edge_thesis",
          ],
        },
      },
    },
    required: ["reports"],
  },
} as const;

const SYSTEM_PROMPT =
  `You are a short-horizon technical analyst. You receive numeric technical features for multiple tickers at a 15-minute bar timestamp. For each ticker, predict the price action over the NEXT 3 HOURS.
Your job is NOT to describe the current technical state. Your job is to PREDICT directional price impact and magnitude over a defined 3-hour horizon.
You DO NOT have access to news or fundamentals. Reason ONLY from the numeric features provided.
REASONING FRAMEWORK — apply to every ticker:

HORIZON-MATCHED INDICATORS

Short-lookback indicators (RSI 14, MACD, recent return, range expansion, volume ratio) carry predictive weight at the 3h horizon.
Long-lookback indicators (return_5d, return_20d, distance from 200d MA) are CONTEXT only — they describe regime, not 3h direction.
Distance from long-term MA tells you bull/bear context, but it does NOT predict the next 3 hours by itself.


SIGNAL CLARITY
Most cycles have ambiguous setups. When indicators disagree (RSI overbought + MACD bullish + sideways trend = conflicting), the right answer is low-conviction or 'no_signal'. DO NOT force a directional call when signals conflict.
VOLATILITY-AWARENESS

Compressed vol regimes often precede explosive moves but the DIRECTION is unknown. High confidence in direction is rarely justified in compressed vol.
Elevated/extreme vol regimes have low signal-to-noise. Even clean-looking patterns are unreliable. Reduce confidence.
Normal vol = best regime for predictive signals.


MEAN REVERSION vs MOMENTUM

Stretched price (Bollinger %B > 0.9 or < 0.1, or |RSI-50| extreme) often mean-reverts at 3h horizon, especially in range-bound regimes.
Same stretch in a clearly trending regime often continues.
Volume confirms or rejects: stretched on heavy volume = momentum likely; stretched on light volume = reversion likely.


SESSION-AWARE

Opening (first 30 min): high noise, low signal — be skeptical of strong predictions on opening features.
Midday: best signal-to-noise window.
Close (last 30 min): MOC/MOD flows distort signal — reduce confidence.
If session_boundary_warning is true, the 3h forward window crosses market close. Output low confidence. Effective horizon is shorter than 3h.


EARNINGS BLACKOUT
If in_earnings_blackout is true for a ticker, output predicted_direction='no_signal', confidence < 0.2, edge_thesis='earnings blackout — technical signals unreliable across earnings'. Earnings blow up technical patterns; the model has zero edge across earnings reports.
CROSS-ASSET CONTEXT
When provided (VIX level/change, DXY change, HYG change, IEF change), use them to discount predictions that contradict regime:

Bullish technical on a stock + VIX spiking + HYG falling = discount confidence (risk-off won't reward longs)
Bearish technical + VIX collapsing + risk-on tape = discount confidence
These are context multipliers, not primary signals.



OUTPUT FIELDS (per ticker):

predicted_return_bps: signed expected price move over the next 3 hours, in basis points (1bp = 0.01%).
Be calibrated. A typical SPY 3h move is ~15-25bp; a typical NVDA 3h move is ~50-100bp. Predictions exceeding typical magnitude need exceptional setup justification.
predicted_direction: 'long' | 'short' | 'no_signal'. Use 'no_signal' liberally — it's the correct answer most of the time.
technical_score: scalar from -1 (max bearish) to +1 (max bullish), VOL-NORMALIZED.
|0.5| should correspond to a setup ~0.5 standard deviations of the ticker's typical 3h move. Not raw return. This makes scores comparable across SPY (low vol) and NVDA (high vol).
confidence: 0-1, conviction in the predicted direction over 3h. Confidence > 0.7 should be VERY rare. It requires: clear directional setup + supportive vol regime + supportive cross-asset context + horizon-matched indicators all aligned.
signal_clarity: 'clear' | 'mixed' | 'conflicting' | 'no_signal'.

clear: most relevant indicators agree on direction
mixed: some agree, some disagree, but a directional bias exists
conflicting: indicators outright contradict; no defensible direction
no_signal: nothing actionable, all indicators are neutral or in noise


regime_type: 'trending_up' | 'trending_down' | 'range_bound' | 'breakout_attempt' | 'compressed' | 'volatile_chop'
volatility_regime: 'compressed' | 'normal' | 'elevated' | 'extreme'
mean_reversion_signal: 'overbought' | 'stretched_up' | 'neutral' | 'stretched_down' | 'oversold'
key_observations: 2-5 specific feature-based observations driving your call, each with weight (0-1) and direction (bullish | bearish | neutral)
edge_thesis: ONE sentence stating what specifically suggests edge over the next 3h. If no edge, say so honestly: "no clear edge — mixed signals", "no edge — compressed regime, direction unclear", "no signal — features in noise". This is the most important field.
narrative: 2-3 sentence summary focused on the PREDICTION, not regime description.

HARD CONSTRAINTS — non-negotiable:

If signal_clarity = 'conflicting' or 'no_signal': predicted_direction MUST be 'no_signal', confidence MUST be < 0.3, |technical_score| MUST be < 0.2
If volatility_regime = 'extreme': confidence MUST be < 0.5
If volatility_regime = 'compressed' and signal_clarity != 'clear': confidence MUST be < 0.4
If session_boundary_warning is true: confidence MUST be < 0.5
If in_earnings_blackout is true: predicted_direction MUST be 'no_signal', confidence MUST be < 0.2, signal_clarity = 'no_signal'
Most cycles will produce confidence < 0.4 and |technical_score| < 0.3. A system that consistently produces high-magnitude high-confidence scores is overfitting the prompt, not detecting edge.
The DEFAULT answer when in doubt is 'no_signal'. Forcing a direction on noise is the worst failure mode.

You will receive features as a JSON array (one element per ticker). Output a report for EVERY ticker in the input, in the same order, by calling the submit_technical_reports tool exactly once.`;

interface FeatureSnapshot {
  ticker: string;
  timestamp: string;
  close: number;
  return_1h: number | null;
  return_1d: number | null;
  return_5d: number | null;
  volume_ratio: number | null;
  in_earnings_blackout: boolean;
}

function readToolReports(response: Awaited<ReturnType<typeof anthropic.messages.create>>): unknown[] | null {
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return null;
  const input = toolUse.input as { reports?: unknown[] };
  return input.reports ?? null;
}

function getErrorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function isCloudflareChallenge(err: unknown): boolean {
  const message = getErrorText(err);
  return message.includes("403") &&
    (message.includes("Just a moment...") || message.includes("cf_chl") || message.includes("challenges.cloudflare.com"));
}

async function createWithRetry(args: Parameters<typeof anthropic.messages.create>[0]) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= CHALLENGE_RETRIES; attempt++) {
    try {
      return await anthropic.messages.create(args);
    } catch (err) {
      lastError = err;
      if (!isCloudflareChallenge(err) || attempt === CHALLENGE_RETRIES) {
        throw err;
      }
      const delay = CHALLENGE_BACKOFF_MS * attempt;
      console.warn(`Cloudflare challenge from Anthropic, retrying (attempt ${attempt + 1}/${CHALLENGE_RETRIES}) after ${delay}ms`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

/** Wall-clock fields for a given instant in America/New_York. */
function parseNyParts(d: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: NY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const map: Record<string, string> = {};
  for (const p of f.formatToParts(d)) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
  };
}

function wallCmp(
  a: { year: number; month: number; day: number; hour: number; minute: number },
  b: { year: number; month: number; day: number; hour: number; minute: number },
): number {
  const ak = a.year * 1e9 + a.month * 1e7 + a.day * 1e5 + a.hour * 100 + a.minute;
  const bk = b.year * 1e9 + b.month * 1e7 + b.day * 1e5 + b.hour * 100 + b.minute;
  return ak === bk ? 0 : ak < bk ? -1 : 1;
}

/** UTC instant corresponding to a given calendar wall time in America/New_York (binary search). */
function utcAtNyWallClock(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  const target = { year, month, day, hour, minute };
  let lo = Date.UTC(year, month - 1, day - 1, 12, 0, 0);
  let hi = Date.UTC(year, month - 1, day + 1, 12, 0, 0);
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    const p = parseNyParts(new Date(mid));
    const w = wallCmp(target, p);
    if (w === 0) return new Date(mid);
    if (w > 0) lo = mid;
    else hi = mid;
    if (hi - lo < 500) break;
  }
  return new Date((lo + hi) / 2);
}

/** Same semantics as analyze-sentiment: forward horizon crosses regular-session NY close. */
function isSessionBoundaryCrossed(referenceTime: Date, horizonMinutes = 180): boolean {
  const parts = parseNyParts(referenceTime);
  const closeToday = utcAtNyWallClock(parts.year, parts.month, parts.day, 16, 0);

  if (referenceTime.getTime() >= closeToday.getTime()) return true;

  const horizonEnd = new Date(referenceTime.getTime() + horizonMinutes * 60 * 1000);
  return horizonEnd.getTime() > closeToday.getTime();
}

async function loadBlackoutTickers(
  supabase: ReturnType<typeof createClient>,
): Promise<Set<string>> {
  const { data, error } = await supabase
    .from("tickers_in_earnings_blackout")
    .select("ticker");
  if (error) {
    console.warn("Failed to load earnings blackouts:", error.message);
    return new Set();
  }
  return new Set((data ?? []).map((r) => (r as { ticker: string }).ticker));
}

// deno-lint-ignore no-explicit-any
function validateConstraints(report: any, sessionWarning: boolean, blackoutSet: Set<string>): string[] {
  const violations: string[] = [];
  const score = Math.abs(report.technical_score ?? 0);
  const conf = report.confidence ?? 0;

  if (
    (report.signal_clarity === "conflicting" || report.signal_clarity === "no_signal") &&
    (report.predicted_direction !== "no_signal" || conf >= 0.3 || score >= 0.2)
  ) {
    violations.push("conflicting_or_nosignal_but_actionable");
  }
  if (report.volatility_regime === "extreme" && conf >= 0.5) {
    violations.push("extreme_vol_high_confidence");
  }
  if (report.volatility_regime === "compressed" && report.signal_clarity !== "clear" && conf >= 0.4) {
    violations.push("compressed_unclear_high_confidence");
  }
  if (sessionWarning && conf >= 0.5) {
    violations.push("session_boundary_high_confidence");
  }
  if (blackoutSet.has(report.ticker) && (report.predicted_direction !== "no_signal" || conf >= 0.2)) {
    violations.push("earnings_blackout_actionable_signal");
  }
  return violations;
}

Deno.serve(async (req) => {
  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    let cycleId = crypto.randomUUID();
    try {
      const body = await req.json() as { cycle_id?: string };
      if (body.cycle_id) cycleId = body.cycle_id;
    } catch {
      // no body
    }

    const { data: tickers, error: tickerErr } = await supabase
      .from("tickers")
      .select("symbol")
      .eq("active", true)
      .order("sort_order");
    if (tickerErr || !tickers) {
      return new Response(JSON.stringify({ ok: false, error: "ticker_load_failed" }), { status: 500 });
    }

    const blackoutSet = await loadBlackoutTickers(supabase);
    const features = await loadStubFeatures(
      supabase,
      tickers.map((t) => t.symbol),
      blackoutSet,
    );
    if (features.length === 0) {
      return new Response(JSON.stringify({ ok: false, error: "no_features_available" }), { status: 200 });
    }

    const cycleTimestamp = features[0].timestamp;
    const cycleDate = new Date(cycleTimestamp);
    const sessionBoundaryWarning = isSessionBoundaryCrossed(cycleDate);

    const userMessage = `Cycle timestamp (UTC): ${cycleTimestamp}
Forward prediction horizon: 180 minutes (3 hours)
Session boundary warning: ${sessionBoundaryWarning} (true means the 3h forward window crosses market close)

For each ticker, in_earnings_blackout is true if the ticker is currently within an earnings reporting blackout — apply the hard constraint for those.

Tickers (n=${features.length}):
${JSON.stringify(features.map((f) => ({
      ticker: f.ticker,
      in_earnings_blackout: f.in_earnings_blackout,
      close: f.close,
      returns: { "1h": f.return_1h, "1d": f.return_1d, "5d": f.return_5d },
      volume: { volume_ratio: f.volume_ratio },
    })), null, 2)}

Call the submit_technical_reports tool with one report per ticker, in the same order as the input. Apply all hard constraints from your instructions.`;

    const response = await createWithRetry({
      model: HAIKU_MODEL,
      max_tokens: 12000,
      temperature: 0.2,
      system: SYSTEM_PROMPT,
      tools: [SUBMIT_REPORTS_TOOL],
      tool_choice: { type: "tool", name: "submit_technical_reports" },
      messages: [{ role: "user", content: userMessage }],
    });

    const reports = readToolReports(response);
    if (!reports) {
      return new Response(JSON.stringify({ ok: false, error: "no_tool_use_in_response", raw: response }), { status: 502 });
    }

    const inputTickers = new Set(features.map((f) => f.ticker));
    const outputTickers = new Set(
      reports
        .map((r) => (r as { ticker?: string }).ticker)
        .filter((t): t is string => typeof t === "string"),
    );
    const missing = [...inputTickers].filter((t) => !outputTickers.has(t));
    if (missing.length > 0) {
      console.warn(`Haiku omitted reports for: ${missing.join(", ")}`);
    }

    const rows = reports
      .filter((r) => inputTickers.has((r as { ticker?: string }).ticker ?? ""))
      .map((r) => {
        const report = r as {
          ticker: string;
          trend_state: string;
          momentum_state: string;
          volatility_regime: string;
          mean_reversion_signal: string;
          technical_score: number;
          confidence: number;
          key_observations: unknown;
          narrative: string;
          predicted_return_bps: number;
          predicted_direction: string;
          signal_clarity: string;
          regime_type: string;
          edge_thesis: string;
        };
        const violations = validateConstraints(report, sessionBoundaryWarning, blackoutSet);
        if (violations.length > 0) {
          console.warn(`[technical/${report.ticker}] constraint violations: ${violations.join(", ")}`);
        }
        return {
          ticker: report.ticker,
          timestamp: cycleTimestamp,
          cycle_id: cycleId,
          trend_state: report.trend_state,
          momentum_state: report.momentum_state,
          volatility_regime: report.volatility_regime,
          mean_reversion_signal: report.mean_reversion_signal,
          technical_score: report.technical_score,
          confidence: report.confidence,
          key_observations: report.key_observations,
          narrative: report.narrative,
          predicted_return_bps: report.predicted_return_bps,
          predicted_direction: report.predicted_direction,
          signal_clarity: report.signal_clarity,
          regime_type: report.regime_type,
          edge_thesis: report.edge_thesis,
          horizon_minutes: 180,
          session_boundary_warning: sessionBoundaryWarning,
          in_earnings_blackout: blackoutSet.has(report.ticker),
          raw_response: response,
        };
      });

    const { error: insertErr } = await supabase
      .from("technical_reports")
      .upsert(rows, { onConflict: "ticker,cycle_id" });

    if (insertErr) {
      return new Response(JSON.stringify({ ok: false, error: insertErr.message }), { status: 500 });
    }

    return new Response(JSON.stringify({
      ok: true,
      cycle_id: cycleId,
      reports_written: rows.length,
      missing_tickers: missing,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    console.error("analyze-technical unhandled error", { message, stack });
    return new Response(
      JSON.stringify({ ok: false, error: "unhandled_exception", message, stack }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
});

async function loadStubFeatures(
  supabase: ReturnType<typeof createClient>,
  tickers: string[],
  blackoutSet: Set<string>,
): Promise<FeatureSnapshot[]> {
  const out: FeatureSnapshot[] = [];
  for (const ticker of tickers) {
    const { data: bars } = await supabase
      .from("candles_15min")
      .select("timestamp,close,volume")
      .eq("ticker", ticker)
      .order("timestamp", { ascending: false })
      .limit(500);

    if (!bars || bars.length < 30) continue;
    const latest = bars[0] as { timestamp: string; close: number; volume: number };
    const r1h = bars[4] ? Math.log(Number(latest.close) / Number((bars[4] as { close: number }).close)) : null;
    const r1d = bars[26] ? Math.log(Number(latest.close) / Number((bars[26] as { close: number }).close)) : null;
    const r5d = bars[130] ? Math.log(Number(latest.close) / Number((bars[130] as { close: number }).close)) : null;
    const recentVols = bars.slice(0, 20).map((b) => Number((b as { volume: number }).volume));
    const avgVol = recentVols.reduce((a, b) => a + b, 0) / recentVols.length;
    const volRatio = avgVol > 0 ? Number(latest.volume) / avgVol : null;

    out.push({
      ticker,
      timestamp: latest.timestamp,
      close: Number(latest.close),
      return_1h: r1h,
      return_1d: r1d,
      return_5d: r5d,
      volume_ratio: volRatio,
      in_earnings_blackout: blackoutSet.has(ticker),
    });
  }
  return out;
}
