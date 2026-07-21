"use client";

import type { Candle } from "@/types/chart";
import { ChevronLeft, ChevronRight, List } from "lucide-react";
import type { EarningsBlackout, Ticker } from "@/lib/dataAdapter";

function fmt(n: number, digits = 2) {
  return n.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export interface SidebarProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  activeTicker: string;
  tickers: Ticker[];
  blackouts: EarningsBlackout[];
  latestByTicker: Record<string, Candle | undefined>;
  prevByTicker: Record<string, Candle | undefined>;
  onSelectTicker: (symbol: string) => void;
}

export function Sidebar({
  collapsed,
  onToggleCollapsed,
  activeTicker,
  tickers,
  blackouts,
  latestByTicker,
  prevByTicker,
  onSelectTicker,
}: SidebarProps) {
  const byCluster = tickers.reduce<Record<string, Ticker[]>>((acc, t) => {
    (acc[t.cluster] = acc[t.cluster] ?? []).push(t);
    return acc;
  }, {});
  const blackoutSet = new Set(blackouts.map((b) => b.ticker));
  const tradeableClusters = Object.entries(byCluster).filter(([, rows]) => rows.some((r) => r.tradeable));
  const contextRows = tickers.filter((t) => !t.tradeable);

  return (
    <aside
      className={`flex shrink-0 flex-col border-r border-[#2a2e39] bg-[#1e222d] transition-[width] duration-200 ${
        collapsed ? "w-11" : "w-52"
      }`}
    >
      <div className="flex h-10 items-center justify-between border-b border-[#2a2e39] px-2">
        {!collapsed && (
          <span className="flex items-center gap-1.5 text-xs font-semibold text-[#868993]">
            <List className="size-3.5" />
            Watchlist
          </span>
        )}
        <button
          type="button"
          onClick={onToggleCollapsed}
          className="ml-auto rounded p-1 text-[#868993] hover:bg-[#2a2e39] hover:text-[#d1d4dc]"
          title={collapsed ? "Expand" : "Collapse"}
        >
          {collapsed ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
        </button>
      </div>
      {!collapsed && (
        <div className="flex-1 overflow-auto p-2">
          {tradeableClusters.map(([cluster, rows]) => (
            <div key={cluster} className="mb-2">
              <div className="px-1 py-1 text-[10px] font-semibold text-[#868993]">{cluster}</div>
              {rows
                .filter((r) => r.tradeable)
                .map((t) => {
                  const last = latestByTicker[t.symbol];
                  const prev = prevByTicker[t.symbol] ?? last;
                  const pct = last && prev && prev.close !== 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
                  const up = pct >= 0;
                  return (
                    <button
                      type="button"
                      key={t.symbol}
                      onClick={() => onSelectTicker(t.symbol)}
                      className={`mb-1 w-full rounded border px-2 py-1.5 text-left ${
                        t.symbol === activeTicker
                          ? "border-[#2962ff] bg-[#131722]"
                          : "border-[#2a2e39] bg-[#131722] hover:bg-[#252932]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#d1d4dc]">{t.symbol}</div>
                          <div className="truncate text-[10px] text-[#868993]">{t.name}</div>
                        </div>
                        <div className="text-right">
                          <div className="font-mono text-[11px] text-[#d1d4dc]">{last ? fmt(last.close) : "—"}</div>
                          <div className={`font-mono text-[10px] ${up ? "text-[#26a69a]" : "text-[#ef5350]"}`}>
                            {last ? `${up ? "+" : ""}${pct.toFixed(2)}%` : "—"}
                          </div>
                        </div>
                      </div>
                      <div className="mt-1 flex items-center justify-between">
                        <span className="rounded bg-[#2a2e39] px-1 py-0.5 text-[10px] text-[#868993]">{cluster}</span>
                        {blackoutSet.has(t.symbol) ? <span className="text-[10px] text-[#ef9a9a]">earnings</span> : null}
                      </div>
                    </button>
                  );
                })}
            </div>
          ))}

          <details className="mt-2">
            <summary className="cursor-pointer text-[10px] font-semibold text-[#868993]">Context</summary>
            <div className="mt-1">
              {contextRows.map((t) => (
                <button
                  type="button"
                  key={t.symbol}
                  onClick={() => onSelectTicker(t.symbol)}
                  className="mb-1 w-full rounded border border-[#2a2e39] bg-[#131722] px-2 py-1.5 text-left hover:bg-[#252932]"
                >
                  <div className="text-xs font-semibold text-[#d1d4dc]">{t.symbol}</div>
                  <div className="truncate text-[10px] text-[#868993]">{t.name}</div>
                </button>
              ))}
            </div>
          </details>
        </div>
      )}
    </aside>
  );
}
