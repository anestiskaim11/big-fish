import { formatDate } from "@/lib/format";
import type { AiTradingLlmRow } from "@/lib/types";
import { RegimeBadge } from "./RegimeBadge";

export function NarrativeCard({ analysis }: { analysis: AiTradingLlmRow | null }) {
  if (!analysis) {
    return (
      <section className="card">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[--text-secondary]">
          🐟 Market Intelligence
        </h3>
        <p className="text-sm text-[--text-secondary]">No market intelligence narrative available yet.</p>
      </section>
    );
  }

  return (
    <section className="card">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-[--text-primary]">
          🐟 Market Intelligence — {formatDate(analysis.as_of)}
        </h3>
        <RegimeBadge regime={analysis.market_regime} />
      </div>
      <div className="space-y-3 text-sm leading-relaxed text-[#c7cbd4]">
        <p>
          <span className="font-medium text-[--text-secondary]">Market:</span> {analysis.market_narrative ?? "No market narrative available."}
        </p>
        <p>
          <span className="font-medium text-[--text-secondary]">Portfolio:</span>{" "}
          {analysis.portfolio_narrative ?? "No portfolio narrative available."}
        </p>
        <p>
          <span className="font-medium text-[--text-secondary]">Trades:</span>{" "}
          {analysis.trade_plan_narrative ?? "No trade plan narrative available."}
        </p>
      </div>
    </section>
  );
}
