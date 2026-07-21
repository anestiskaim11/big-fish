/**
 * Ingests the last ~2 hours of 15-minute bars from Alpaca (IEX feed, free tier) and upserts into
 * `candles_15min`. Overlapping windows + upsert on (ticker, timestamp) make the job idempotent and
 * self-healing if a prior run failed. Bar timestamps are Alpaca bar OPEN time in UTC (RFC3339).
 */
import { createClient } from "@supabase/supabase-js";

const ALPACA_KEY = Deno.env.get("ALPACA_API_KEY")!;
const ALPACA_SECRET = Deno.env.get("ALPACA_API_SECRET")!;
const ALPACA_DATA_URL = "https://data.alpaca.markets/v2";

interface AlpacaBar {
  t: string; // timestamp (RFC3339)
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  n: number;
  vw: number;
}

Deno.serve(async (_req) => {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const { data: tickers, error: tickerErr } = await supabase
    .from("tickers")
    .select("symbol")
    .eq("active", true);

  if (tickerErr || !tickers) {
    console.error("Failed to load tickers:", tickerErr);
    return new Response(JSON.stringify({ ok: false, error: "ticker_load_failed" }), { status: 500 });
  }

  const end = new Date();
  const start = new Date(end.getTime() - 2 * 60 * 60 * 1000);
  const results: Record<string, number> = {};
  const symbols = tickers.map((t) => t.symbol).join(",");

  try {
    const url = new URL(`${ALPACA_DATA_URL}/stocks/bars`);
    url.searchParams.set("symbols", symbols);
    url.searchParams.set("timeframe", "15Min");
    url.searchParams.set("start", start.toISOString());
    url.searchParams.set("end", end.toISOString());
    url.searchParams.set("adjustment", "raw");
    url.searchParams.set("feed", "iex");
    url.searchParams.set("limit", "10000");

    const res = await fetch(url.toString(), {
      headers: {
        "APCA-API-KEY-ID": ALPACA_KEY,
        "APCA-API-SECRET-KEY": ALPACA_SECRET,
      },
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`Alpaca multi-symbol bars error: ${res.status} ${errText}`);
      return new Response(JSON.stringify({ ok: false, error: errText }), { status: 502 });
    }

    const data = (await res.json()) as { bars?: Record<string, AlpacaBar[]> };
    const barsBySymbol: Record<string, AlpacaBar[]> = data.bars ?? {};
    const allRows: Array<{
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

    for (const [symbol, bars] of Object.entries(barsBySymbol)) {
      results[symbol] = bars.length;
      for (const b of bars) {
        allRows.push({
          ticker: symbol,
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

    if (allRows.length > 0) {
      const CHUNK = 1000;
      for (let i = 0; i < allRows.length; i += CHUNK) {
        const { error } = await supabase
          .from("candles_15min")
          .upsert(allRows.slice(i, i + CHUNK), { onConflict: "ticker,timestamp" });
        if (error) {
          console.error("Upsert error:", error);
          return new Response(JSON.stringify({ ok: false, error: error.message }), { status: 500 });
        }
      }
    }

    for (const t of tickers) {
      if (!(t.symbol in results)) results[t.symbol] = 0;
    }
  } catch (err) {
    console.error("Exception in fetch-candles:", err);
    return new Response(JSON.stringify({ ok: false, error: String(err) }), { status: 500 });
  }

  return new Response(JSON.stringify({ ok: true, results }), {
    headers: { "Content-Type": "application/json" },
  });
});
