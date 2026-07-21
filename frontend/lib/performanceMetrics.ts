import { filterCurveByWindow, nyStartOfTodayUtcMs, pointToMs, windowToDays, type EquityPoint } from "@/lib/portfolio";
import type { TimeWindow } from "@/lib/types";

export interface DailyCloseRow {
  date: string;
  close: number;
}

export interface PerformanceMetrics {
  sharpe: number;
  sharpe_vs_bm: number;
  sortino: number;
  sortino_vs_bm: number;
  max_drawdown: number;
  max_drawdown_vs_bm: number;
  hit_rate: number;
  hit_rate_vs_bm: number;
  win_loss_ratio: number;
  alpha_annualized: number;
  beta: number;
  volatility: number;
  best_day: { date: string; return: number };
  worst_day: { date: string; return: number };
}

function nyYmdFromMs(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/** Reduce intraday+daily equity points to one synthetic close per NY calendar day (last sample in each day). */
export function equityCurveToDailyCloses(curve: EquityPoint[]): DailyCloseRow[] {
  const sorted = [...curve].sort((a, b) => pointToMs(a.time) - pointToMs(b.time));
  const byDay = new Map<string, { ms: number; value: number }>();
  for (const p of sorted) {
    const ms = pointToMs(p.time);
    const ymd = nyYmdFromMs(ms);
    const prev = byDay.get(ymd);
    if (!prev || ms >= prev.ms) byDay.set(ymd, { ms, value: p.value });
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, row]) => ({ date, close: row.value }));
}

function windowStartMs(window: TimeWindow): number {
  if (window === "ALL") return 0;
  if (window === "1D") return nyStartOfTodayUtcMs();
  const days = windowToDays(window);
  return Date.now() - days * 24 * 60 * 60 * 1000;
}

/** Daily closes restricted to dates that fall inside the same window filter as `filterCurveByWindow`. */
export function dailyClosesForWindow(daily: DailyCloseRow[], window: TimeWindow): DailyCloseRow[] {
  const start = windowStartMs(window);
  if (window === "ALL") return daily;
  return daily.filter((d) => {
    const noon = new Date(`${d.date}T17:00:00.000Z`).getTime();
    return noon >= start;
  });
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function stdSample(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / (arr.length - 1));
}

function closesToReturns(daily: DailyCloseRow[]): { endDates: string[]; prevDates: string[]; rets: number[] } {
  const rets: number[] = [];
  const endDates: string[] = [];
  const prevDates: string[] = [];
  for (let i = 1; i < daily.length; i++) {
    const prev = daily[i - 1]!.close;
    const curr = daily[i]!.close;
    if (prev > 0 && Number.isFinite(curr)) {
      rets.push(curr / prev - 1);
      endDates.push(daily[i]!.date);
      prevDates.push(daily[i - 1]!.date);
    }
  }
  return { endDates, prevDates, rets };
}

function buildCloseLookup(rows: DailyCloseRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.date, r.close);
  return m;
}

/** Equal-weight daily return over the same calendar steps as the portfolio return series. */
function equalWeightReturnsForSteps(endDates: string[], prevDates: string[], perTickerDaily: DailyCloseRow[][]): number[] {
  const lookups = perTickerDaily.map(buildCloseLookup);
  const out: number[] = [];
  for (let i = 0; i < endDates.length; i++) {
    const end = endDates[i]!;
    const prev = prevDates[i]!;
    const ratios: number[] = [];
    for (const lk of lookups) {
      const c0 = lk.get(prev);
      const c1 = lk.get(end);
      if (c0 != null && c1 != null && c0 > 0) ratios.push(c1 / c0 - 1);
    }
    out.push(ratios.length > 0 ? ratios.reduce((a, b) => a + b, 0) / ratios.length : 0);
  }
  return out;
}

function spyReturnsForSteps(endDates: string[], prevDates: string[], spy: DailyCloseRow[]): number[] {
  const lk = buildCloseLookup(spy);
  const out: number[] = [];
  for (let i = 0; i < endDates.length; i++) {
    const end = endDates[i]!;
    const prev = prevDates[i]!;
    const c0 = lk.get(prev);
    const c1 = lk.get(end);
    out.push(c0 != null && c1 != null && c0 > 0 ? c1 / c0 - 1 : 0);
  }
  return out;
}

function alignThree(
  portfolioRets: number[],
  bmRets: number[],
  spyRets: number[],
): { p: number[]; b: number[]; s: number[] } {
  const n = Math.min(portfolioRets.length, bmRets.length, spyRets.length);
  return {
    p: portfolioRets.slice(-n),
    b: bmRets.slice(-n),
    s: spyRets.slice(-n),
  };
}

/** Max drawdown on simple return series as negative fraction of peak equity. */
function maxDrawdownFromReturns(rets: number[]): number {
  let peak = 1;
  let equity = 1;
  let maxDD = 0;
  for (const r of rets) {
    equity *= 1 + r;
    peak = Math.max(peak, equity);
    maxDD = Math.min(maxDD, (equity - peak) / peak);
  }
  return maxDD;
}

export interface BenchInput {
  /** Per ticker, sorted daily closes (any span; aligned by calendar date string). */
  tickerDailies: DailyCloseRow[][];
  spyDaily: DailyCloseRow[];
}

