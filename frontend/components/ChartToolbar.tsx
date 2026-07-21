"use client";

import type { ChartType, TimeframeKey } from "@/types/chart";
import { CircleDot, Expand, Newspaper, RotateCcw } from "lucide-react";
import type { RefObject } from "react";

const TIMEFRAMES: TimeframeKey[] = ["1D", "1W", "1M", "3M", "6M", "1Y", "ALL"];

export interface ChartToolbarProps {
  newsPanelOpen: boolean;
  onToggleNewsPanel: () => void;
  /** User preference: show markers when the current range allows them (`newsMarkersAllowed`). */
  chartNewsMarkersVisible: boolean;
  onToggleChartNewsMarkers: () => void;
  /** When false, chart markers are disabled for this timeframe; Markers toggle is inactive. */
  newsMarkersAllowed: boolean;
  timeframe: TimeframeKey;
  onTimeframe: (tf: TimeframeKey) => void;
  chartType: ChartType;
  onChartType: (t: ChartType) => void;
  showSma20: boolean;
  showSma50: boolean;
  showEma20: boolean;
  onToggleSma20: () => void;
  onToggleSma50: () => void;
  onToggleEma20: () => void;
  onResetZoom: () => void;
  fullscreenTargetRef: RefObject<HTMLElement | null>;
}

function tfBtn(
  active: boolean,
  onClick: () => void,
  label: string
) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
        active
          ? "bg-[#2962ff] text-white"
          : "bg-[#1e222d] text-[#868993] hover:bg-[#2a2e39] hover:text-[#d1d4dc]"
      }`}
    >
      {label}
    </button>
  );
}

export function ChartToolbar({
  newsPanelOpen,
  onToggleNewsPanel,
  chartNewsMarkersVisible,
  onToggleChartNewsMarkers,
  newsMarkersAllowed,
  timeframe,
  onTimeframe,
  chartType,
  onChartType,
  showSma20,
  showSma50,
  showEma20,
  onToggleSma20,
  onToggleSma50,
  onToggleEma20,
  onResetZoom,
  fullscreenTargetRef,
}: ChartToolbarProps) {
  const requestFs = () => {
    const el = fullscreenTargetRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen();
    }
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#2a2e39] bg-[#1e222d] px-3 py-2">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-[#5d606b]">
        Range
      </span>
      <div className="flex flex-wrap gap-1">
        {TIMEFRAMES.map((tf) => (
          <span key={tf}>{tfBtn(timeframe === tf, () => onTimeframe(tf), tf)}</span>
        ))}
      </div>

      <div className="mx-1 hidden h-5 w-px bg-[#2a2e39] sm:block" aria-hidden />

      <span className="text-[10px] font-semibold uppercase tracking-wide text-[#5d606b]">
        Chart
      </span>
      <div className="flex gap-1">
        {tfBtn(chartType === "candlestick", () => onChartType("candlestick"), "Candles")}
        {tfBtn(chartType === "line", () => onChartType("line"), "Line")}
        {tfBtn(chartType === "area", () => onChartType("area"), "Area")}
      </div>

      <div className="mx-1 hidden h-5 w-px bg-[#2a2e39] md:block" aria-hidden />

      <span className="text-[10px] font-semibold uppercase tracking-wide text-[#5d606b]">
        Indicators
      </span>
      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#868993]">
        <input
          type="checkbox"
          className="accent-[#2962ff]"
          checked={showSma20}
          onChange={onToggleSma20}
        />
        SMA 20
      </label>
      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#868993]">
        <input
          type="checkbox"
          className="accent-[#2962ff]"
          checked={showSma50}
          onChange={onToggleSma50}
        />
        SMA 50
      </label>
      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#868993]">
        <input
          type="checkbox"
          className="accent-[#2962ff]"
          checked={showEma20}
          onChange={onToggleEma20}
        />
        EMA 20
      </label>

      <div className="ml-auto flex items-center gap-1">
        <button
          type="button"
          onClick={onToggleNewsPanel}
          className={`flex items-center gap-1 rounded border px-2 py-1 text-xs transition-colors ${
            newsPanelOpen
              ? "border-[#2962ff] bg-[#2962ff]/15 text-[#d1d4dc]"
              : "border-[#2a2e39] bg-[#131722] text-[#868993] hover:border-[#3d4250] hover:text-[#d1d4dc]"
          }`}
          title={newsPanelOpen ? "Hide news panel" : "Show news panel"}
          aria-pressed={newsPanelOpen}
        >
          <Newspaper className="size-3.5" />
          <span className="hidden sm:inline">News</span>
        </button>
        <button
          type="button"
          disabled={!newsMarkersAllowed}
          onClick={onToggleChartNewsMarkers}
          className={`flex items-center gap-1 rounded border px-2 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            chartNewsMarkersVisible && newsMarkersAllowed
              ? "border-[#2962ff] bg-[#2962ff]/15 text-[#d1d4dc]"
              : "border-[#2a2e39] bg-[#131722] text-[#868993] hover:border-[#3d4250] hover:text-[#d1d4dc]"
          }`}
          title={
            newsMarkersAllowed
              ? chartNewsMarkersVisible
                ? "Hide news markers on chart"
                : "Show news markers on chart"
              : "News markers are not used for this range"
          }
          aria-pressed={chartNewsMarkersVisible && newsMarkersAllowed}
        >
          <CircleDot className="size-3.5" />
          <span className="hidden sm:inline">Markers</span>
        </button>
        <button
          type="button"
          onClick={onResetZoom}
          className="flex items-center gap-1 rounded border border-[#2a2e39] bg-[#131722] px-2 py-1 text-xs text-[#868993] hover:border-[#3d4250] hover:text-[#d1d4dc]"
          title="Reset zoom"
        >
          <RotateCcw className="size-3.5" />
          <span className="hidden sm:inline">Reset</span>
        </button>
        <button
          type="button"
          onClick={requestFs}
          className="flex items-center gap-1 rounded border border-[#2a2e39] bg-[#131722] px-2 py-1 text-xs text-[#868993] hover:border-[#3d4250] hover:text-[#d1d4dc]"
          title="Fullscreen"
        >
          <Expand className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
