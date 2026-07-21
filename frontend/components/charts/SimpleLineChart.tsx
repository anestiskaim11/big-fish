"use client";

import { useChartContainerSize } from "@/hooks/useChartContainerSize";
import { formatChartDateNy, utcSecondsFromChartTime, withHiddenLeadingTickMark } from "@/lib/chartTimeAxis";
import { isoDateAdd, nyCalendarDate, pointToMs, windowToDays } from "@/lib/portfolio";
import type { TimeWindow } from "@/lib/types";
import { ColorType, LineSeries, LineStyle, createChart } from "lightweight-charts";
import type { Time } from "lightweight-charts";
import { useEffect, useMemo, useRef } from "react";

export function SimpleLineChart({
  points,
  window,
  color = "#448aff",
  baseline,
  secondary,
}: {
  points: { time: string; value: number }[];
  window: TimeWindow;
  color?: string;
  baseline?: number;
  secondary?: { time: string; value: number }[];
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

  const chartData = useMemo(
    () => data.map((p) => ({ time: p.time.slice(0, 10) as Time, value: p.value })),
    [data],
  );

  const minTimeSec = chartData.length > 0 ? utcSecondsFromChartTime(chartData[0]!.time) : undefined;

  useEffect(() => {
    if (!elRef.current || width < 1 || height < 1) return;
    const tickMarkFormatter = withHiddenLeadingTickMark(
      (time) => formatChartDateNy(time, false),
      minTimeSec,
    );

    const chart = createChart(elRef.current, {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#9ba1b0" },
      grid: { vertLines: { color: "rgba(42,46,61,0.5)" }, horzLines: { color: "rgba(42,46,61,0.5)" } },
      timeScale: { borderColor: "#2a2e3d", tickMarkFormatter },
      width,
      height,
    });
    const line = chart.addSeries(LineSeries, { color, lineWidth: 2 });
    line.setData(chartData);
    if (secondaryFiltered && secondaryFiltered.length > 0) {
      const sec = chart.addSeries(LineSeries, { color: "#b388ff", lineStyle: LineStyle.Dashed, lineWidth: 2 });
      sec.setData(secondaryFiltered.map((p) => ({ time: p.time.slice(0, 10) as Time, value: p.value })));
    }
    if (typeof baseline === "number") {
      line.createPriceLine({ price: baseline, color: "#636980", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: "baseline" });
    }
    chart.timeScale().fitContent();

    return () => {
      chart.remove();
    };
  }, [chartData, color, baseline, secondaryFiltered, width, height, minTimeSec]);

  return (
    <div className="relative min-h-0 overflow-hidden">
      <div ref={elRef} className="h-[240px] w-full md:h-[260px]" />
    </div>
  );
}
