import { formatCurrency, formatPercent } from "@/lib/format";
import type { AiTradingRow, AlpacaCurrentHoldingRow } from "@/lib/types";
import type { ReactNode } from "react";

export function brokerHoldingsBySymbol(holdings: AlpacaCurrentHoldingRow[]): Map<string, AlpacaCurrentHoldingRow> {
  const m = new Map<string, AlpacaCurrentHoldingRow>();
  for (const p of holdings) m.set(p.symbol.toUpperCase(), p);
  return m;
}

export function brokerHoldingBySymbol(
  holdings: AlpacaCurrentHoldingRow[],
  symbol: string,
): AlpacaCurrentHoldingRow | null {
  return brokerHoldingsBySymbol(holdings).get(symbol.toUpperCase()) ?? null;
}

export function brokerQty(broker: AlpacaCurrentHoldingRow | null): number | null {
  if (broker?.qty == null) return null;
  return Number(broker.qty);
}

export function brokerMarketValue(broker: AlpacaCurrentHoldingRow | null): number | null {
  if (broker?.market_value == null) return null;
  return Number(broker.market_value);
}

export function brokerUnrealizedPnl(broker: AlpacaCurrentHoldingRow | null): {
  uPnl: number | null;
  uPct: number | null;
} {
  const uPnl = broker?.unrealized_pl != null ? Number(broker.unrealized_pl) : null;
  const uPct = broker?.unrealized_plpc != null ? Number(broker.unrealized_plpc) : null;
  return { uPnl, uPct };
}

export function hasOpenBrokerPosition(broker: AlpacaCurrentHoldingRow | null): boolean {
  const qty = brokerQty(broker);
  return qty != null && qty !== 0;
}

export function formatBrokerPnlCell(uPnl: number | null, uPct: number | null): ReactNode {
  if (uPnl == null || uPct == null) return "—";
  return (
    <span className={uPnl >= 0 ? "text-emerald-400" : "text-rose-400"}>
      {formatCurrency(uPnl)} ({formatPercent(uPct)})
    </span>
  );
}

export function mapHoldingsToBrokerRows(
  holdings: AiTradingRow[],
  currentHoldings: AlpacaCurrentHoldingRow[],
) {
  const holdingBySymbol = brokerHoldingsBySymbol(currentHoldings);
  return holdings.map((h) => {
    const sym = h.ticker.toUpperCase();
    const broker = holdingBySymbol.get(sym) ?? null;
    const { uPnl, uPct } = brokerUnrealizedPnl(broker);
    return {
      h,
      broker,
      mv: brokerMarketValue(broker),
      uPnl,
      uPct,
      qty: brokerQty(broker),
    };
  });
}
