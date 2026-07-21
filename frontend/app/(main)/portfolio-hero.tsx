"use client";

import { PortfolioChart } from "@/components/charts/PortfolioChart";
import { TimeSelector } from "@/components/ui/TimeSelector";
import { useTimeWindow } from "@/contexts/TimeWindowContext";
import { formatCurrency, formatPercent, formatSignedCurrency } from "@/lib/format";
import { filterCurveByWindow, type EquityPoint } from "@/lib/portfolio";
import type { TimeWindow } from "@/lib/types";
import { useMemo } from "react";

function windowLabel(w: TimeWindow): string {
  switch (w) {
    case "1D":
      return "today";
    case "ALL":
      return "all time";
    default:
      return w;
  }
}

export function DashboardHero({ data, initialLatestEquity }: { data: EquityPoint[]; initialLatestEquity: number }) {
  const { window, setWindow } = useTimeWindow();
  /** Date-only axis for multi-day windows; 1D keeps clock labels. Curve density is controlled separately in `downsampleEquityPointsForChart`. */
  const granularity = window === "1D" ? "intraday" : "day";

  const slice = useMemo(() => filterCurveByWindow(data, window), [data, window]);
  const current = slice.length > 0 ? slice[slice.length - 1].value : initialLatestEquity;
  const start = slice.length > 0 ? slice[0].value : initialLatestEquity;
  const pnl = current - start;
  const pnlPct = start !== 0 ? pnl / start : 0;

  return (
    <section className="card space-y-4">
      <div>
        <div className="text-3xl font-bold text-[#e8eaed] sm:text-4xl md:text-5xl">{formatCurrency(current)}</div>
        <div className={`mt-1 text-base font-medium ${pnl >= 0 ? "text-[--accent-light]" : "text-rose-400"}`}>
          {formatSignedCurrency(pnl)} ({formatPercent(pnlPct)}) {pnl >= 0 ? "▲" : "▼"} {windowLabel(window)}
        </div>
      </div>
      <div className="min-h-0 overflow-hidden">
        <PortfolioChart data={data} timeWindow={window} granularity={granularity} />
      </div>
      <div className="mt-3 shrink-0">
        <TimeSelector value={window} onChange={setWindow} />
      </div>
    </section>
  );
}