export function groupCandleRowsForBench(
  rows: { ticker: string; timestamp: string; close: number }[],
  equityTickers: string[],
): BenchInput {
  const byTicker = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const t = r.ticker.toUpperCase();
    const d = r.timestamp.slice(0, 10);
    if (!byTicker.has(t)) byTicker.set(t, new Map());
    if (r.close > 0) byTicker.get(t)!.set(d, r.close);
  }
  const toSortedDaily = (m: Map<string, number> | undefined): DailyCloseRow[] => {
    if (!m) return [];
    return [...m.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, close]) => ({ date, close }));
  };
  const spyDaily = toSortedDaily(byTicker.get("SPY"));
  const tickerDailies = equityTickers.map((sym) => toSortedDaily(byTicker.get(sym.toUpperCase())));
  return { spyDaily, tickerDailies };
}

export function computeMetrics(
  equityCurve: EquityPoint[],
  window: TimeWindow,
  bench: BenchInput | null,
): PerformanceMetrics | null {
  const sliced = filterCurveByWindow(equityCurve, window);
  const dailyAll = equityCurveToDailyCloses(sliced);
  const daily = dailyClosesForWindow(dailyAll, window);
  if (daily.length < 4) return null;

  const { endDates, prevDates, rets: portRetsFull } = closesToReturns(daily);
  if (portRetsFull.length < 3) return null;

  let portRets = portRetsFull;
  let bmRets: number[];
  let spyRets: number[];

  if (bench && bench.spyDaily.length >= 5) {
    bmRets =
      bench.tickerDailies.length > 0
        ? equalWeightReturnsForSteps(endDates, prevDates, bench.tickerDailies)
        : spyReturnsForSteps(endDates, prevDates, bench.spyDaily);
    spyRets = spyReturnsForSteps(endDates, prevDates, bench.spyDaily);
    const aligned = alignThree(portRets, bmRets, spyRets);
    if (aligned.p.length >= 3) {
      portRets = aligned.p;
      bmRets = aligned.b;
      spyRets = aligned.s;
    } else {
      portRets = portRetsFull;
      bmRets = new Array(portRets.length).fill(0);
      spyRets = [...portRets];
    }
  } else {
    bmRets = new Array(portRets.length).fill(0);
    spyRets = [...portRets];
  }

  const n = portRets.length;
  const m = (arr: number[]) => mean(arr);

  const pStd = stdSample(portRets);
  const sharpe = pStd > 1e-12 ? (m(portRets) / pStd) * Math.sqrt(252) : 0;
  const bStd = stdSample(bmRets);
  const bmSharpe = bStd > 1e-12 ? (m(bmRets) / bStd) * Math.sqrt(252) : 0;

  const downside = portRets.filter((r) => r < 0);
  const downsideStd = downside.length > 2 ? stdSample(downside) : 0.001;
  const sortino = downsideStd > 0 ? (m(portRets) / downsideStd) * Math.sqrt(252) : 0;
  const bmDown = bmRets.filter((r) => r < 0);
  const bmDownStd = bmDown.length > 2 ? stdSample(bmDown) : 0.001;
  const bmSortino = bmDownStd > 0 ? (m(bmRets) / bmDownStd) * Math.sqrt(252) : 0;

  const maxDD = maxDrawdownFromReturns(portRets);
  const bmMaxDD = maxDrawdownFromReturns(bmRets);

  const excessReturns = portRets.map((r, i) => r - bmRets[i]!);
  const hitRate = excessReturns.filter((r) => r > 0).length / n;

  const wins = excessReturns.filter((r) => r > 0);
  const losses = excessReturns.filter((r) => r < 0);
  const winLoss =
    wins.length > 0 && losses.length > 0 && mean(losses) !== 0 ? mean(wins) / Math.abs(mean(losses)) : 0;

  const alpha = (m(portRets) - m(bmRets)) * 252;

  const spyMean = m(spyRets);
  const portMean = m(portRets);
  const covariance =
    n > 1 ? portRets.reduce((s, r, i) => s + (r - portMean) * (spyRets[i]! - spyMean), 0) / (n - 1) : 0;
  const spyVar = n > 1 ? spyRets.reduce((s, r) => s + (r - spyMean) ** 2, 0) / (n - 1) : 0;
  const beta = spyVar > 1e-18 ? covariance / spyVar : 1;

  const volatility = pStd * Math.sqrt(252);

  let bestIdx = 0;
  let worstIdx = 0;
  for (let i = 1; i < portRets.length; i++) {
    if (portRets[i]! > portRets[bestIdx]!) bestIdx = i;
    if (portRets[i]! < portRets[worstIdx]!) worstIdx = i;
  }

  return {
    sharpe,
    sharpe_vs_bm: sharpe - bmSharpe,
    sortino,
    sortino_vs_bm: sortino - bmSortino,
    max_drawdown: maxDD,
    max_drawdown_vs_bm: maxDD - bmMaxDD,
    hit_rate: hitRate,
    hit_rate_vs_bm: hitRate - 0.5,
    win_loss_ratio: winLoss,
    alpha_annualized: alpha,
    beta,
    volatility,
    best_day: { date: endDates[bestIdx] ?? "", return: portRets[bestIdx] ?? 0 },
    worst_day: { date: endDates[worstIdx] ?? "", return: portRets[worstIdx] ?? 0 },
  };
}
