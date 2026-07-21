"use client";

import { InfoTip } from "@/components/ui/InfoTip";
import { useChartContainerSize } from "@/hooks/useChartContainerSize";
import { AGENT_SERIES } from "@/lib/agents";
import { formatChartDateNy, utcSecondsFromChartTime, withHiddenLeadingTickMark } from "@/lib/chartTimeAxis";
import { isoDateAdd, nyCalendarDate, windowToDays } from "@/lib/portfolio";
import type { AiTradingRow, TimeWindow } from "@/lib/types";
import { ColorType, CrosshairMode, LineSeries, LineStyle, createChart } from "lightweight-charts";
import type { Time } from "lightweight-charts";
import { useEffect, useMemo, useRef } from "react";

export function AgentScoreChart({ weights, window }: { weights: AiTradingRow[]; window: TimeWindow }) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useChartContainerSize(elRef);

  const { a0, a1, a2 } = useMemo(() => {
    const ny = nyCalendarDate();
    let slice = weights;
    if (window !== "ALL") {
      if (window === "1D") {
        const from = isoDateAdd(ny, -10);
        slice = weights.filter((w) => w.as_of >= from);
      } else {
        const from = isoDateAdd(ny, -windowToDays(window));
        slice = weights.filter((w) => w.as_of >= from);
      }
    }
    const toPoints = (key: "agent0_score" | "agent1_score" | "agent2_score") =>
      slice.map((w) => ({ time: w.as_of as Time, value: Number(w[key] ?? 0) }));
    return { a0: toPoints("agent0_score"), a1: toPoints("agent1_score"), a2: toPoints("agent2_score") };
  }, [weights, window]);

  const minTimeSec = a0.length > 0 ? utcSecondsFromChartTime(a0[0]!.time) : undefined;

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
        mode: CrosshairMode.Normal,
        vertLine: { color: "#636980", width: 1, style: LineStyle.Dashed },
        horzLine: { color: "#636980", width: 1, style: LineStyle.Dashed },
      },
      timeScale: { borderColor: "#2a2e3d", tickMarkFormatter },
      rightPriceScale: { borderColor: "#2a2e3d" },
      width,
      height,
    });

    const dataSets = [a0, a1, a2];
    const seriesApis = [];
    for (let idx = 0; idx < AGENT_SERIES.length; idx++) {
      const meta = AGENT_SERIES[idx]!;
      const pts = dataSets[idx] ?? [];
      const line = chart.addSeries(LineSeries, { color: meta.color, lineWidth: 2 });
      line.setData(pts);
      seriesApis.push(line);
    }
    if (a0.length + a1.length + a2.length > 0) {
      seriesApis[0]?.createPriceLine({
        price: 0,
        color: "rgba(99,105,128,0.85)",
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: false,
      });
    }
    chart.timeScale().fitContent();

    return () => {
      chart.remove();
    };
  }, [a0, a1, a2, width, height, minTimeSec]);

  return (
    <div>
      <div className="relative min-h-0 overflow-hidden">
        <div ref={elRef} className="h-[240px] w-full md:h-[260px]" />
      </div>
      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-xs text-[--text-secondary]">
        {AGENT_SERIES.map((a) => (
          <span key={a.key} className="inline-flex items-center gap-1">
            <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: a.color }} aria-hidden />{" "}
            {a.label}
            <InfoTip text={a.description} />
          </span>
        ))}
      </div>
    </div>
  );
}
