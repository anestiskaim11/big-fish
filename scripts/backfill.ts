/**
 * Historical candles backfill.
 *
 * Usage:
 *   deno run --allow-net --allow-env --allow-read scripts/backfill.ts
 *   deno run --allow-net --allow-env --allow-read scripts/backfill.ts SPY
 *   deno run --allow-net --allow-env --allow-read scripts/backfill.ts SPY --days 365
 *   deno run --allow-net --allow-env --allow-read scripts/backfill.ts --days 30
 */
import { load } from "https://deno.land/std@0.224.0/dotenv/mod.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const ALPACA_DATA_URL = "https://data.alpaca.markets/v2";
const UPSERT_CHUNK = 1000;
const RATE_DELAY_MS = 350;

interface AlpacaBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  n: number;
  vw: number;
}

interface AlpacaBarsResponse {
  bars?: AlpacaBar[] | Record<string, AlpacaBar[]>;
  next_page_token?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function parseArgs(args: string[]): { ticker?: string; days: number } {
  let ticker: string | undefined;
  let days = 730;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--days") {
      const raw = args[i + 1];
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("--days must be positive.");
      days = parsed;
      i += 1;
      continue;
    }
    if (!a.startsWith("--") && !ticker) ticker = a.toUpperCase();
  }
  return { ticker, days };
}

function printRefreshViewInstructions() {
  console.log("Run the following in Supabase SQL editor to refresh higher timeframes:");
  console.log("refresh materialized view concurrently candles_1hour;");
  console.log("refresh materialized view concurrently candles_4hour;");
  console.log("refresh materialized view concurrently candles_1day;");
  console.log("refresh materialized view concurrently candles_1week;");
}

async function main() {
  const { ticker: requestedTicker, days } = parseArgs(Deno.args);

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

  const { data: tickerRows, error: tickerErr } = await supabase
    .from("tickers")
    .select("symbol,active")
    .eq("active", true)
    .order("sort_order", { ascending: true });
  if (tickerErr || !tickerRows) throw new Error(`Failed to load tickers: ${tickerErr?.message ?? "unknown"}`);

  const symbols = requestedTicker ? [requestedTicker] : tickerRows.map((t) => t.symbol);
  const end = new Date();
  const start = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const multiSymbol = !requestedTicker;

  console.log(`Backfill ${multiSymbol ? "all active tickers" : symbols[0]} for ${days} days.`);

  const perTickerCounts = new Map<string, number>();
  let page = 0;
  let nextPageToken: string | undefined;
  while (true) {
    const url = new URL(`${ALPACA_DATA_URL}/stocks/bars`);
    url.searchParams.set("symbols", symbols.join(","));
    url.searchParams.set("timeframe", "15Min");
    url.searchParams.set("start", start.toISOString());
    url.searchParams.set("end", end.toISOString());
    url.searchParams.set("adjustment", "raw");
    url.searchParams.set("feed", "iex");
    url.searchParams.set("limit", "10000");
    if (nextPageToken) url.searchParams.set("page_token", nextPageToken);

    await sleep(RATE_DELAY_MS);
    const res = await fetch(url.toString(), {
      headers: {
        "APCA-API-KEY-ID": alpacaKey,
        "APCA-API-SECRET-KEY": alpacaSecret,
      },
    });
    if (!res.ok) throw new Error(`Alpaca bars API: ${res.status} ${await res.text()}`);

    const data = (await res.json()) as AlpacaBarsResponse;
    const rawBars = data.bars ?? {};
    const barsBySymbol = Array.isArray(rawBars)
      ? { [symbols[0]]: rawBars as AlpacaBar[] }
      : (rawBars as Record<string, AlpacaBar[]>);
    nextPageToken = data.next_page_token;
    page += 1;

    const upsertRows: Array<{
      ticker: string;
      timestamp: string;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
      trade_count: number;
      vwap: number;
    }> = [];
    for (const [sym, bars] of Object.entries(barsBySymbol)) {
      const prev = perTickerCounts.get(sym) ?? 0;
      perTickerCounts.set(sym, prev + bars.length);
      for (const b of bars) {
        upsertRows.push({
          ticker: sym,
          timestamp: b.t,
          open: b.o,
          high: b.h,
          low: b.l,
          close: b.c,
          volume: Math.round(b.v),
          trade_count: b.n,
          vwap: b.vw,
        });
      }
    }
    for (let i = 0; i < upsertRows.length; i += UPSERT_CHUNK) {
      const chunk = upsertRows.slice(i, i + UPSERT_CHUNK);
      const { error } = await supabase.from("candles_15min").upsert(chunk, { onConflict: "ticker,timestamp" });
      if (error) throw new Error(`Upsert error: ${error.message}`);
    }
    for (const sym of symbols) {
      console.log(`${sym}: ${perTickerCounts.get(sym) ?? 0} bars loaded, page ${page}`);
    }
    if (!nextPageToken) break;
  }

  printRefreshViewInstructions();
  console.log("Done.");
}

main().catch((e) => {
  console.error(e);
  Deno.exit(1);
});
