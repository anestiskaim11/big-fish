import { formatCurrency, formatDate } from "@/lib/format";
import type { AiTradingOrderRow } from "@/lib/types";

export function TradeHistory({ trades }: { trades: AiTradingOrderRow[] }) {
  const rows = [...trades].sort((a, b) => {
    const ta = a.submitted_at != null ? Date.parse(String(a.submitted_at)) : NaN;
    const tb = b.submitted_at != null ? Date.parse(String(b.submitted_at)) : NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb) && tb !== ta) return tb - ta;
    if (Number.isFinite(tb) && !Number.isFinite(ta)) return -1;
    if (Number.isFinite(ta) && !Number.isFinite(tb)) return 1;
    const byDate = String(b.as_of).localeCompare(String(a.as_of));
    if (byDate !== 0) return byDate;
    return (b.id ?? 0) - (a.id ?? 0);
  });

  return (
    <section className="card overflow-x-auto">
      <h3 className="mb-3 text-base font-semibold uppercase tracking-[0.05em] text-[#9ba1b0]">Trade history</h3>
      <table className="min-w-full text-sm">
        <thead className="text-left text-xs uppercase tracking-wider text-[#9ba1b0]">
          <tr>
            <th className="px-2 py-2">Date</th>
            <th className="px-2 py-2">Side</th>
            <th className="px-2 py-2">Qty</th>
            <th className="px-2 py-2">Price</th>
            <th className="px-2 py-2">Value</th>
            <th className="px-2 py-2">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const price = Number(t.filled_price ?? t.limit_price ?? 0);
            const mono = "font-[family-name:var(--font-jetbrains-mono)] text-[13px] tabular-nums";
            return (
              <tr key={t.id} className="border-t border-[#2a2e3d]">
                <td className={`px-2 py-2 ${mono}`}>{formatDate(t.as_of)}</td>
                <td className={`px-2 py-2 font-semibold ${t.side === "buy" ? "text-[#00c853]" : "text-[#ff1744]"}`}>{t.side.toUpperCase()}</td>
                <td className={`px-2 py-2 ${mono}`}>{t.filled_qty ?? t.qty ?? 0}</td>
                <td className={`px-2 py-2 ${mono}`}>{formatCurrency(price)}</td>
                <td className={`px-2 py-2 ${mono}`}>{formatCurrency(price * Number(t.filled_qty ?? t.qty ?? 0))}</td>
                <td className="px-2 py-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs ${
                      t.status === "filled"
                        ? "bg-emerald-500/15 text-emerald-400"
                        : t.status === "pending"
                          ? "bg-amber-500/15 text-amber-400"
                          : "bg-rose-500/15 text-rose-400"
                    }`}
                  >
                    {t.status}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
