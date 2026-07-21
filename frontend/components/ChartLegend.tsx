"use client";

import type { CrosshairCandleSnapshot } from "@/types/chart";

function fmt(n: number, digits = 2) {
  return n.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtVol(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  return fmt(n, 0);
}

export interface ChartLegendProps {
  snapshot: CrosshairCandleSnapshot | null;
}

export function ChartLegend({ snapshot }: ChartLegendProps) {
  if (!snapshot) {
    return (
      <div className="pointer-events-none absolute left-2 top-2 z-10 rounded border border-[#2a2e39] bg-[#131722]/95 px-2 py-1.5 font-mono text-[11px] text-[#787b86]">
        Move crosshair for OHLCV
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute left-2 top-2 z-10 rounded border border-[#2a2e39] bg-[#131722]/95 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-[#d1d4dc]">
      <div className="text-[#868993]">{snapshot.date}</div>
      <div>
        <span className="text-[#868993]">O</span> {fmt(snapshot.open)}{" "}
        <span className="text-[#868993]">H</span> {fmt(snapshot.high)}{" "}
        <span className="text-[#868993]">L</span> {fmt(snapshot.low)}{" "}
        <span className="text-[#868993]">C</span> {fmt(snapshot.close)}
      </div>
      <div>
        <span className="text-[#868993]">Vol</span> {fmtVol(snapshot.volume)}
      </div>
    </div>
  );
}
