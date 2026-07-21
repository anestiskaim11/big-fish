"use client";

import { useChartContainerSize } from "@/hooks/useChartContainerSize";
import { formatChartDateNy, utcSecondsFromChartTime, withHiddenLeadingTickMark } from "@/lib/chartTimeAxis";
import { isoDateAdd, nyCalendarDate, pointToMs, windowToDays } from "@/lib/portfolio";
import type { TimeWindow } from "@/lib/types";
import { BaselineSeries, ColorType, LineSeries, LineStyle, createChart } from "lightweight-charts";
import type { Time } from "lightweight-charts";
import { useEffect, useMemo, useRef } from "react";

/** Model weight vs equal-weight baseline, with dashed risk-adjusted target weight overlay. */
export function WeightChart({
  points,
  secondary,
  window,
  baseline,
}: {
  points: { time: string; value: number }[];
  secondary?: { time: string; value: number }[];
  window: TimeWindow;
  baseline: number;
}) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useChartContainerSize(elRef);

  const data = useMemo(() => {
    if (window === "ALL") return points;
    const ny = nyCalendarDate();
    if (window === "1D") {
      const from = isoDateAdd(ny, -10);
      return points.filter((p) => typeof p.time === "string" && p.time.slice(0, 10) >= from);
    }
    const days = windowToDays(window);
    const from = isoDateAdd(ny, -days);
    return points.filter((p) => (typeof p.time === "string" ? p.time.slice(0, 10) >= from : pointToMs(p.time) >= Date.now() - days * 86400000));
  }, [points, window]);

  const secondaryFiltered = useMemo(() => {
    if (!secondary?.length) return secondary;
    if (window === "ALL") return secondary;
    const ny = nyCalendarDate();
    if (window === "1D") {
      const from = isoDateAdd(ny, -10);
      return secondary.filter((p) => typeof p.time === "string" && p.time.slice(0, 10) >= from);
    }
    const days = windowToDays(window);
    const from = isoDateAdd(ny, -days);
    return secondary.filter((p) => (typeof p.time === "string" ? p.time.slice(0, 10) >= from : pointToMs(p.time) >= Date.now() - days * 86400000));
  }, [secondary, window]);

  const baselineData = useMemo(
    () => data.map((p) => ({ time: p.time.slice(0, 10) as Time, value: p.value })),
    [data],
  );

  const secondaryPts = useMemo(
    () => (secondaryFiltered ?? []).map((p) => ({ time: p.time.slice(0, 10) as Time, value: p.value })),
    [secondaryFiltered],
  );

  const minTimeSec = baselineData.length > 0 ? utcSecondsFromChartTime(baselineData[0]!.time) : undefined;

  useEffect(() => {
    if (!elRef.current || width < 1 || height < 1) return;
    const tickMarkFormatter = withHiddenLeadingTickMark(
      (time) => formatChartDateNy(time, false),
      minTimeSec,
    );

    const chart = createChart(elRef.current, {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#9ba1b0", fontSize: 12 },
      grid: { vertLines: { color: "rgba(42,46,61,0.5)" }, horzLines: { color: "rgba(42,46,61,0.5)" } },
      crosshair: {
        vertLine: { color: "#636980", width: 1, style: LineStyle.Dashed },
        horzLine: { color: "#636980", width: 1, style: LineStyle.Dashed },
      },
      timeScale: { borderColor: "#2a2e3d", tickMarkFormatter },
      rightPriceScale: { borderColor: "#2a2e3d" },
      width,
      height,
    });

    const base = chart.addSeries(BaselineSeries, {
      baseValue: { type: "price", price: baseline },
      topLineColor: "#00c853",
      topFillColor1: "rgba(0,200,83,0.22)",
      topFillColor2: "rgba(0,200,83,0.04)",
      bottomLineColor: "#ff1744",
      bottomFillColor1: "rgba(255,23,68,0.04)",
      bottomFillColor2: "rgba(255,23,68,0.2)",
      lineWidth: 2,
    });
    if (baselineData.length > 0) base.setData(baselineData);

    base.createPriceLine({
      price: baseline,
      color: "#636980",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: "baseline",
    });

    if (secondaryPts.length > 0) {
      const sec = chart.addSeries(LineSeries, {
        color: "rgba(179,136,255,0.62)",
        lineStyle: LineStyle.Dashed,
        lineWidth: 2,
      });
      sec.setData(secondaryPts);
    }

    chart.timeScale().fitContent();

    return () => {
      chart.remove();
    };
  }, [baseline, baselineData, secondaryPts, width, height, minTimeSec]);

  return (
    <div className="relative min-h-0 overflow-hidden">
      <div ref={elRef} className="h-[240px] w-full md:h-[260px]" />
    </div>
  );
}
