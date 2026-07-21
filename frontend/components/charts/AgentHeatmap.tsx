"use client";

import { formatScore } from "@/lib/format";
import { AGENT_SERIES, type AgentScoreKey } from "@/lib/agents";
import type { AiTradingRow } from "@/lib/types";
import { InfoTip } from "@/components/ui/InfoTip";

function scoreColor(v: number) {
  const a = Math.min(Math.abs(v), 0.2) / 0.2;
  return v >= 0 ? `rgba(0,191,165,${0.15 + a * 0.35})` : `rgba(255,107,107,${0.15 + a * 0.35})`;
}

export function AgentHeatmap({ holdings }: { holdings: AiTradingRow[] }) {
  return (
    <div className="card overflow-x-auto">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[--text-secondary]">Agent Consensus</h3>
      <table className="min-w-full border-separate border-spacing-1 text-xs">
        <thead>
          <tr className="text-[--text-secondary]">
            <th className="px-2 py-1 text-left">Agent</th>
            {holdings.map((h) => (
              <th key={h.ticker} className="px-2 py-1 text-left">
                {h.ticker}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {AGENT_SERIES.map((agent) => (
            <tr key={agent.key}>
              <td className="px-2 py-1 align-middle leading-tight text-[#c7cbd4]">
                <span className="flex items-center gap-1">
                  <span className="font-medium">{agent.label}</span>
                  <InfoTip text={agent.description} label={`About ${agent.label}`} />
                </span>
              </td>
              {holdings.map((h) => {
                const raw = Number(h[agent.key as AgentScoreKey] ?? 0);
                return (
                  <td
                    key={`${agent.key}-${h.ticker}`}
                    className="rounded px-2 py-1 font-mono"
                    style={{ backgroundColor: scoreColor(raw) }}
                  >
                    {formatScore(raw)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
