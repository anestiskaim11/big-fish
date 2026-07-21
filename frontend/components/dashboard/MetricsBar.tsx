"use client";

import { TimeSelector } from "@/components/ui/TimeSelector";
import { useTimeWindow } from "@/contexts/TimeWindowContext";
import { formatDate, formatPercent } from "@/lib/format";
import type { EquityPoint } from "@/lib/portfolio";
import { computeMetrics, type BenchInput } from "@/lib/performanceMetrics";

function MetricCard({
  label,
  value,
  subtext,
  positive,
}: {
  label: string;
  value: string;
  subtext: string;
  positive?: boolean;
}) {
  const subCls =
    positive === true ? "text-[--green]" : positive === false ? "text-[--red]" : "text-[--text-secondary]";
  let arrow = "";
  if (positive === true && subtext.length > 0) arrow = "▲ ";
  if (positive === false && subtext.length > 0) arrow = "▼ ";

  return (
    <div className="relative flex min-w-[7.5rem] flex-1 flex-col items-center px-2 py-3 sm:px-3 md:min-w-0 md:px-4">
      <span className="text-center text-[10px] font-medium uppercase tracking-wider text-[--text-tertiary]">{label}</span>
      <span className="mt-1 text-center text-lg font-bold text-[--text-primary]">{value}</span>
      <span className={`mt-0.5 text-center text-[11px] leading-tight ${subCls}`}>{arrow + subtext}</span>
    </div>
  );
}

export function MetricsBar({ equityCurve, bench }: { equityCurve: EquityPoint[]; bench: BenchInput }) {
  const { metricsWindow, setMetricsWindow } = useTimeWindow();
  const benchmarksEnabled = bench.spyDaily.length >= 5;
  const metrics = computeMetrics(equityCurve, metricsWindow, bench);

  if (!metrics) {
    return (
      <section className="card bg-[var(--bg-secondary)]">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold uppercase tracking-[0.05em] text-[--text-secondary]">Metrics period</h3>
          <TimeSelector value={metricsWindow} onChange={setMetricsWindow} />
        </div>
        <p className="text-center text-sm text-[--text-secondary]">Not enough history in this window to compute metrics.</p>
      </section>
    );
  }

  const fmtRatio = (n: number) => (Number.isFinite(n) && n > 0 ? `${n.toFixed(2)}:1` : "—");

  const signedPp = (frac: number) => `${frac >= 0 ? "+" : ""}${(frac * 100).toFixed(1)}%`;

  const bmNote = benchmarksEnabled ? null : ("Benchmark sync unavailable — need SPY & equity candles" as const);

  const row1: { label: string; value: string; sub: string; pos?: boolean }[] = [
    {
      label: "Sharpe Ratio",
      value: metrics.sharpe.toFixed(2),
      sub: bmNote ?? `vs BM: ${metrics.sharpe_vs_bm >= 0 ? "+" : ""}${metrics.sharpe_vs_bm.toFixed(2)}`,
      pos: benchmarksEnabled ? metrics.sharpe_vs_bm >= 0 : undefined,
    },
    {
      label: "Sortino Ratio",
      value: metrics.sortino.toFixed(2),
      sub: bmNote ?? `vs BM: ${metrics.sortino_vs_bm >= 0 ? "+" : ""}${metrics.sortino_vs_bm.toFixed(2)}`,
      pos: benchmarksEnabled ? metrics.sortino_vs_bm >= 0 : undefined,
    },
    {
      label: "Max Drawdown",
      value: formatPercent(metrics.max_drawdown, 1),
      sub: bmNote ?? `vs BM: ${signedPp(metrics.max_drawdown_vs_bm)}`,
      pos: benchmarksEnabled ? metrics.max_drawdown_vs_bm >= 0 : undefined,
    },
    {
      label: "Hit Rate",
      value: `${(metrics.hit_rate * 100).toFixed(1)}%`,
      sub: bmNote ?? `vs BM: ${metrics.hit_rate_vs_bm >= 0 ? "+" : ""}${(metrics.hit_rate_vs_bm * 100).toFixed(1)}%`,
      pos: benchmarksEnabled ? metrics.hit_rate_vs_bm >= 0 : undefined,
    },
    {
      label: "Win/Loss",
      value: fmtRatio(metrics.win_loss_ratio),
      sub: "Avg win ÷ |avg loss| (excess days)",
    },
  ];

  const bestLbl = metrics.best_day.date ? formatDate(metrics.best_day.date) : "—";
  const worstLbl = metrics.worst_day.date ? formatDate(metrics.worst_day.date) : "—";

  const row2: { label: string; value: string; sub: string; pos?: boolean }[] = [
    {
      label: benchmarksEnabled ? "Alpha (ann.)" : "Return (ann.)",
      value: formatPercent(metrics.alpha_annualized, 1),
      sub: benchmarksEnabled ? "Excess vs BM (annualized)" : "Mean daily × 252 (window)",
      pos: metrics.alpha_annualized >= 0,
    },
    {
      label: "Beta",
      value: metrics.beta.toFixed(2),
      sub: metrics.beta < 0.95 ? "Lower vs SPY" : metrics.beta > 1.05 ? "Higher vs SPY" : "Near market",
      pos: metrics.beta < 1 ? true : undefined,
    },
    {
      label: "Volatility",
      value: formatPercent(metrics.volatility, 1),
      sub: metrics.volatility < 0.22 ? "Controlled" : "Elevated",
      pos: metrics.volatility < 0.35,
    },
    {
      label: "Best Day",
      value: formatPercent(metrics.best_day.return, 1),
      sub: bestLbl,
    },
    {
      label: "Worst Day",
      value: formatPercent(metrics.worst_day.return, 1),
      sub: worstLbl,
    },
  ];

  const row = (items: typeof row1) => (
    <div className="grid min-w-0 grid-cols-2 gap-y-6 sm:grid-cols-3 lg:grid-cols-5">
      {items.map((item, i) => (
        <div
          key={item.label}
          className={`relative flex min-w-0 justify-center lg:border-r lg:border-[#2a2e3d] ${(i + 1) % 5 === 0 ? "lg:border-r-0" : ""}`}
        >
          <MetricCard label={item.label} value={item.value} subtext={item.sub} positive={item.pos} />
        </div>
      ))}
    </div>
  );

  return (
    <section className="card bg-[var(--bg-secondary)]">
      <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold uppercase tracking-[0.05em] text-[--text-secondary]">Metrics period</h3>
        <TimeSelector value={metricsWindow} onChange={setMetricsWindow} />
      </div>
      <div className="flex flex-col gap-10">
        <div className="min-w-0 overflow-x-auto">{row(row1)}</div>
        <div className="min-h-px w-full bg-[#2a2e3d]" />
        <div className="min-w-0 overflow-x-auto">{row(row2)}</div>
      </div>
    </section>
  );
}
