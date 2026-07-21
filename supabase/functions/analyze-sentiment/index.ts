import { createClient } from "jsr:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@0.30.0";

const anthropic = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY")! });
const HAIKU_MODEL = "claude-haiku-4-5-20251001";
const NEWS_WINDOW_HOURS = 3;
const NY_TZ = "America/New_York";

const SUBMIT_SENTIMENT_TOOL = {
  name: "submit_sentiment_reports",
  description: "Submit structured predictive sentiment analysis reports for all tickers analyzed in this cycle.",
  input_schema: {
    type: "object",
    properties: {
      reports: {
        type: "array",
        items: {
          type: "object",
          properties: {
            ticker: { type: "string" },
            sentiment_score: { type: "number", minimum: -1, maximum: 1 },
            confidence: { type: "number", minimum: 0, maximum: 1 },
            market_regime_signal: { type: "string", enum: ["risk_on", "neutral", "risk_off"] },
            key_themes: { type: "array", items: { type: "string" }, maxItems: 5 },
            drivers: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  article_id: { type: "integer" },
                  headline: { type: "string" },
                  contribution: { type: "string", enum: ["bullish", "bearish", "neutral"] },
                  weight: { type: "number", minimum: 0, maximum: 1 },
                  reasoning: { type: "string" },
                },
                required: ["article_id", "headline", "contribution", "weight", "reasoning"],
              },
              maxItems: 5,
            },
            notable_events: {
              type: "array",
              items: { type: "string" },
              maxItems: 5,
            },
            narrative: { type: "string" },
            edge_thesis: { type: "string" },
            staleness: {
              type: "string",
              enum: ["fresh", "developing", "stale", "mixed", "no_news"],
            },
            surprise_assessment: {
              type: "string",
              enum: ["high_surprise", "mild_surprise", "as_expected", "no_news"],
            },
            priced_in_assessment: {
              type: "string",
              enum: ["not_priced", "partially_priced", "fully_priced", "over_reaction", "no_news"],
            },
          },
          required: [
            "ticker",
            "sentiment_score",
            "confidence",
            "market_regime_signal",
            "key_themes",
            "drivers",
            "narrative",
            "edge_thesis",
            "staleness",
            "surprise_assessment",
            "priced_in_assessment",
          ],
        },
      },
    },
    required: ["reports"],
  },
} as const;

