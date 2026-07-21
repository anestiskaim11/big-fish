import type { Metadata } from "next";
import { nyCalendarDate } from "@/lib/portfolio";
import { getTickerPageData } from "@/lib/supabase";
import { TickerDetail } from "./ticker-detail";

export const dynamic = "force-dynamic";

function candleNyYmd(ts: string): string {
  return nyCalendarDate(new Date(ts));
}

export async function generateMetadata({ params }: { params: Promise<{ symbol: string }> }): Promise<Metadata> {
  const { symbol } = await params;
  return { title: symbol.toUpperCase() };
}

export default async function TickerPage({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  const data = await getTickerPageData(symbol);

  const nyToday = data.nyToday;
  const priorDailies = data.candles.filter((c) => candleNyYmd(c.timestamp) < nyToday);
  const prev = priorDailies[priorDailies.length - 1];
  const prevClose = Number(prev?.close ?? data.candles[data.candles.length - 2]?.close ?? data.candles[data.candles.length - 1]?.close ?? 0);
  const last15 = data.candles15[data.candles15.length - 1];
  const headerPrice = Number(last15?.close ?? data.candles[data.candles.length - 1]?.close ?? 0);

  return (
    <TickerDetail
      symbol={symbol}
      tickerMeta={data.tickerMeta}
      candles={data.candles}
      candles15={data.candles15}
      trades={data.trades}
      weights={data.weights}
      latestLlm={data.latestLlm}
      analysis={data.analysis}
      llmWeightOverlay={data.llmWeightOverlay}
      currentHolding={data.currentHolding}
      headerPrice={headerPrice}
      prevClose={prevClose}
      baselineWeight={data.baselineWeight}
    />
  );
}
