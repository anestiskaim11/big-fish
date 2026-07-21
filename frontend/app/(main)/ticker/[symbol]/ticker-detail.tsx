"use client";

import { AgentScoreChart } from "@/components/charts/AgentScoreChart";
import { TickerChart } from "@/components/charts/TickerChart";
import { WeightChart } from "@/components/charts/WeightChart";
import { TickerAiAnalysisPanel } from "@/components/ticker/TickerAiAnalysisPanel";
import { TickerHeader } from "@/components/ticker/TickerHeader";
import { TradeHistory } from "@/components/ticker/TradeHistory";
import { TimeSelector } from "@/components/ui/TimeSelector";
import type {
  AiTradingLlmRow,
  AiTradingOrderRow,
  AiTradingRow,
  AlpacaCurrentHoldingRow,
  Candle15Row,
  Candle1dRow,
  TickerAnalysis,
  TimeWindow,
  TickerRow,
} from "@/lib/types";
import { useMemo, useState } from "react";

type DetailTab = "charts" | "ai";

export function TickerDetail({
  symbol,
  tickerMeta,
  candles,
  candles15,
  trades,
  weights,
  latestLlm,
  analysis,
  llmWeightOverlay,
  currentHolding,
  headerPrice,
  prevClose,
  baselineWeight,
}: {
  symbol: string;
  tickerMeta: TickerRow | null;
  candles: Candle1dRow[];
  candles15: Candle15Row[];
  trades: AiTradingOrderRow[];
  weights: AiTradingRow[];
  latestLlm: AiTradingLlmRow | null;
  analysis: TickerAnalysis | null;
  llmWeightOverlay: { time: string; value: number }[];
  currentHolding: AlpacaCurrentHoldingRow | null;
  headerPrice: number;
  prevClose: number;
  baselineWeight: number;
}) {
  const [window, setWindow] = useState<TimeWindow>("1D");
  const [mode, setMode] = useState<"line" | "candles">("candles");
  const [tab, setTab] = useState<DetailTab>("charts");
  const upper = symbol.toUpperCase();

  const latestWeight = weights[weights.length - 1];

  const weightPoints = useMemo(() => weights.map((w) => ({ time: w.as_of, value: Number(w.portfolio_weight ?? 0) })), [weights]);

  const asOfLlm = latestLlm?.as_of ?? weights[weights.length - 1]?.as_of ?? "";

  return (
    <main className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
      <TickerHeader
        symbol={upper}
        tickerMeta={tickerMeta}
        headerPrice={headerPrice}
        prevClose={prevClose}
        latestWeight={latestWeight}
        currentHolding={currentHolding}
      />

      <div className="flex flex-wrap gap-2 rounded-lg border border-[#2a2e3d] bg-[#1a1d28]/50 p-1">
        {(
          [
            ["charts", "Charts"] as const,
            ["ai", "Risk analysis"] as const,
          ] satisfies readonly (readonly [DetailTab, string])[]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${
              tab === key ? "bg-[#242836] text-[#e8eaed]" : "text-[#9ba1b0] hover:bg-[#242836]/60 hover:text-[#e8eaed]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "charts" ? (
        <>
          <section className="card space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold uppercase tracking-[0.05em] text-[#9ba1b0]">Price chart</h3>
              <button
                type="button"
                className="rounded-md bg-[#242836] px-3 py-1.5 text-xs font-medium text-[#e8eaed] transition-colors hover:bg-[#2a2e3d]"
                onClick={() => setMode((m) => (m === "candles" ? "line" : "candles"))}
              >
                {mode === "candles" ? "Line chart" : "Candlestick"}
              </button>
            </div>
            <p className="text-xs font-medium text-[#9ba1b0]">Price ($)</p>
            <div className="min-h-0 overflow-hidden">
              <TickerChart candles={candles} candles15={candles15} trades={trades} window={window} mode={mode} />
            </div>
            <div className="mt-3 shrink-0">
              <TimeSelector value={window} onChange={setWindow} />
            </div>
          </section>

          <section className="card">
            <h3 className="mb-3 text-base font-semibold uppercase tracking-[0.05em] text-[--text-secondary]">Model Weight History</h3>
            <WeightChart points={weightPoints} secondary={llmWeightOverlay} window={window} baseline={baselineWeight} />
          </section>

          <section className="card">
            <h3 className="mb-3 text-base font-semibold uppercase tracking-[0.05em] text-[--text-secondary]">Agent Scores</h3>
            <AgentScoreChart weights={weights} window={window} />
          </section>
        </>
      ) : (
        <TickerAiAnalysisPanel
          symbol={upper}
          analysis={analysis}
          asOf={asOfLlm}
          portfolioRiskMultiplier={latestLlm?.overall_risk_multiplier ?? null}
        />
      )}

      <TradeHistory trades={trades} />
    </main>
  );
}