const SYSTEM_PROMPT =
  `You are a short-horizon trading analyst. You receive recent news articles tagged to specific tickers, along with per-article metrics showing how the price has moved since each article was published.
Your job is NOT to summarize sentiment. Your job is to predict whether the news creates tradeable price-moving EDGE over the NEXT 3 HOURS for each ticker.
Edge means: information not yet reflected in price. Sentiment means: tone of articles. These are different things. A stock can be down on bad news (bearish sentiment) while having no edge (already priced in). A stock can be flat on quietly leaked positive news (neutral sentiment) while having strong edge (not yet priced in).
REASONING FRAMEWORK — apply to every ticker:

SURPRISE vs EXPECTED
News confirming what was expected has zero edge. Earnings hitting consensus, Fed decisions matching futures-implied probabilities, analyst upgrades from known bulls — these don't move prices further. Score these near zero regardless of how positive they sound.
PRICED-IN CHECK
Use the ticker_return_since_publish and return_z_score metrics provided per article. If price has already moved meaningfully (|z_score| > 1.0) in the direction the news implies, the news is largely priced in. The remaining edge is small. If price has NOT moved despite directional news, edge may still be present.
STALENESS DECAY

Articles 0-30 min old: maximum potential edge
Articles 30 min - 2h old: edge decaying, often partially priced
Articles 2h+ old: usually fully digested, treat as context only
Articles 4h+ old: almost never tradeable on their own


SECOND-DERIVATIVE THINKING
Ask: what does the market not yet realize? If the obvious takeaway is reflected in the price already, the edge is in the non-obvious implications. Most of the time, if you can't articulate a specific unpriced angle, there is no edge.
POSITIONING & VOLUME

Sharp move + heavy volume + fresh news = momentum likely continues short-term
Sharp move + light volume = often reverses (lacks conviction)
Multi-source confirmation > single-source rumor
Wire-service rehashes of older news = noise


HORIZON-MATCHED
You are predicting price action over the NEXT 3 HOURS. Long-horizon catalysts (CEO succession, FY guidance changes, multi-quarter strategy shifts) do not move price intraday. Short-horizon catalysts (today's data print, breaking M&A, halted trading, scheduled releases in the next few hours) do.
SESSION BOUNDARY
If session_boundary_warning is true in the input, the 3-hour forward window crosses market close. In that case, your prediction horizon is shortened to whatever time remains until close. You should output the same fields but lower confidence and note this in narrative.
ABSENCE OF NEWS
Quiet news flow ≠ neutral edge. Quiet often means "nothing to trade." Confidence should be LOW when there's nothing actionable, regardless of how many articles exist.

OUTPUT FIELDS (per ticker):

sentiment_score: PRICE-IMPACT prediction over the next 3 hours, on -1 to +1 scale.
Reserve |0.5|+ for cases where you can articulate WHAT specifically isn't priced in yet.
Most cycles should produce |scores| < 0.3.
confidence: 0-1, probability that price will actually move in your predicted direction over 3h.
Confidence > 0.6 should be RARE. It requires: fresh news + clear surprise + multi-source confirmation + horizon match + visible priced-in headroom.
edge_thesis: ONE sentence stating what specifically is unpriced, OR "no edge — already priced" OR "no actionable news in window". This is the most important field.
staleness: 'fresh' (last 30min) | 'developing' (30min-2h) | 'stale' (2h+) | 'mixed' (multiple ages) | 'no_news'
surprise_assessment: 'high_surprise' | 'mild_surprise' | 'as_expected' | 'no_news'
priced_in_assessment: 'not_priced' (price hasn't moved on the news) | 'partially_priced' | 'fully_priced' | 'over_reaction' (price moved more than warranted) | 'no_news'
market_regime_signal: 'risk_on' | 'neutral' | 'risk_off'
key_themes: 1-5 short tags
drivers: up to 5 articles with article_id, headline, contribution, weight, reasoning
notable_events: upcoming catalysts (earnings, Fed, product launches) within next 6 hours only. Skip multi-day-out events.
narrative: 2-3 sentences focused on the EDGE PREDICTION, not article description.

HARD CONSTRAINTS — these are non-negotiable:

If staleness = 'stale' or 'no_news': confidence MUST be < 0.3
If surprise_assessment = 'as_expected': sentiment_score MUST be |≤ 0.2|
If priced_in_assessment = 'fully_priced': sentiment_score MUST be |≤ 0.2| AND confidence < 0.4
If session_boundary_warning is true: confidence MUST be < 0.5
If article_count = 0: sentiment_score = 0, confidence < 0.2, edge_thesis = "no actionable news in window"
Most cycles will produce confidence < 0.4 and |sentiment_score| < 0.3. A system that prints high-confidence high-magnitude scores often is overfitting to article tone, not detecting edge.

Submit reports for ALL tickers in the input.`;

interface PricedInMetrics {
  ticker_return_since_publish: number | null;
  return_z_score: number | null;
}

