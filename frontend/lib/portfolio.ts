import type { AlpacaAccountRow, AlpacaEquityTickRow, AlpacaPositionRow, Candle15Row, TimeWindow } from "@/lib/types";

/** One row of intelligence-run final weights for equity simulation (Supabase `ai_trading_llm`). */
export interface DailyWeightsRow {
  as_of: string;
  final_weights: Record<string, number> | null;
  final_cash_weight?: number | null;
}

export interface CandleCloseRow {
  ticker: string;
  timestamp: string;
  close: number;
}

/**
 * Compound daily returns from target weights and same-day close prices.
 * Matches the spec: apply weight-weighted price change vs previous session.
 */
export function computeEquityCurve(
  dailyWeights: DailyWeightsRow[],
  candles: CandleCloseRow[],
  initialCapital: number,
): { time: string; value: number }[] {
  const priceByDate: Record<string, Record<string, number>> = {};
  for (const c of candles) {
    const date = c.timestamp.slice(0, 10);
    if (!priceByDate[date]) priceByDate[date] = {};
    const cl = Number(c.close);
    if (Number.isFinite(cl) && cl > 0) priceByDate[date][c.ticker.toUpperCase()] = cl;
  }

  const curve: { time: string; value: number }[] = [];
  let equity = initialCapital;
  let prevPrices: Record<string, number> = {};

  for (const dw of dailyWeights) {
    const date = dw.as_of.slice(0, 10);
    const prices = priceByDate[date];
    if (!prices) continue;

    if (Object.keys(prevPrices).length > 0 && curve.length > 0) {
      let dailyReturn = 0;
      const weights = dw.final_weights ?? {};
      for (const [ticker, weight] of Object.entries(weights)) {
        const sym = ticker.toUpperCase();
        const prevPrice = prevPrices[sym];
        const currPrice = prices[sym];
        if (prevPrice && currPrice && prevPrice > 0) {
          dailyReturn += Number(weight) * ((currPrice - prevPrice) / prevPrice);
        }
      }
      equity *= 1 + dailyReturn;
    }

    curve.push({ time: date, value: Math.round(equity * 100) / 100 });
    prevPrices = prices;
  }

  return curve;
}

/** Chart time: business-day string `YYYY-MM-DD` or Unix seconds (UTCTimestamp) for intraday. */
export type ChartTime = string | number;

export interface EquityPoint {
  time: ChartTime;
  value: number;
}

export function windowToDays(window: string): number {
  switch (window) {
    case "1D":
      return 1;
    case "5D":
      return 5;
    case "1M":
      return 30;
    case "3M":
      return 90;
    case "6M":
      return 180;
    case "1Y":
      return 365;
    default:
      return 9999;
  }
}

