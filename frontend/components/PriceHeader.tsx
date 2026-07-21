"use client";

import type { Candle } from "@/types/chart";
import type { EarningsBlackout } from "@/lib/dataAdapter";
import { useState } from "react";

function fmt(n: number, digits = 2) {
  return n.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export interface PriceHeaderProps {
  candles: Candle[];
  lastUpdated: Date | null;
  /** Exchange / index symbol shown in the header (e.g. SPX, SPY). */
  symbol?: string;
  /** Full name next to the symbol. */
  instrumentName?: string;
  cluster?: string;
  earningsBlackout?: EarningsBlackout | null;
}

export function PriceHeader({
  candles,
  lastUpdated,
  symbol = "SPX",
  instrumentName = "S&P 500",
  cluster,
  earningsBlackout,
}: PriceHeaderProps) {
  const [dismissed, setDismissed] = useState(false);
  if (candles.length === 0) {
    return (
      <header className="shrink-0 border-b border-[#2a2e39] px-4 py-3">
        <div className="text-sm text-[#868993]">Loading quote…</div>
      </header>
    );
  }

  const last = candles[candles.length - 1];
  const prev = candles.length >= 2 ? candles[candles.length - 2] : last;
  const chg = last.close - prev.close;
  const pct = prev.close !== 0 ? (chg / prev.close) * 100 : 0;
  const up = chg >= 0;

  return (
    <header className="shrink-0 border-b border-[#2a2e39] px-4 py-3">
      {earningsBlackout && !dismissed ? (
        <div className="mb-3 flex items-center justify-between rounded border border-[#ef5350]/40 bg-[#ef5350]/10 px-3 py-2 text-xs text-[#ef9a9a]">
          <span>
            {symbol} reports earnings {earningsBlackout.date} {earningsBlackout.timeOfDay.toUpperCase()}. Trading paused.
          </span>
          <button type="button" onClick={() => setDismissed(true)} className="text-[#ef9a9a] hover:text-[#ffcdd2]">
            Dismiss
          </button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-baseline gap-2">
            <span className="text-lg font-semibold tracking-tight text-[#d1d4dc]">{symbol}</span>
            <span className="text-xs text-[#868993]">{instrumentName}</span>
            {cluster ? <span className="text-[10px] text-[#5d606b]">{cluster}</span> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-3">
            <span className="text-3xl font-semibold tabular-nums tracking-tight text-[#d1d4dc]">
              {fmt(last.close)}
            </span>
            <span className={`text-sm font-medium tabular-nums ${up ? "text-[#26a69a]" : "text-[#ef5350]"}`}>
              {up ? "+" : ""}
              {fmt(chg)} ({up ? "+" : ""}
              {pct.toFixed(2)}%)
            </span>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-right text-xs sm:grid-cols-4 sm:text-left">
          <div>
            <dt className="text-[#868993]">Open</dt>
            <dd className="font-mono tabular-nums text-[#d1d4dc]">{fmt(last.open)}</dd>
          </div>
          <div>
            <dt className="text-[#868993]">High</dt>
            <dd className="font-mono tabular-nums text-[#d1d4dc]">{fmt(last.high)}</dd>
          </div>
          <div>
            <dt className="text-[#868993]">Low</dt>
            <dd className="font-mono tabular-nums text-[#d1d4dc]">{fmt(last.low)}</dd>
          </div>
          <div>
            <dt className="text-[#868993]">Prev close</dt>
            <dd className="font-mono tabular-nums text-[#d1d4dc]">{fmt(prev.close)}</dd>
          </div>
        </dl>
      </div>
      <p className="mt-2 text-[10px] text-[#5d606b]">
        Last updated:{" "}
        {lastUpdated
          ? lastUpdated.toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })
          : "—"}
      </p>
    </header>
  );
}
