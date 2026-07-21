"use client";

import { formatBrokerPnlCell, mapHoldingsToBrokerRows } from "@/lib/brokerHoldings";
import { formatCurrency, formatScore, formatWeight } from "@/lib/format";
import type { AiTradingRow, AlpacaCurrentHoldingRow } from "@/lib/types";
import Link from "next/link";
import { useMemo, useState } from "react";

type SortKey = "ticker" | "weight" | "score" | "value" | "pnl";

export function HoldingsTable({
  holdings,
  multipliers,
  currentHoldings,
}: {
  holdings: AiTradingRow[];
  multipliers: Record<string, number>;
  currentHoldings: AlpacaCurrentHoldingRow[];
}) {
  const [sortKey, setSortKey] = useState<SortKey>("weight");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const rows = useMemo(() => {
    const list = mapHoldingsToBrokerRows(holdings, currentHoldings);

    const dir = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      switch (sortKey) {
        case "ticker":
          return dir * a.h.ticker.localeCompare(b.h.ticker);
        case "weight":
          return dir * (Number(a.h.portfolio_weight ?? 0) - Number(b.h.portfolio_weight ?? 0));
        case "score":
          return dir * (Number(a.h.combined_score ?? 0) - Number(b.h.combined_score ?? 0));
        case "value":
          return dir * ((a.mv ?? 0) - (b.mv ?? 0));
        case "pnl":
          return dir * ((a.uPnl ?? 0) - (b.uPnl ?? 0));
        default:
          return 0;
      }
    });
    return list;
  }, [holdings, currentHoldings, sortKey, sortDir]);

  const onHeader = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const th = (key: SortKey, label: string) => (
    <th className="cursor-pointer px-2 py-2 hover:text-[--text-primary]" onClick={() => onHeader(key)}>
      {label}
      {sortKey === key ? (sortDir === "desc" ? " ▼" : " ▲") : ""}
    </th>
  );

  return (
    <section className="card overflow-x-auto">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[--text-secondary]">Holdings</h3>
      <table className="min-w-full text-sm max-sm:text-xs">
        <thead className="text-left text-xs uppercase tracking-wider text-[--text-secondary]">
          <tr>
            {th("ticker", "Ticker")}
            {th("weight", "Model Weight")}
            {th("score", "Technical Score")}
            <th className="px-2 py-2">Risk Adjustment</th>
            <th className="px-2 py-2">Shares</th>
            {th("value", "Value")}
            {th("pnl", "P&L")}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ h, mv, uPnl, uPct, qty }) => {
            const score = Number(h.combined_score ?? 0);
            const mult = multipliers[h.ticker.toUpperCase()] ?? multipliers[h.ticker] ?? 1;
            return (
              <tr
                key={h.ticker}
                className="border-t border-[#2a2e3d] transition-colors hover:bg-[--accent-bg] hover:shadow-[inset_0_0_0_1px_rgba(0,191,165,0.25)]"
              >
                <td className="px-2 py-2 font-semibold text-[--text-primary]">
                  <Link href={`/ticker/${h.ticker}`} className="inline-flex items-center gap-1 hover:text-emerald-300">
                    {h.ticker}
                    <span className={`text-xs ${score >= 0 ? "text-emerald-500" : "text-rose-500"}`}>{score >= 0 ? "▲" : "▼"}</span>
                  </Link>
                </td>
                <td className="px-2 py-2 font-mono">{formatWeight(Number(h.portfolio_weight ?? 0))}</td>
                <td className={`px-2 py-2 font-mono ${score >= 0 ? "text-emerald-400" : "text-rose-400"}`}>{formatScore(score)}</td>
                <td className="px-2 py-2 font-mono" title="Risk multiplier from latest risk analysis">
                  {mult.toFixed(2)}×
                </td>
                <td className="px-2 py-2 font-mono">{qty == null || qty === 0 ? "—" : qty.toLocaleString()}</td>
                <td className="px-2 py-2 font-mono">{mv == null ? "—" : formatCurrency(mv)}</td>
                <td className="px-2 py-2 font-mono">{formatBrokerPnlCell(uPnl, uPct)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
