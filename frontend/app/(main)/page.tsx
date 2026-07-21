import type { Metadata } from "next";
import { AgentHeatmap } from "@/components/charts/AgentHeatmap";
import { LiveDashboardClock } from "@/components/dashboard/LiveDashboardClock";
import { MarketStatusBadge } from "@/components/dashboard/MarketStatusBadge";
import { NarrativeCard } from "@/components/dashboard/NarrativeCard";
import { RegimeBadge } from "@/components/dashboard/RegimeBadge";
import { TradesTimeline } from "@/components/dashboard/TradesTimeline";
import {
  anchorCombinedCurveToAccountSnapshot,
  buildIntradayEquityFrom15m,
  equityTicksToIntradayPoints,
  mergeDailyEquityWithIntraday,
  nyCalendarDate,
  nyStartOfTodayUtcMs,
  type EquityPoint,
} from "@/lib/portfolio";
import { groupCandleRowsForBench } from "@/lib/performanceMetrics";
import {
  getAlpacaEquityTicksSince,
  getAccountEquityCurve,
  getCandles1daySinceBulk,
  getComputedEquityCurve,
  getCurrentAlpacaHoldings,
  getIntradayCandles15m,
  getLatestAccountSnapshot,
  getLatestAnalysis,
  getLatestHoldings,
  getLatestPositions,
  getRecentTrades,
  llmMultiplierMap,
} from "@/lib/supabase";
import { PortfolioLiveBlock } from "./portfolio-live-block";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Dashboard",
  description: "AI-powered portfolio intelligence dashboard",
};

export default async function Home() {
  const nyToday = nyCalendarDate();
  const since15m = new Date(nyStartOfTodayUtcMs()).toISOString();
  let equityTicks: Awaited<ReturnType<typeof getAlpacaEquityTicksSince>> = [];
  try {
    equityTicks = await getAlpacaEquityTicksSince(since15m);
  } catch {
    equityTicks = [];
  }

  const [analysis, alpacaDaily, latestHoldingsResult, recentTrades, account, positions, currentHoldings] = await Promise.all([
    getLatestAnalysis(),
    getAccountEquityCurve(),
    getLatestHoldings(),
    getRecentTrades(10),
    getLatestAccountSnapshot(),
    getLatestPositions(),
    getCurrentAlpacaHoldings(),
  ]);

  let dailyCurve = alpacaDaily;
  if (dailyCurve.length === 0) {
    dailyCurve = await getComputedEquityCurve(100_000);
  }

  const holdings = latestHoldingsResult.holdings;
  const multipliers = llmMultiplierMap(analysis?.ticker_analyses ?? null);
  const symbols = [
    ...new Set([
      ...positions.map((p) => p.symbol.toUpperCase()),
      ...holdings.map((h) => String(h.ticker ?? "").toUpperCase()).filter(Boolean),
    ]),
  ];
  const cash = Number(account?.cash ?? 0);
  const tickIntraday = equityTicksToIntradayPoints(equityTicks);
  const usesTickCurve = tickIntraday.length > 0;

  let intradayCurve: EquityPoint[];
  if (usesTickCurve) intradayCurve = tickIntraday;
  else {
    const candles15 = await getIntradayCandles15m(symbols, since15m);
    intradayCurve = buildIntradayEquityFrom15m(positions, cash, candles15);
  }

  let combinedCurve: EquityPoint[] = mergeDailyEquityWithIntraday(dailyCurve, intradayCurve, nyToday);

  if (combinedCurve.length === 0) {
    const eq = Number(account?.equity ?? account?.portfolio_value ?? 100000);
    combinedCurve = [{ time: nyToday, value: Math.round(eq * 100) / 100 }];
  }

  if (!usesTickCurve) combinedCurve = anchorCombinedCurveToAccountSnapshot(combinedCurve, nyToday, account);

  const latestEquity = combinedCurve[combinedCurve.length - 1]?.value ?? Number(account?.equity ?? 0);

  const benchSymbols = [...new Set(holdings.map((h) => String(h.ticker ?? "").toUpperCase()))].filter(Boolean);
  const sinceBench = new Date(Date.now() - 450 * 24 * 60 * 60 * 1000).toISOString();
  let benchInput = groupCandleRowsForBench([], benchSymbols);
  try {
    const candleRows = await getCandles1daySinceBulk([...benchSymbols, "SPY"], sinceBench);
    benchInput = groupCandleRowsForBench(candleRows, benchSymbols);
  } catch {
    benchInput = groupCandleRowsForBench([], benchSymbols);
  }

  return (
    <main className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
      <header className="card flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="select-none leading-none shrink-0 text-3xl md:text-4xl" aria-hidden>
            🐟
          </span>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-lg font-bold tracking-tight text-[--text-primary]">Big Fish</span>
              <span className="max-w-xl text-xs text-[--text-secondary] md:text-sm">AI-Powered Portfolio Intelligence</span>
            </div>
          </div>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <div className="flex flex-wrap gap-2 sm:justify-end">
            <MarketStatusBadge />
            <RegimeBadge regime={analysis?.market_regime} />
          </div>
          <LiveDashboardClock />
        </div>
      </header>

      <PortfolioLiveBlock
        initialCurve={combinedCurve}
        initialLatestEquity={latestEquity}
        benchInput={benchInput}
        holdingsSegment={{
          holdings,
          multipliers,
          currentHoldings,
        }}
      >
        <NarrativeCard analysis={analysis} />
      </PortfolioLiveBlock>
      <TradesTimeline trades={recentTrades} />
      <div className="overflow-x-auto">
        <AgentHeatmap holdings={holdings} />
      </div>
    </main>
  );
}
