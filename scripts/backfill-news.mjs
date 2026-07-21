/**
 * Historical news backfill (Node).
 *
 * Usage:
 *   npm run backfill-news
 *   npm run backfill-news -- SPY
 *   npm run backfill-news -- SPY --days 30
 */
import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
import { resolve } from "node:path";

const NEWS_URL = "https://data.alpaca.markets/v1beta1/news";
const UPSERT_CHUNK = 500;
const MAX_RETRIES = 5;

config({ path: resolve(process.cwd(), ".env.local") });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function upsertWithRetry(run, label) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const result = await run();
      if (!result?.error) return result;
      throw new Error(result.error.message);
    } catch (err) {
      if (attempt === MAX_RETRIES) {
        throw new Error(`${label} failed after ${MAX_RETRIES} attempts: ${String(err)}`);
      }
      const delay = 500 * (2 ** (attempt - 1));
      console.warn(`${label} attempt ${attempt} failed, retrying in ${delay}ms... (${String(err)})`);
      await sleep(delay);
    }
  }
}

/**
 * @param {string} ticker
 * @param {string} start ISO
 * @param {string | undefined} pageToken
 * @param {string} alpacaKey
 * @param {string} alpacaSecret
 */
async function fetchPage(ticker, start, pageToken, alpacaKey, alpacaSecret) {
  const url = new URL(NEWS_URL);
  url.searchParams.set("symbols", ticker);
  url.searchParams.set("start", start);
  url.searchParams.set("limit", "50");
  url.searchParams.set("include_content", "true");
  url.searchParams.set("sort", "asc");
  if (pageToken) url.searchParams.set("page_token", pageToken);

  const res = await fetch(url.toString(), {
    headers: {
      "APCA-API-KEY-ID": alpacaKey,
      "APCA-API-SECRET-KEY": alpacaSecret,
    },
  });

  if (!res.ok) {
    throw new Error(`Alpaca news API: ${res.status} ${await res.text()}`);
  }

  return res.json();
}

async function main() {
  let tickerArg;
  let days = 90;
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === "--days") {
      const parsed = Number(process.argv[i + 1]);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("--days must be a positive number");
      }
      days = parsed;
      i += 1;
    } else if (!arg.startsWith("--") && !tickerArg) {
      tickerArg = arg.toUpperCase();
    }
  }

  const alpacaKey = process.env.ALPACA_API_KEY;
  const alpacaSecret = process.env.ALPACA_API_SECRET;
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!alpacaKey || !alpacaSecret) {
    console.error("Missing ALPACA_API_KEY or ALPACA_API_SECRET in .env.local");
    process.exit(1);
  }
  if (!supabaseUrl || !serviceKey) {
    console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local");
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, serviceKey);
  const { data: available, error: tickerErr } = await supabase
    .from("tickers")
    .select("symbol")
    .eq("active", true)
    .eq("tradeable", true)
    .order("sort_order", { ascending: true });
  if (tickerErr || !available) {
    throw new Error(`Failed to load tickers: ${tickerErr?.message ?? "unknown"}`);
  }
  const symbols = tickerArg ? [tickerArg] : available.map((t) => t.symbol);
  const start = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  for (const ticker of symbols) {
    console.log(`Backfill news for ${ticker} from ${start} (last ${days} days)`);

    const all = [];
    let pageToken;
    let page = 0;

    do {
      page += 1;
      const data = await fetchPage(ticker, start, pageToken, alpacaKey, alpacaSecret);
      const batch = data.news ?? [];
      console.log(`${ticker}: page ${page} fetched ${batch.length} articles`);
      all.push(...batch);
      pageToken = data.next_page_token;
      if (pageToken) await sleep(250);
    } while (pageToken);

    if (all.length === 0) {
      console.log(`${ticker}: nothing to upsert.`);
      continue;
    }

    const articleRows = all.map((a) => ({
      id: a.id,
      headline: a.headline,
      summary: a.summary,
      author: a.author,
      source: a.source,
      url: a.url,
      created_at: a.created_at,
      updated_at: a.updated_at,
      content: a.content,
      image_url: a.images?.find((i) => i.size === "large")?.url ?? a.images?.[0]?.url ?? null,
    }));
    for (let i = 0; i < articleRows.length; i += UPSERT_CHUNK) {
      const chunk = articleRows.slice(i, i + UPSERT_CHUNK);
      await upsertWithRetry(
        () => supabase.from("news_articles").upsert(chunk, { onConflict: "id" }),
        `news_articles upsert chunk ${Math.floor(i / UPSERT_CHUNK) + 1}`,
      );
    }

    const tickerRows = all.flatMap((a) =>
      (a.symbols ?? []).map((sym) => ({
        article_id: a.id,
        ticker: String(sym).toUpperCase(),
      })),
    );
    if (tickerRows.length > 0) {
      for (let i = 0; i < tickerRows.length; i += UPSERT_CHUNK) {
        const chunk = tickerRows.slice(i, i + UPSERT_CHUNK);
        await upsertWithRetry(
          () =>
            supabase.from("news_article_tickers").upsert(chunk, {
              onConflict: "article_id,ticker",
              ignoreDuplicates: true,
            }),
          `news_article_tickers upsert chunk ${Math.floor(i / UPSERT_CHUNK) + 1}`,
        );
      }
    }

    const maxUpdated = all.reduce(
      (max, a) => (a.updated_at > max ? a.updated_at : max),
      start,
    );
    await upsertWithRetry(
      () =>
        supabase.from("news_ingest_state").upsert(
          {
            ticker,
            last_updated: maxUpdated,
            last_fetched: new Date().toISOString(),
          },
          { onConflict: "ticker" },
        ),
      `news_ingest_state upsert for ${ticker}`,
    );
    console.log(`${ticker}: done (${all.length} upserted), watermark=${maxUpdated}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
