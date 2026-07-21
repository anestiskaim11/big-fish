import type { TickMarkType, Time } from "lightweight-charts";

const NYTZ = "America/New_York";

export function utcSecondsFromChartTime(t: Time): number {
  if (typeof t === "number") return t;
  if (typeof t === "string") {
    const s = t.length <= 10 ? t.slice(0, 10) : t;
    const ms = Date.parse(s.includes("T") ? s : `${s}T12:00:00Z`);
    return Math.floor(ms / 1000);
  }
  return Math.floor(Date.UTC(t.year, t.month - 1, t.day) / 1000);
}

/** Display labels in US Eastern wall time (DST-aware). */
export function formatChartDateNy(t: Time, withClock = false): string {
  const sec = utcSecondsFromChartTime(t);
  const d = new Date(sec * 1000);
  if (withClock) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: NYTZ,
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(d);
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: NYTZ,
    dateStyle: "medium",
  }).format(d);
}

export type TickMarkFormatter = (time: Time, tickMarkType: TickMarkType, locale: string) => string | null;

/** Suppress leftmost x-axis label (overlaps second tick at chart edge). */
export function withHiddenLeadingTickMark(format: TickMarkFormatter, minTimeSec?: number): TickMarkFormatter {
  if (minTimeSec != null) {
    return (time, tickMarkType, locale) => {
      if (utcSecondsFromChartTime(time) === minTimeSec) return "";
      return format(time, tickMarkType, locale);
    };
  }
  let hideNext = true;
  return (time, tickMarkType, locale) => {
    if (hideNext) {
      hideNext = false;
      return "";
    }
    return format(time, tickMarkType, locale);
  };
}
