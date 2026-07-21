/**
 * Single OHLCV bar. `date` is either `YYYY-MM-DD` (daily CSV) or full ISO-8601 UTC (e.g. Supabase
 * 15m bars) so lightweight-charts can use it as `Time`.
 */
export interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * Upper bound for “as of” report queries: full ISO bars use the bar instant; date-only `YYYY-MM-DD`
 * uses end of that UTC calendar day so same-day cycle timestamps qualify.
 */
export function candleAsOfInstant(c: Candle): Date {
  if (c.date.includes("T")) return new Date(c.date);
  const day = c.date.slice(0, 10);
  return new Date(`${day}T23:59:59.999Z`);
}

/** Crosshair / hover snapshot for the legend overlay. */
export interface CrosshairCandleSnapshot {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type ChartType = "candlestick" | "line" | "area";

export type TimeframeKey = "1D" | "1W" | "1M" | "3M" | "6M" | "1Y" | "ALL";
