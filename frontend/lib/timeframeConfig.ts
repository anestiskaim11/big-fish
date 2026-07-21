import type { Resolution } from "@/lib/resolution";
import type { TimeframeKey } from "@/types/chart";

export interface TimeframeConfig {
  resolution: Resolution;
  /** `null` = full history (ALL). */
  lookbackDays: number | null;
}

export const TIMEFRAME_CONFIG: Record<TimeframeKey, TimeframeConfig> = {
  "1D": { resolution: "15min", lookbackDays: 1 },
  "1W": { resolution: "15min", lookbackDays: 7 },
  "1M": { resolution: "1hour", lookbackDays: 30 },
  "3M": { resolution: "1hour", lookbackDays: 90 },
  "6M": { resolution: "4hour", lookbackDays: 180 },
  "1Y": { resolution: "1day", lookbackDays: 365 },
  ALL: { resolution: "1week", lookbackDays: null },
};

export function getDateRange(tf: TimeframeKey): { from?: Date; to: Date } {
  const to = new Date();
  const cfg = TIMEFRAME_CONFIG[tf];
  if (cfg.lookbackDays === null) return { to };
  const from = new Date(to.getTime() - cfg.lookbackDays * 24 * 60 * 60 * 1000);
  return { from, to };
}
