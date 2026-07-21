import { formatCurrency, formatDate } from "@/lib/format";
import type { AiTradingOrderRow } from "@/lib/types";

export function TradesTimeline({ trades }: { trades: AiTradingOrderRow[] }) {
  return (
    <section className="card">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[--text-secondary]">Recent Trades</h3>
      <div className="space-y-2 text-sm">
        {trades.slice(0, 10).map((t) => (
          <div key={t.id} className="flex items-center justify-between rounded-md border border-[#2a2e3d] bg-[#131722] px-3 py-2">
            <div className="flex items-center gap-3">
              <span className="text-[#9ba1b0]">{formatDate(t.as_of)}</span>
              <span className={t.side === "buy" ? "font-semibold text-emerald-400" : "font-semibold text-rose-400"}>{t.side.toUpperCase()}</span>
              <span>{t.qty ?? 0}</span>
              <span className="font-semibold">{t.ticker}</span>
              <span className="text-[#9ba1b0]">@ {formatCurrency(Number(t.filled_price ?? t.limit_price ?? 0))}</span>
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${
                t.status === "filled"
                  ? "bg-emerald-500/15 text-emerald-400"
                  : t.status === "pending"
                    ? "bg-amber-500/15 text-amber-400"
                    : "bg-rose-500/15 text-rose-400"
              }`}
            >
              <span className="opacity-90">●</span>
              {t.status}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
