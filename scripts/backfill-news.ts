/**
 * One-off historical news load from Alpaca v1beta1/news into Supabase.
 * After a successful run, updates news_ingest_state so the recurring Edge job continues cleanly.
 *
 * Usage (from repo root):
 *   deno run --allow-net --allow-env --allow-read scripts/backfill-news.ts
 *   deno run --allow-net --allow-env --allow-read scripts/backfill-news.ts SPY
 *   deno run --allow-net --allow-env --allow-read scripts/backfill-news.ts SPY --days 30
 *
 * Requires `.env.local` with ALPACA_API_KEY, ALPACA_API_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 * Free-tier historical depth may be limited; empty pages log a warning instead of failing.
 */
import { load } from "https://deno.land/std@0.224.0/dotenv/mod.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const NEWS_URL = "https://data.alpaca.markets/v1beta1/news";

interface AlpacaArticle {
  id: number;
  headline: string;
  summary: string | null;
  author: string | null;
  source: string | null;
  url: string | null;
  created_at: string;
  updated_at: string;
  content: string | null;
  symbols: string[];
  images?: Array<{ size: string; url: string }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchPage(
  ticker: string,
  start: string,
  pageToken: string | undefined,
  alpacaKey: string,
  alpacaSecret: string,
): Promise<{ news: AlpacaArticle[]; next_page_token?: string }> {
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

  return (await res.json()) as { news?: AlpacaArticle[]; next_page_token?: string };
}

async function main() {
  let tickerArg: string | undefined;
  let days = 90;
  for (let i = 0; i < Deno.args.length; i += 1) {
    const arg = Deno.args[i];
    if (arg === "--days") {
      const parsed = Number(Deno.args[i + 1]);
      if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("--days must be a positive number");
      days = parsed;
      i += 1;
    } else if (!arg.startsWith("--") && !tickerArg) {
      tickerArg = arg.toUpperCase();
    }
  }

  await load({ export: true, envPath: ".env.local" });

  const alpacaKey = Deno.env.get("ALPACA_API_KEY");
  const alpacaSecret = Deno.env.get("ALPACA_API_SECRET");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!alpacaKey || !alpacaSecret) {
    console.error("Missing ALPACA_API_KEY or ALPACA_API_SECRET in .env.local");
    Deno.exit(1);
  }
  if (!supabaseUrl || !serviceKey) {
    console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local");
    Deno.exit(1);
  }

  const supabase = createClient(supabaseUrl, serviceKey);
  const { data: available, error: tickerErr } = await supabase
    .from("tickers")
    .select("symbol")
    .eq("active", true)
    .eq("tradeable", true)
    .order("sort_order", { ascending: true });
  if (tickerErr || !available) throw new Error(`Failed to load tickers: ${tickerErr?.message ?? "unknown"}`);

  const symbols = tickerArg ? [tickerArg] : available.map((t) => t.symbol);
  const start = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  for (const ticker of symbols) {
    console.log(`Backfill news for ${ticker} from ${start} (last ${days} days)`);
    const all: AlpacaArticle[] = [];
    let pageToken: string | undefined;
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
    const { error: articleErr } = await supabase.from("news_articles").upsert(articleRows, { onConflict: "id" });
    if (articleErr) throw articleErr;

    const tickerRows = all.flatMap((a) =>
      (a.symbols ?? []).map((sym) => ({
        article_id: a.id,
        ticker: sym.toUpperCase(),
      }))
    );
    if (tickerRows.length > 0) {
      const { error } = await supabase
        .from("news_article_tickers")
        .upsert(tickerRows, { onConflict: "article_id,ticker", ignoreDuplicates: true });
      if (error) throw error;
    }

    const maxUpdated = all.reduce((max, a) => (a.updated_at > max ? a.updated_at : max), start);
    const { error: stateErr } = await supabase.from("news_ingest_state").upsert(
      { ticker, last_updated: maxUpdated, last_fetched: new Date().toISOString() },
      { onConflict: "ticker" },
    );
    if (stateErr) throw stateErr;
    console.log(`${ticker}: done (${all.length} upserted), watermark=${maxUpdated}`);
  }
}

main().catch((e) => {
  console.error(e);
  Deno.exit(1);
});