/** Current calendar date in America/New_York as `YYYY-MM-DD`. */
export function nyCalendarDate(d = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${day}`;
}

/** Add calendar days to a `YYYY-MM-DD` string (UTC date arithmetic; OK for window cutoffs). */
export function isoDateAdd(isoYmd: string, deltaDays: number): string {
  const [y, m, d] = isoYmd.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d) + deltaDays * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** UTC epoch ms for a given NY wall-clock instant (iterative, DST-safe). */
export function nyWallTimeToUtcMs(nyYmd: string, hour: number, minute: number): number {
  const [y, m, d] = nyYmd.split("-").map(Number);
  let t = Date.UTC(y, m - 1, d, hour + 5, minute, 0);
  for (let i = 0; i < 40; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(t));
    const py = Number(parts.find((p) => p.type === "year")?.value);
    const pm = Number(parts.find((p) => p.type === "month")?.value);
    const pd = Number(parts.find((p) => p.type === "day")?.value);
    const ph = Number(parts.find((p) => p.type === "hour")?.value);
    const pmin = Number(parts.find((p) => p.type === "minute")?.value);
    if (py === y && pm === m && pd === d && ph === hour && pmin === minute) return t;
    const want = hour * 60 + minute;
    const got = ph * 60 + pmin;
    t += (want - got) * 60 * 1000;
  }
  return t;
}

export function nyStartOfTodayUtcMs(now = new Date()): number {
  const ymd = nyCalendarDate(now);
  return nyWallTimeToUtcMs(ymd, 0, 0);
}

export function pointToMs(time: ChartTime): number {
  if (typeof time === "number") return time * 1000;
  if (time.length <= 10) return new Date(`${time}T12:00:00.000Z`).getTime();
  return new Date(time).getTime();
}

/** Daily `YYYY-MM-DD` points + intraday UTCTimestamp must not be mixed for one series — use unix seconds everywhere. Daily rows use NY 16:00 (session close anchor). */
export function equityChartTimeToUtcSeconds(time: ChartTime): number {
  if (typeof time === "number") return time;
  const ymd = time.slice(0, 10);
  return Math.floor(nyWallTimeToUtcMs(ymd, 16, 0) / 1000);
}

export function equityPointSortKey(time: ChartTime): number {
  return equityChartTimeToUtcSeconds(time) * 1000;
}

export function filterCurveByWindow(curve: EquityPoint[], window: TimeWindow | string): EquityPoint[] {
  if (window === "ALL") return curve;
  if (window === "1D") {
    const start = nyStartOfTodayUtcMs();
    return curve.filter((p) => pointToMs(p.time) >= start);
  }
  const days = windowToDays(window);
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  return curve.filter((p) => pointToMs(p.time) >= cutoff);
}

function nyYmdFromMs(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/** NY-local 2-minute slot within the calendar day (0 … 719). Last sample in each slot wins. */
function nyTwoMinuteBucketKey(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const min = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const slot = h * 30 + Math.floor(min / 2);
  return `${y}-${m}-${d}-${slot}`;
}

/** Last equity sample per NY calendar day (same rule as metrics daily closes). */
function equityPointsToOnePerNyDay(curve: EquityPoint[]): EquityPoint[] {
  const sorted = [...curve].sort((a, b) => equityPointSortKey(a.time) - equityPointSortKey(b.time));
  const byDay = new Map<string, { ms: number; point: EquityPoint }>();
  for (const p of sorted) {
    const ms = pointToMs(p.time);
    const ymd = nyYmdFromMs(ms);
    const prev = byDay.get(ymd);
    if (!prev || ms >= prev.ms) byDay.set(ymd, { ms, point: p });
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, row]) => row.point);
}

type DailyTagged = { date: string; point: EquityPoint };

/** Non-overlapping 5 calendar-day segments from the first date; last point in each segment. */
function dailySeriesToEveryFiveDays(dailySorted: DailyTagged[]): EquityPoint[] {
  const out: EquityPoint[] = [];
  let i = 0;
  while (i < dailySorted.length) {
    const segStart = dailySorted[i]!.date;
    const segEnd = isoDateAdd(segStart, 4);
    let lastPt = dailySorted[i]!.point;
    let j = i;
    while (j < dailySorted.length && dailySorted[j]!.date <= segEnd) {
      lastPt = dailySorted[j]!.point;
      j++;
    }
    out.push(lastPt);
    i = j;
  }
  return out;
}

/**
 * Chart curve density by portfolio time window (call after `filterCurveByWindow`).
 * Independent of how the chart formats the time axis.
 * 1D: at most one point per NY 2-minute slot; 5D/1M/3M: one per NY day; 6M/1Y/ALL: daily then one per 5 calendar days.
 */
export function downsampleEquityPointsForChart(window: TimeWindow, curve: EquityPoint[]): EquityPoint[] {
  if (curve.length === 0) return curve;

  const sorted = [...curve].sort((a, b) => equityPointSortKey(a.time) - equityPointSortKey(b.time));

  if (window === "1D") {
    const bySlot = new Map<string, EquityPoint>();
    for (const p of sorted) {
      const ms = pointToMs(p.time);
      bySlot.set(nyTwoMinuteBucketKey(ms), p);
    }
    return [...bySlot.values()].sort((a, b) => equityPointSortKey(a.time) - equityPointSortKey(b.time));
  }

  if (window === "5D" || window === "1M" || window === "3M") {
    return equityPointsToOnePerNyDay(sorted);
  }

  if (window === "6M" || window === "1Y" || window === "ALL") {
    const daily = equityPointsToOnePerNyDay(sorted);
    const tagged: DailyTagged[] = daily.map((point) => ({
      date: nyYmdFromMs(pointToMs(point.time)),
      point,
    }));
    return dailySeriesToEveryFiveDays(tagged);
  }

  return sorted;
}

function signedQty(p: AlpacaPositionRow): number {
  const q = Number(p.qty ?? 0);
  if (p.side === "short") return -Math.abs(q);
  return Math.abs(q);
}

/**
 * Mark-to-market portfolio value at each 15m bar: cash + sum(qty * close) using forward-filled closes.
 */
export function buildIntradayEquityFrom15m(positions: AlpacaPositionRow[], cash: number, candles: Candle15Row[]): EquityPoint[] {
  if (candles.length === 0) return [];

  const qtyBySymbol: Record<string, number> = {};
  for (const p of positions) {
    const sym = p.symbol.toUpperCase();
    qtyBySymbol[sym] = signedQty(p);
  }

  const timestamps = [...new Set(candles.map((c) => c.timestamp))].sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
  const byTs = new Map<string, Candle15Row[]>();
  for (const c of candles) {
    const arr = byTs.get(c.timestamp) ?? [];
    arr.push(c);
    byTs.set(c.timestamp, arr);
  }

  const lastClose: Record<string, number> = {};
  const out: EquityPoint[] = [];

  for (const ts of timestamps) {
    const rows = byTs.get(ts) ?? [];
    for (const row of rows) {
      const sym = row.ticker.toUpperCase();
      const cl = Number(row.close ?? 0);
      if (cl > 0) lastClose[sym] = cl;
    }
    let mv = 0;
    for (const sym of Object.keys(qtyBySymbol)) {
      const q = qtyBySymbol[sym];
      const px = lastClose[sym];
      if (px != null && Number.isFinite(px)) mv += q * px;
    }
    const value = Math.round((cash + mv) * 100) / 100;
    const sec = Math.floor(new Date(ts).getTime() / 1000);
    out.push({ time: sec, value });
  }

  return out;
}

/** Map DB equity ticks → chart points (unix seconds, broker equity). */
export function equityTicksToIntradayPoints(
  ticks: Pick<AlpacaEquityTickRow, "sampled_at" | "equity" | "portfolio_value">[],
): EquityPoint[] {
  const out: EquityPoint[] = [];
  for (const t of ticks) {
    const v = Number(t.equity ?? t.portfolio_value ?? NaN);
    if (!Number.isFinite(v)) continue;
    const sec = Math.floor(new Date(t.sampled_at).getTime() / 1000);
    out.push({ time: sec, value: Math.round(v * 100) / 100 });
  }
  return out;
}

/** Split combined curve into points before today's NY midnight vs today (numeric intraday + same-day daily string row). */
export function splitEquityCurveAtNyToday(curve: EquityPoint[], nyTodayYmd: string): { historic: EquityPoint[]; todaySegment: EquityPoint[] } {
  const nyStartMs = nyStartOfTodayUtcMs();
  const historic: EquityPoint[] = [];
  const todaySegment: EquityPoint[] = [];
  for (const p of curve) {
    if (typeof p.time === "number") {
      if (p.time * 1000 >= nyStartMs) todaySegment.push(p);
      else historic.push(p);
      continue;
    }
    const iso = typeof p.time === "string" ? p.time.slice(0, 10) : "";
    if (iso < nyTodayYmd) historic.push(p);
    else todaySegment.push(p);
  }
  return { historic, todaySegment };
}

export function mergeEquityHistoricAndToday(historic: EquityPoint[], todaySegment: EquityPoint[]): EquityPoint[] {
  return [...historic, ...todaySegment].sort((a, b) => equityPointSortKey(a.time) - equityPointSortKey(b.time));
}

/** Historical daily equity + today's intraday (UTCTimestamp seconds). Excludes same-day daily row when intraday exists. */
export function mergeDailyEquityWithIntraday(
  daily: { time: string; value: number }[],
  intraday: EquityPoint[],
  nyToday: string,
): EquityPoint[] {
  const historical = daily.filter((d) => d.time < nyToday);
  if (intraday.length > 0) return [...historical.map((d) => ({ time: d.time, value: d.value })), ...intraday];
  const todayRow = daily.find((d) => d.time === nyToday);
  if (todayRow) return [...historical.map((d) => ({ time: d.time, value: d.value })), { time: todayRow.time, value: todayRow.value }];
  return daily.map((d) => ({ time: d.time, value: d.value }));
}

/** When the latest Alpaca snapshot is for `nyToday`, pin the trailing chart value to broker equity. */
export function anchorCombinedCurveToAccountSnapshot(
  curve: EquityPoint[],
  nyToday: string,
  account: AlpacaAccountRow | null,
): EquityPoint[] {
  if (!account) return curve;
  const day = typeof account.as_of === "string" ? account.as_of.slice(0, 10) : "";
  if (day !== nyToday) return curve;
  const brokerRaw = Number(account.equity ?? account.portfolio_value);
  if (!Number.isFinite(brokerRaw)) return curve;
  const v = Math.round(brokerRaw * 100) / 100;
  if (curve.length === 0) return [{ time: nyToday, value: v }];
  const copy = [...curve];
  const last = copy[copy.length - 1]!;
  copy[copy.length - 1] = { ...last, value: v };
  return copy;
}
