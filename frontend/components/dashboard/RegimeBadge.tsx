import type { MarketRegime } from "@/lib/types";

const cls: Record<string, string> = {
  risk_on: "bg-emerald-500/15 text-emerald-400 border-emerald-500/40",
  risk_off: "bg-rose-500/15 text-rose-400 border-rose-500/40",
  transitioning: "bg-amber-500/15 text-amber-400 border-amber-500/40",
  crisis: "bg-rose-600/20 text-rose-300 border-rose-500/50 animate-pulse",
};

export function RegimeBadge({ regime }: { regime: MarketRegime | null | undefined }) {
  const label = regime ?? "unknown";
  const text = label.replace(/_/g, " ");
  return (
    <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide ${cls[label] ?? "border-[#2a2e3d] text-[#9ba1b0]"}`}>
      {text}
    </span>
  );
}
