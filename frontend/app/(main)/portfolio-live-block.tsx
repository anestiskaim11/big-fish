"use client";

import { MetricsBar } from "@/components/dashboard/MetricsBar";
import { HoldingsTable } from "@/components/dashboard/HoldingsTable";
import { TimeWindowProvider } from "@/contexts/TimeWindowContext";
import {
  equityTicksToIntradayPoints,
  mergeEquityHistoricAndToday,
  nyCalendarDate,
  nyStartOfTodayUtcMs,
  splitEquityCurveAtNyToday,
  type EquityPoint,
} from "@/lib/portfolio";
import type { BenchInput } from "@/lib/performanceMetrics";
import type { AiTradingRow, AlpacaCurrentHoldingRow } from "@/lib/types";
import { createTwoMinutePortfolioPoll, subscribeAlpacaEquityTicks } from "@/lib/alpacaEquityPoll";
import { getAlpacaEquityTicksSince } from "@/lib/supabase";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { DashboardHero } from "./portfolio-hero";

export function PortfolioLiveBlock({
  initialCurve,
  initialLatestEquity,
  holdingsSegment,
  benchInput,
  children,
}: {
  initialCurve: EquityPoint[];
  initialLatestEquity: number;
  holdingsSegment: {
    holdings: AiTradingRow[];
    multipliers: Record<string, number>;
    currentHoldings: AlpacaCurrentHoldingRow[];
  };
  benchInput: BenchInput;
  children: ReactNode;
}) {
  const nyToday = useMemo(() => nyCalendarDate(), []);
  const { historic, todaySegment: initialToday } = useMemo(
    () => splitEquityCurveAtNyToday(initialCurve, nyToday),
    [initialCurve, nyToday],
  );
  const [todaySeg, setTodaySeg] = useState(initialToday);

  const refreshToday = useCallback(async () => {
    const since = new Date(nyStartOfTodayUtcMs()).toISOString();
    try {
      const ticks = await getAlpacaEquityTicksSince(since);
      const pts = equityTicksToIntradayPoints(ticks);
      setTodaySeg(pts.length > 0 ? pts : initialToday);
    } catch {
      setTodaySeg(initialToday);
    }
  }, [initialToday]);

  useEffect(() => {
    setTodaySeg(initialToday);
  }, [initialToday]);

  useEffect(() => {
    void refreshToday();
    const stopPoll = createTwoMinutePortfolioPoll(() => void refreshToday());
    const stopRt = subscribeAlpacaEquityTicks(() => void refreshToday());
    return () => {
      stopPoll();
      stopRt();
    };
  }, [refreshToday]);

  const data = useMemo(() => mergeEquityHistoricAndToday(historic, todaySeg), [historic, todaySeg]);
  const latest = data.length > 0 ? data[data.length - 1]!.value : initialLatestEquity;

  return (
    <TimeWindowProvider initial="1D" initialMetricsWindow="ALL">
      <DashboardHero data={data} initialLatestEquity={latest} />
      <MetricsBar equityCurve={data} bench={benchInput} />
      {children}
      <HoldingsTable {...holdingsSegment} />
    </TimeWindowProvider>
  );
}
