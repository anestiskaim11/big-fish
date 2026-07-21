"use client";

import type { EarningsBlackout, Ticker } from "@/lib/dataAdapter";
import { ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";

export interface TickerSelectorProps {
  tickers: Ticker[];
  selectedSymbol: string;
  blackouts: EarningsBlackout[];
  onSelect: (symbol: string) => void;
}

function blackoutLabel(item: EarningsBlackout): string {
  return `${item.date} ${item.timeOfDay.toUpperCase()}`;
}

export function TickerSelector({ tickers, selectedSymbol, blackouts, onSelect }: TickerSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const bySymbol = useMemo(() => new Map(blackouts.map((b) => [b.ticker, b])), [blackouts]);
  const selected = tickers.find((t) => t.symbol === selectedSymbol) ?? tickers[0];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tickers;
    return tickers.filter((t) => `${t.symbol} ${t.name} ${t.cluster}`.toLowerCase().includes(q));
  }, [tickers, query]);
  const grouped = useMemo(() => {
    const map = new Map<string, Ticker[]>();
    for (const t of filtered) {
      const arr = map.get(t.cluster) ?? [];
      arr.push(t);
      map.set(t.cluster, arr);
    }
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded border border-[#2a2e39] bg-[#131722] px-2 py-1.5 text-xs text-[#d1d4dc]"
      >
        <span className="font-semibold">{selected?.symbol ?? "SPY"}</span>
        <span className="hidden text-[#868993] sm:inline">{selected?.name}</span>
        <ChevronDown className="size-3.5 text-[#868993]" />
      </button>
      {open ? (
        <div className="absolute left-0 top-10 z-50 w-[360px] rounded border border-[#2a2e39] bg-[#1e222d] p-2 shadow-xl">
          <div className="mb-2 flex items-center gap-2 rounded border border-[#2a2e39] bg-[#131722] px-2 py-1">
            <Search className="size-3.5 text-[#868993]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search ticker or name"
              className="w-full bg-transparent text-xs text-[#d1d4dc] outline-none placeholder:text-[#5d606b]"
            />
          </div>
          <div className="max-h-72 overflow-y-auto">
            {grouped.map(([cluster, rows]) => (
              <div key={cluster} className="mb-2">
                <div className="px-1 py-1 text-[10px] font-semibold tracking-wide text-[#868993]">{cluster}</div>
                {rows.map((t) => {
                  const blackout = bySymbol.get(t.symbol);
                  return (
                    <button
                      key={t.symbol}
                      type="button"
                      onClick={() => {
                        onSelect(t.symbol);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-[#2a2e39] ${
                        t.symbol === selectedSymbol ? "bg-[#2a2e39]" : ""
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#d1d4dc]">{t.symbol}</div>
                        <div className="truncate text-[11px] text-[#868993]">{t.name}</div>
                      </div>
                      {blackout ? (
                        <span className="rounded bg-[#ef5350]/20 px-1.5 py-0.5 text-[10px] text-[#ef9a9a]">
                          Earnings {blackoutLabel(blackout)}
                        </span>
                      ) : (
                        <span className="rounded bg-[#2a2e39] px-1.5 py-0.5 text-[10px] text-[#868993]">
                          {t.cluster}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
