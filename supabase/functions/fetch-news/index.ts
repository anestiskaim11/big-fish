/**
 * Recurring Alpaca news ingest: pages v1beta1/news, upserts articles and junction rows,
 * advances news_ingest_state.last_updated per ticker.
 */
import { createClient } from "@supabase/supabase-js";

const ALPACA_KEY = Deno.env.get("ALPACA_API_KEY")!;
const ALPACA_SECRET = Deno.env.get("ALPACA_API_SECRET")!;
const NEWS_URL = "https://data.alpaca.markets/v1beta1/news";

const DEFAULT_LOOKBACK_HOURS = 24;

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

Deno.serve(async (_req) => {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const results: Record<string, { fetched: number; error?: string }> = {};

  const { data: tickers, error: tickerErr } = await supabase
    .from("tickers")
    .select("symbol")
    .eq("active", true)
    .eq("tradeable", true)
    .order("sort_order", { ascending: true });

  if (tickerErr || !tickers) {
    console.error("Failed to load tickers:", tickerErr);
    return new Response(JSON.stringify({ ok: false, error: "ticker_load_failed" }), { status: 500 });
  }

  for (const { symbol: ticker } of tickers) {
    try {
      const { data: state } = await supabase
        .from("news_ingest_state")
        .select("last_updated")
        .eq("ticker", ticker)
        .maybeSingle();

      const start = state?.last_updated ??
        new Date(Date.now() - DEFAULT_LOOKBACK_HOURS * 60 * 60 * 1000).toISOString();

      const articles = await fetchAllPages(ticker, start);

      if (articles.length === 0) {
        results[ticker] = { fetched: 0 };
        continue;
      }

      const articleRows = articles.map((a) => ({
        id: a.id,
        headline: a.headline,
        summary: a.summary,
        author: a.author,
        source: a.source,
        url: a.url,
        created_at: a.created_at,
        updated_at: a.updated_at,
        content: a.content,
        image_url: a.images?.find((i) => i.size === "large")?.url ??
          a.images?.[0]?.url ??
          null,
      }));

      const { error: articleErr } = await supabase.from("news_articles").upsert(articleRows, {
        onConflict: "id",
      });
      if (articleErr) throw articleErr;

      const tickerRows = articles.flatMap((a) =>
        (a.symbols ?? []).map((sym) => ({
          article_id: a.id,
          ticker: sym.toUpperCase(),
        }))
      );

      if (tickerRows.length > 0) {
        const { error: tickerErr } = await supabase.from("news_article_tickers").upsert(
          tickerRows,
          { onConflict: "article_id,ticker", ignoreDuplicates: true },
        );
        if (tickerErr) throw tickerErr;
      }

      const maxUpdated = articles.reduce(
        (max, a) => (a.updated_at > max ? a.updated_at : max),
        start,
      );

      const { error: stateErr } = await supabase.from("news_ingest_state").upsert(
        {
          ticker,
          last_updated: maxUpdated,
          last_fetched: new Date().toISOString(),
        },
        { onConflict: "ticker" },
      );
      if (stateErr) throw stateErr;

      results[ticker] = { fetched: articles.length };
    } catch (err) {
      console.error(`Error for ${ticker}:`, err);
      results[ticker] = { fetched: 0, error: String(err) };
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return new Response(JSON.stringify({ ok: true, results }), {
    headers: { "Content-Type": "application/json" },
  });
});

async function fetchAllPages(ticker: string, start: string): Promise<AlpacaArticle[]> {
  const all: AlpacaArticle[] = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(NEWS_URL);
    url.searchParams.set("symbols", ticker);
    url.searchParams.set("start", start);
    url.searchParams.set("limit", "50");
    url.searchParams.set("include_content", "true");
    url.searchParams.set("sort", "asc");
    if (pageToken) url.searchParams.set("page_token", pageToken);

    const res = await fetch(url.toString(), {
      headers: {
        "APCA-API-KEY-ID": ALPACA_KEY,
        "APCA-API-SECRET-KEY": ALPACA_SECRET,
      },
    });

    if (!res.ok) {
      throw new Error(`Alpaca news API: ${res.status} ${await res.text()}`);
    }

    const data = (await res.json()) as {
      news?: AlpacaArticle[];
      next_page_token?: string;
    };
    all.push(...(data.news ?? []));
    pageToken = data.next_page_token;

    if (pageToken) await new Promise((r) => setTimeout(r, 250));
  } while (pageToken);

  return all;
}
