/**
 * Historical candles backfill (Node).
 *
 * Usage:
 *   npm run backfill
 *   npm run backfill -- SPY
 *   npm run backfill -- SPY --days 365
 *   npm run backfill -- --days 30
 */
import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
import { resolve } from "node:path";

const ALPACA_DATA_URL = "https://data.alpaca.markets/v2";
const UPSERT_CHUNK = 1000;
const RATE_DELAY_MS = 350;

config({ path: resolve(process.cwd(), ".env.local") });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseArgs(argv) {
  let ticker;
  let days = 730;
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--days") {
      const parsed = Number(argv[i + 1]);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("--days must be positive.");
      }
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
  const { ticker: requestedTicker, days } = parseArgs(process.argv);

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
  const { data: tickerRows, error: tickerErr } = await supabase
    .from("tickers")
    .select("symbol")
    .eq("active", true)
    .order("sort_order", { ascending: true });
  if (tickerErr || !tickerRows) {
    throw new Error(`Failed to load tickers: ${tickerErr?.message ?? "unknown"}`);
  }

  const symbols = requestedTicker ? [requestedTicker] : tickerRows.map((t) => t.symbol);
  const end = new Date();
  const start = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const multiSymbol = !requestedTicker;

  console.log(`Backfill ${multiSymbol ? "all active tickers" : symbols[0]} for ${days} days.`);

  let page = 0;
  let nextPageToken;
  const perTickerCounts = new Map();

  while (true) {
    const url = new URL(`${ALPACA_DATA_URL}/stocks/bars`);
    url.searchParams.set("symbols", symbols.join(","));
    url.searchParams.set("timeframe", "15Min");
    url.searchParams.set("start", start.toISOString());
    url.searchParams.set("end", end.toISOString());
    url.searchParams.set("adjustment", "raw");
    url.searchParams.set("feed", "iex");
    url.searchParams.set("limit", "10000");
    if (nextPageToken) {
      url.searchParams.set("page_token", nextPageToken);
    }

    await sleep(RATE_DELAY_MS);

    const res = await fetch(url.toString(), {
      headers: {
        "APCA-API-KEY-ID": alpacaKey,
        "APCA-API-SECRET-KEY": alpacaSecret,
      },
    });

    if (!res.ok) throw new Error(`Alpaca bars API: ${res.status} ${await res.text()}`);

    const data = await res.json();
    const rawBars = data.bars ?? {};
    const barsBySymbol = Array.isArray(rawBars)
      ? { [symbols[0]]: rawBars }
      : rawBars;
    nextPageToken = data.next_page_token;

    page += 1;
    const rows = [];
    for (const [sym, bars] of Object.entries(barsBySymbol)) {
      const prev = perTickerCounts.get(sym) ?? 0;
      perTickerCounts.set(sym, prev + bars.length);
      for (const b of bars) {
        rows.push({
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

    for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
      const chunk = rows.slice(i, i + UPSERT_CHUNK);
      const { error } = await supabase.from("candles_15min").upsert(chunk, {
        onConflict: "ticker,timestamp",
      });
      if (error) {
        throw new Error(`Upsert error: ${error.message}`);
      }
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
  process.exit(1);
});
