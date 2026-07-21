import type { Candle } from "@/types/chart";
import type { Resolution } from "@/lib/resolution";

const MS_PER_DAY = 86_400_000;

export function candleTimeMs(c: Candle): number {
  const d = c.date;
  if (d.includes("T")) {
    const t = new Date(d).getTime();
    return Number.isFinite(t) ? t : 0;
  }
  if (d.length >= 10) {
    const t = Date.parse(`${d.slice(0, 10)}T00:00:00.000Z`);
    return Number.isFinite(t) ? t : 0;
  }
  const t = Date.parse(d);
  return Number.isFinite(t) ? t : 0;
}

/** Inclusive `from` (optional) and inclusive `to` in wall-clock ms. */
export function filterCandlesByRange(
  candles: Candle[],
  from: Date | undefined,
  to: Date,
): Candle[] {
  const fromMs = from !== undefined ? from.getTime() : -Infinity;
  const toMs = to.getTime();
  return candles.filter((c) => {
    const t = candleTimeMs(c);
    return t >= fromMs && t <= toMs;
  });
}

function bucketStartMs(ms: number, resolution: Resolution): number {
  if (resolution === "15min") {
    const step = 15 * 60 * 1000;
    return Math.floor(ms / step) * step;
  }
  if (resolution === "1hour") {
    const step = 60 * 60 * 1000;
    return Math.floor(ms / step) * step;
  }
  if (resolution === "4hour") {
    const step = 4 * 60 * 60 * 1000;
    return Math.floor(ms / step) * step;
  }
  if (resolution === "1day") {
    const d = new Date(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  const d = new Date(ms);
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dow = new Date(dayStart).getUTCDay();
  const daysFromMonday = (dow + 6) % 7;
  return dayStart - daysFromMonday * MS_PER_DAY;
}

function bucketLabel(bucketMs: number, resolution: Resolution): string {
  if (resolution === "1day" || resolution === "1week") {
    const d = new Date(bucketMs);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  return new Date(bucketMs).toISOString();
}

/**
 * Aggregate candles into larger buckets (first open, max high, min low, last close, sum volume).
 * Works for daily CSV rows or intraday rows.
 */
export function aggregateCandlesToResolution(
  candles: Candle[],
  resolution: Resolution,
): Candle[] {
  if (candles.length === 0) return [];
  const sorted = [...candles].sort((a, b) => candleTimeMs(a) - candleTimeMs(b));

  const groups = new Map<number, Candle[]>();
  for (const c of sorted) {
    const ms = candleTimeMs(c);
    const b = bucketStartMs(ms, resolution);
    const arr = groups.get(b);
    if (arr) arr.push(c);
    else groups.set(b, [c]);
  }

  const keys = [...groups.keys()].sort((a, b) => a - b);
  const out: Candle[] = [];
  for (const k of keys) {
    const g = groups.get(k)!;
    const open = g[0].open;
    const high = Math.max(...g.map((x) => x.high));
    const low = Math.min(...g.map((x) => x.low));
    const close = g[g.length - 1].close;
    const volume = g.reduce((s, x) => s + x.volume, 0);
    out.push({
      date: bucketLabel(k, resolution),
      open,
      high,
      low,
      close,
      volume,
    });
  }
  return out;
}
