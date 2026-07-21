import { formatDate, formatScore, formatWeight } from "@/lib/format";
import type { TickerAnalysis } from "@/lib/types";

function sentimentLabel(n: number): string {
  if (n > 0.25) return "bullish";
  if (n < -0.25) return "bearish";
  return "neutral";
}

function metricCell(label: string, value: string) {
  return (
    <div className="rounded-md border border-[#2a2e3d] bg-[#1a1d28]/80 px-3 py-2">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-[--text-tertiary]">{label}</div>
      <div className="mt-0.5 font-mono text-sm text-[--text-primary]">{value}</div>
    </div>
  );
}

export function TickerAiAnalysisPanel({
  symbol,
  analysis,
  asOf,
  portfolioRiskMultiplier,
}: {
  symbol: string;
  analysis: TickerAnalysis | null;
  asOf: string;
  portfolioRiskMultiplier: number | null;
}) {
  const dateLabel = asOf ? formatDate(asOf) : "—";
  const sentimentRaw = Number(analysis?.sentiment_score ?? analysis?.sentiment ?? NaN);
  const prm = portfolioRiskMultiplier != null && Number.isFinite(Number(portfolioRiskMultiplier)) ? Number(portfolioRiskMultiplier) : null;

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="text-base font-semibold uppercase tracking-[0.05em] text-[--text-secondary]">
          <span className="mr-1 normal-case text-[--text-primary]" aria-hidden>
            🛡️
          </span>
          Risk Analysis — <span className="normal-case text-[--text-primary]">{symbol}</span> —{" "}
          <span className="normal-case font-semibold text-[--text-primary]">{dateLabel}</span>
        </h3>
      </div>

      {!analysis ? (
        <p className="text-sm text-[--text-secondary]">
          No ticker-level risk analysis for this symbol on the latest intelligence run.
        </p>
      ) : (
        <>
          <p className="text-sm text-[--text-primary]">
            Risk multiplier:{" "}
            <span className="font-[family-name:var(--font-jetbrains-mono)] font-semibold">
              {Number(analysis.llm_risk_multiplier ?? 1).toFixed(2)}×
            </span>
          </p>
          <p className="text-xs text-[--text-tertiary]">
            Portfolio risk multiplier:{" "}
            <span className="font-[family-name:var(--font-jetbrains-mono)] text-[--text-secondary]">
              {prm != null ? `${prm.toFixed(2)}×` : "—"}
            </span>
          </p>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {metricCell("Model target weight", formatWeight(Number(analysis.rl_weight ?? 0)))}
            {metricCell("Adjusted weight", formatWeight(Number(analysis.llm_adjusted_weight ?? 0)))}
            {metricCell("Technical score", formatScore(Number(analysis.rl_combined_score ?? 0)))}
            {metricCell(
              "Sentiment",
              Number.isFinite(sentimentRaw) ? `${sentimentRaw.toFixed(2)} (${sentimentLabel(sentimentRaw)})` : "—",
            )}
            {metricCell("Order type", String(analysis.order_type ?? "—"))}
            {metricCell("Urgency", String(analysis.trade_urgency ?? "normal"))}
            {metricCell(
              "Event flag",
              analysis.event_flag != null && String(analysis.event_flag).length > 0 ? String(analysis.event_flag) : "none",
            )}
          </div>

          <div className="space-y-2 border-t border-[#2a2e3d] pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[--text-tertiary]">Risk assessment</h4>
            <p className="text-sm leading-relaxed text-[--text-primary]">
              &ldquo;{String(analysis.llm_reasoning ?? analysis.analysis ?? "No assessment text.")}&rdquo;
            </p>
          </div>

          {analysis.news_summary ? (
            <div className="space-y-2 border-t border-[#2a2e3d] pt-4">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[--text-tertiary]">News</h4>
              <p className="text-sm leading-relaxed text-[--text-secondary]">{String(analysis.news_summary)}</p>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
