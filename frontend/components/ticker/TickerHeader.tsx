import {
  brokerMarketValue,
  brokerQty,
  brokerUnrealizedPnl,
  formatBrokerPnlCell,
  hasOpenBrokerPosition,
} from "@/lib/brokerHoldings";
import { formatCurrency, formatPercent, formatScore, formatSignedCurrency, formatWeight } from "@/lib/format";
import type { AiTradingRow, AlpacaCurrentHoldingRow, TickerRow } from "@/lib/types";
import Link from "next/link";

export function TickerHeader({
  symbol,
  tickerMeta,
  headerPrice,
  prevClose,
  latestWeight,
  currentHolding,
}: {
  symbol: string;
  tickerMeta: TickerRow | null;
  headerPrice: number;
  prevClose: number;
  latestWeight: AiTradingRow | undefined;
  currentHolding: AlpacaCurrentHoldingRow | null;
}) {
  const upper = symbol.toUpperCase();
  const delta = headerPrice - prevClose;
  const deltaPct = prevClose > 0 ? delta / prevClose : 0;
  const showPosition = hasOpenBrokerPosition(currentHolding);
  const qty = brokerQty(currentHolding);
  const mv = brokerMarketValue(currentHolding);
  const { uPnl, uPct } = brokerUnrealizedPnl(currentHolding);

  return (
    <header className="card">
      <Link href="/" className="text-sm text-[--text-secondary] transition-colors hover:text-[--accent-light]">
        ← Big Fish Dashboard
      </Link>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-[#e8eaed]">
        {upper} — {tickerMeta?.name ?? upper}
      </h1>
      <p className={`mt-2 text-lg font-medium ${delta >= 0 ? "text-[#00c853]" : "text-[#ff1744]"}`}>
        {formatCurrency(headerPrice)} {formatSignedCurrency(delta)} ({formatPercent(deltaPct)}) {delta >= 0 ? "▲" : "▼"} today
      </p>
      <p className="mt-2 text-sm leading-relaxed text-[--text-secondary]">
        Model weight: {formatWeight(Number(latestWeight?.portfolio_weight ?? 0))} | Technical score:{" "}
        <span className="font-[family-name:var(--font-jetbrains-mono)] text-[--text-primary]">
          {formatScore(Number(latestWeight?.combined_score ?? 0))}
        </span>
      </p>
      {showPosition && qty != null ? (
        <p className="mt-2 text-sm text-[#9ba1b0]">
          Position:{" "}
          <span className="font-mono text-[#e8eaed]">{qty.toLocaleString()}</span> sh ·{" "}
          <span className="font-mono text-[#e8eaed]">{mv != null ? formatCurrency(mv) : "—"}</span> · U.P&L{" "}
          <span className="font-mono">{formatBrokerPnlCell(uPnl, uPct)}</span>
        </p>
      ) : null}
    </header>
  );
}