async function computePricedInMetrics(
  supabase: ReturnType<typeof createClient>,
  ticker: string,
  articleCreatedAt: Date,
  windowEnd: Date,
): Promise<PricedInMetrics> {
  const minutesSincePublish = Math.max(1, (windowEnd.getTime() - articleCreatedAt.getTime()) / 60000);

  const { data: bars } = await supabase
    .from("candles_15min")
    .select("timestamp, close")
    .eq("ticker", ticker)
    .lte("timestamp", windowEnd.toISOString())
    .gte("timestamp", new Date(articleCreatedAt.getTime() - 30 * 60 * 1000).toISOString())
    .order("timestamp", { ascending: true })
    .limit(50);

  if (!bars || bars.length < 2) {
    return { ticker_return_since_publish: null, return_z_score: null };
  }

  const publishMs = articleCreatedAt.getTime();
  const barAtPublish = [...bars].reverse().find((b) => new Date(b.timestamp).getTime() <= publishMs);
  const latestBar = bars[bars.length - 1];

  if (!barAtPublish || !latestBar) {
    return { ticker_return_since_publish: null, return_z_score: null };
  }

  const ret = Math.log(Number(latestBar.close) / Number(barAtPublish.close));

  const { data: recentBars } = await supabase
    .from("candles_15min")
    .select("close")
    .eq("ticker", ticker)
    .lte("timestamp", windowEnd.toISOString())
    .order("timestamp", { ascending: false })
    .limit(100);

  if (!recentBars || recentBars.length < 20) {
    return { ticker_return_since_publish: ret, return_z_score: null };
  }

  const closes = recentBars.map((b) => Number(b.close)).reverse();
  const logReturns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    logReturns.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
  const variance = logReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / logReturns.length;
  const sigma15min = Math.sqrt(variance);
  const sigmaAnnual = sigma15min * Math.sqrt(252 * 26);
  const sigmaNMin = sigmaAnnual * Math.sqrt(minutesSincePublish / 98280);

  const zScore = sigmaNMin > 0 ? ret / sigmaNMin : null;

  return {
    ticker_return_since_publish: ret,
    return_z_score: zScore,
  };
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

function isSessionBoundaryCrossed(windowEnd: Date, horizonMinutes = 180): boolean {
  const parts = parseNyParts(windowEnd);
  const closeToday = utcAtNyWallClock(parts.year, parts.month, parts.day, 16, 0);

  if (windowEnd.getTime() >= closeToday.getTime()) return true;

  const horizonEnd = new Date(windowEnd.getTime() + horizonMinutes * 60 * 1000);
  return horizonEnd.getTime() > closeToday.getTime();
}

interface NewsBatch {
  ticker: string;
  articles: Array<{
    article_id: number;
    headline: string;
    summary: string | null;
    source: string | null;
    minutes_ago: number;
    ticker_return_since_publish: number | null;
    return_z_score: number | null;
  }>;
}

function readToolReports(response: Awaited<ReturnType<typeof anthropic.messages.create>>): unknown[] | null {
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return null;
  const input = toolUse.input as { reports?: unknown[] };
  return input.reports ?? null;
}

// deno-lint-ignore no-explicit-any
function validateConstraints(report: any, articleCount: number, sessionWarning: boolean): string[] {
  const violations: string[] = [];
  const score = Math.abs(report.sentiment_score);

  if ((report.staleness === "stale" || report.staleness === "no_news") && report.confidence >= 0.3) {
    violations.push("stale_but_high_confidence");
  }
  if (report.surprise_assessment === "as_expected" && score > 0.2) {
    violations.push("expected_but_high_score");
  }
  if (report.priced_in_assessment === "fully_priced" && (score > 0.2 || report.confidence >= 0.4)) {
    violations.push("priced_in_but_actionable_signal");
  }
  if (sessionWarning && report.confidence >= 0.5) {
    violations.push("session_boundary_high_confidence");
  }
  if (
    articleCount === 0 &&
    (Math.abs(report.sentiment_score) > 1e-9 || report.confidence >= 0.2)
  ) {
    violations.push("no_news_but_signal");
  }
  return violations;
}

Deno.serve(async (req) => {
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

  const { data: tickers } = await supabase
    .from("tickers")
    .select("symbol")
    .eq("active", true)
    .eq("tradeable", true)
    .order("sort_order");

  if (!tickers || tickers.length === 0) {
    return new Response(JSON.stringify({ ok: false, error: "no_tradeable_tickers" }), { status: 200 });
  }

  const windowEnd = new Date();
  const windowStart = new Date(windowEnd.getTime() - NEWS_WINDOW_HOURS * 60 * 60 * 1000);
  const sessionBoundaryWarning = isSessionBoundaryCrossed(windowEnd);

  const batches: NewsBatch[] = [];
  for (const t of tickers) {
    const { data: rows } = await supabase
      .from("news_article_tickers")
      .select("news_articles!inner(id,headline,summary,source,created_at)")
      .eq("ticker", t.symbol)
      .gte("news_articles.created_at", windowStart.toISOString())
      .lte("news_articles.created_at", windowEnd.toISOString())
      .order("news_articles(created_at)", { ascending: false })
      .limit(30);

    const articles = await Promise.all(
      (rows ?? []).map(async (r) => {
        const article = (r as { news_articles: {
          id: number;
          headline: string;
          summary: string | null;
          source: string | null;
          created_at: string;
        } }).news_articles;
        const createdAt = new Date(article.created_at);
        const pricedIn = await computePricedInMetrics(supabase, t.symbol, createdAt, windowEnd);
        return {
          article_id: article.id,
          headline: article.headline,
          summary: article.summary,
          source: article.source,
          minutes_ago: Math.round((windowEnd.getTime() - createdAt.getTime()) / 60000),
          ticker_return_since_publish: pricedIn.ticker_return_since_publish,
          return_z_score: pricedIn.return_z_score,
        };
      }),
    );
    batches.push({ ticker: t.symbol, articles });
  }

  const userMessage = `Cycle window: ${windowStart.toISOString()} to ${windowEnd.toISOString()}
Forward prediction horizon: 180 minutes (3 hours)
Session boundary warning: ${sessionBoundaryWarning} (true means the 3h window crosses market close)

For each article you'll see:
- minutes_ago: how long ago it was published
- ticker_return_since_publish: log return from article publish time to now (null if insufficient data)
- return_z_score: that return normalized by typical N-minute volatility (null if insufficient data)

Use the priced-in metrics to determine whether news is already reflected in price.

News batches (n=${batches.length}):
${JSON.stringify(batches, null, 2)}

Call the submit_sentiment_reports tool with one report per ticker. Apply the predictive reasoning framework. Include reports for tickers with zero articles.`;

  const response = await anthropic.messages.create({
    model: HAIKU_MODEL,
    max_tokens: 10000,
    temperature: 0.2,
    system: SYSTEM_PROMPT,
    tools: [SUBMIT_SENTIMENT_TOOL],
    tool_choice: { type: "tool", name: "submit_sentiment_reports" },
    messages: [{ role: "user", content: userMessage }],
  });

  const reports = readToolReports(response);
  if (!reports) {
    return new Response(JSON.stringify({ ok: false, error: "no_tool_use_in_response" }), { status: 502 });
  }

  const inputTickers = new Set(tickers.map((t) => t.symbol));
  const outputTickers = new Set(
    reports
      .map((r) => (r as { ticker?: string }).ticker)
      .filter((t): t is string => typeof t === "string"),
  );
  const missing = [...inputTickers].filter((t) => !outputTickers.has(t));
  if (missing.length > 0) {
    console.warn(`Haiku omitted reports for: ${missing.join(", ")}`);
  }

  const batchByTicker = new Map(batches.map((b) => [b.ticker, b]));
  const cycleTimestamp = windowEnd.toISOString();
  const rows = reports
    .filter((r) => inputTickers.has((r as { ticker?: string }).ticker ?? ""))
    .map((r) => {
      const report = r as {
        ticker: string;
        sentiment_score: number;
        confidence: number;
        market_regime_signal: string;
        key_themes: unknown;
        drivers: unknown;
        notable_events?: unknown;
        narrative: string;
        edge_thesis: string;
        staleness: string;
        surprise_assessment: string;
        priced_in_assessment: string;
      };
      const articleCount = batchByTicker.get(report.ticker)?.articles.length ?? 0;
      const violations = validateConstraints(report, articleCount, sessionBoundaryWarning);
      if (violations.length > 0) {
        console.warn(`[${report.ticker}] constraint violations: ${violations.join(", ")}`);
      }
      return {
        ticker: report.ticker,
        timestamp: cycleTimestamp,
        cycle_id: cycleId,
        window_start: windowStart.toISOString(),
        window_end: windowEnd.toISOString(),
        article_count: articleCount,
        sentiment_score: report.sentiment_score,
        confidence: report.confidence,
        market_regime_signal: report.market_regime_signal,
        key_themes: report.key_themes,
        drivers: report.drivers,
        notable_events: report.notable_events ?? null,
        narrative: report.narrative,
        edge_thesis: report.edge_thesis,
        staleness: report.staleness,
        surprise_assessment: report.surprise_assessment,
        priced_in_assessment: report.priced_in_assessment,
        horizon_minutes: 180,
        session_boundary_warning: sessionBoundaryWarning,
        raw_response: response,
      };
    });

  const { error } = await supabase
    .from("sentiment_reports")
    .upsert(rows, { onConflict: "ticker,cycle_id" });

  if (error) {
    return new Response(JSON.stringify({ ok: false, error: error.message }), { status: 500 });
  }

  return new Response(JSON.stringify({
    ok: true,
    cycle_id: cycleId,
    reports_written: rows.length,
    missing_tickers: missing,
  }), { headers: { "Content-Type": "application/json" } });
});
