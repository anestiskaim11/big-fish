"use client";

import { useChartContainerSize } from "@/hooks/useChartContainerSize";
import { withHiddenLeadingTickMark } from "@/lib/chartTimeAxis";
import { clampTooltipPosition } from "@/lib/chartTooltip";
import { formatCurrency, formatPercent } from "@/lib/format";
import {
  downsampleEquityPointsForChart,
  equityChartTimeToUtcSeconds,
  equityPointSortKey,
  filterCurveByWindow,
  nyCalendarDate,
  splitEquityCurveAtNyToday,
  type EquityPoint,
} from "@/lib/portfolio";
import type { TimeWindow } from "@/lib/types";
import { AreaSeries, ColorType, CrosshairMode, LineStyle, createChart, TickMarkType } from "lightweight-charts";
import type { ISeriesApi, MouseEventParams, Time, UTCTimestamp } from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";

const NYTZ = "America/New_York";

function utcSecondsFromChartTime(t: Time): number {
  if (typeof t === "number") return t;
  if (typeof t === "string") return equityChartTimeToUtcSeconds(t.length <= 10 ? t.slice(0, 10) : t);
  return Math.floor(Date.UTC(t.year, t.month - 1, t.day) / 1000);
}

function formatTimeNy(t: Time, withClock: boolean): string {
  const sec = utcSecondsFromChartTime(t);
  const d = new Date(sec * 1000);
  if (withClock) {
    // 1D intraday: clock only (no M/D prefix or comma separators)
    return new Intl.DateTimeFormat("en-US", {
      timeZone: NYTZ,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: NYTZ,
    dateStyle: "medium",
  }).format(d);
}

export function PortfolioChart({
  data,
  timeWindow,
  granularity,
}: {
  data: EquityPoint[];
  timeWindow: TimeWindow;
  granularity: "day" | "intraday";
}) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const areaRef = useRef<ISeriesApi<"Area"> | null>(null);
  const { width, height } = useChartContainerSize(elRef);

  const points = useMemo(() => {
    const windowPts = filterCurveByWindow(data, timeWindow);
    const sampled = downsampleEquityPointsForChart(timeWindow, windowPts);
    if (granularity !== "day") return sampled;
    const ny = nyCalendarDate();
    const { historic, todaySegment } = splitEquityCurveAtNyToday(sampled, ny);
    if (todaySegment.length <= 1) return sampled;
    const last = todaySegment[todaySegment.length - 1]!;
    return [...historic, { time: ny, value: last.value }];
  }, [data, timeWindow, granularity]);

  const positive = points.length > 1 ? points[points.length - 1].value >= points[0].value : true;

  const [tooltip, setTooltip] = useState<{
    left: number;
    top: number;
    timeLabel: string;
    value: number;
    dayPnl: number;
    dayPnlPct: number;
  } | null>(null);

  const chartData = useMemo(
    () =>
      [...points].sort((a, b) => equityPointSortKey(a.time) - equityPointSortKey(b.time)).map((p) => ({
        time: equityChartTimeToUtcSeconds(p.time) as UTCTimestamp,
        value: p.value,
      })),
    [points],
  );

  const minTimeSec = chartData.length > 0 ? Number(chartData[0]!.time) : undefined;

  useEffect(() => {
    if (!elRef.current || width < 1 || height < 1) return;

    const withClock = granularity === "intraday";

    const baseTickMarkFormatter = (time: Time, tickMarkType: TickMarkType, _locale: string) => {
      void _locale;
      if (withClock) {
        return formatTimeNy(time, true);
      }
      return formatTimeNy(time, false);
    };

    const tickMarkFormatter = withHiddenLeadingTickMark(baseTickMarkFormatter, minTimeSec);

    const chart = createChart(elRef.current, {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#9ba1b0", fontSize: 12 },
      localization: {
        locale: "en-US",
        dateFormat: "MMM dd, yyyy",
        timeFormatter: (t: Time) => formatTimeNy(t, withClock),
      },
      grid: { vertLines: { color: "rgba(42,46,61,0.5)" }, horzLines: { color: "rgba(42,46,61,0.5)" } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#636980", width: 1, style: LineStyle.Dashed },
        horzLine: { color: "#636980", width: 1, style: LineStyle.Dashed },
      },
      timeScale: {
        borderColor: "#2a2e3d",
        timeVisible: withClock,
        secondsVisible: false,
        fixLeftEdge: true,
        tickMarkFormatter,
      },
      rightPriceScale: { borderColor: "#2a2e3d" },
      width,
      height,
    });

    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#00bfa5";
    const accentRgb = positive ? accent : "#ff1744";
    const area = chart.addSeries(AreaSeries, {
      lineColor: accentRgb,
      topColor: positive ? "rgba(0,191,165,0.22)" : "rgba(255,23,68,0.2)",
      bottomColor: "transparent",
      lineWidth: 2,
    });
    areaRef.current = area;
    if (chartData.length > 0) area.setData(chartData);
    chart.timeScale().fitContent();

    const onMove = (param: MouseEventParams<Time>) => {
      if (!param.point || param.time === undefined || !wrapRef.current) {
        setTooltip(null);
        return;
      }
      const item = param.seriesData.get(area);
      const value = item && "value" in item && typeof item.value === "number" ? item.value : null;
      if (value == null) {
        setTooltip(null);
        return;
      }
      const t = param.time;
      const timeMs =
        typeof t === "number"
          ? t * 1000
          : typeof t === "string"
            ? equityChartTimeToUtcSeconds(t.length <= 10 ? t.slice(0, 10) : t) * 1000
            : new Date(Date.UTC(t.year, t.month - 1, t.day)).getTime();
      let prev: EquityPoint | undefined;
      for (let i = points.length - 1; i >= 0; i--) {
        if (equityPointSortKey(points[i]!.time) < timeMs) {
          prev = points[i];
          break;
        }
      }
      const prevVal = prev?.value ?? value;
      const dayPnl = value - prevVal;
      const dayPnlPct = prevVal !== 0 ? dayPnl / prevVal : 0;
      const rect = wrapRef.current.getBoundingClientRect();
      const { left, top } = clampTooltipPosition(param.point, rect, { width: 220, height: 72 });
      setTooltip({
        left,
        top,
        timeLabel: formatTimeNy(t, withClock),
        value,
        dayPnl,
        dayPnlPct,
      });
    };

    chart.subscribeCrosshairMove(onMove);

    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      areaRef.current = null;
      chart.remove();
    };
  }, [chartData, positive, granularity, points, timeWindow, width, height, minTimeSec]);

  return (
    <div ref={wrapRef} className="relative min-h-0 overflow-hidden">
      <div ref={elRef} className="h-[320px] w-full md:h-[380px]" />
      {tooltip ? (
        <div
          className="pointer-events-none absolute z-10 max-w-[220px] rounded-md border border-[#2a2e3d] bg-[#1a1d28] px-2 py-1.5 text-xs shadow-lg"
          style={{ left: tooltip.left, top: tooltip.top }}
        >
          <div className="text-[#9ba1b0]">{tooltip.timeLabel}</div>
          <div className="font-mono text-[#e8eaed]">{formatCurrency(tooltip.value)}</div>
          <div className={tooltip.dayPnl >= 0 ? "text-emerald-400" : "text-rose-400"}>
            {formatCurrency(tooltip.dayPnl)} ({formatPercent(tooltip.dayPnlPct)}) vs prev
          </div>
        </div>
      ) : null}
    </div>
  );
}
