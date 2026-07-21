"use client";

import type { AnalysisReportsAsOf } from "@/lib/dataAdapter";
import { candleAsOfInstant, type Candle } from "@/types/chart";
import { useEffect, useId, useState } from "react";

const SCORE_UP = "#26a69a";
const SCORE_DOWN = "#ef5350";
const NEUTRAL = "#868993";

export interface CandleAnalysisPanelProps {
  symbol: string;
  candle: Candle;
  reports: AnalysisReportsAsOf | null;
  loading: boolean;
  error: string | null;
  supportsAnalysis: boolean;
  onClose: () => void;
}

type TabId = "technical" | "sentiment";

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
}

function barLabel(iso: string, hasTime: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  if (hasTime) {
    return d.toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    });
  }
  return d.toLocaleDateString(undefined, { timeZone: "UTC" });
}

function ScoreMeter({ score, label }: { score: number; label: string }) {
  const pct = ((score + 1) / 2) * 100;
  const positive = score > 0;
  const color = score === 0 ? NEUTRAL : positive ? SCORE_UP : SCORE_DOWN;
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-medium uppercase tracking-wide text-[#868993]">{label}</span>
        <span className="tabular-nums text-2xl font-semibold" style={{ color }}>
          {score > 0 ? "+" : ""}
          {score.toFixed(3)}
        </span>
      </div>
      <div
        className="relative h-2.5 rounded-full bg-gradient-to-r from-[#ef5350]/35 via-[#434651] to-[#26a69a]/35"
        role="img"
        aria-label={`${label} ${score.toFixed(2)} on scale from -1 to 1`}
      >
        <div className="absolute inset-y-0 left-1/2 w-px -translate-x-px bg-[#5c6370]" aria-hidden />
        <div
          className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#1e222d] shadow-sm"
          style={{ left: `${pct}%`, backgroundColor: color }}
        />
      </div>
      <div className="flex justify-between text-[10px] text-[#6b7280]">
        <span>−1 bearish</span>
        <span>+1 bullish</span>
      </div>
    </div>
  );
}

export function CandleAnalysisPanel({
  symbol,
  candle,
  reports,
  loading,
  error,
  supportsAnalysis,
  onClose,
}: CandleAnalysisPanelProps) {
  const baseId = useId();
  const [tab, setTab] = useState<TabId>("technical");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const barHasTime = candle.date.includes("T");
  const barLabelText = barLabel(candle.date, barHasTime);
  const asOfEnd = candleAsOfInstant(candle);

  const tech = reports?.technical ?? null;
  const sent = reports?.sentiment ?? null;

  const techTabId = `${baseId}-tab-tech`;
  const sentTabId = `${baseId}-tab-sent`;
  const techPanelId = `${baseId}-panel-tech`;
  const sentPanelId = `${baseId}-panel-sent`;

  return (
    <>
      <button
        type="button"
        className="fixed inset-0 z-[48] cursor-default bg-black/55"
        aria-label="Dismiss analysis"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${baseId}-title`}
        className="fixed left-1/2 top-1/2 z-[50] w-[min(36rem,calc(100vw-24px))] max-h-[min(85vh,calc(100vh-48px))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-[#2a2e39] bg-[#1e222d] shadow-2xl"
      >
        <div className="border-b border-[#2a2e39] px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id={`${baseId}-title`} className="text-base font-semibold text-[#d1d4dc]">
                Analysis — {symbol}
              </h2>
              <p className="mt-0.5 text-xs text-[#868993]">
                Bar: {barLabelText}
                <span className="text-[#5c6370]"> · As-of ≤ </span>
                {asOfEnd.toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: barHasTime ? "short" : undefined,
                  timeZone: "UTC",
                })}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="shrink-0 rounded-md px-2 py-1 text-sm text-[#868993] hover:bg-[#2a2e39] hover:text-[#d1d4dc]"
              aria-label="Close"
            >
              ✕
            </button>
          </div>

          {supportsAnalysis ? (
            <div role="tablist" className="mt-3 flex gap-1 rounded-lg bg-[#131722] p-1">
              <button
                type="button"
                role="tab"
                id={techTabId}
                aria-selected={tab === "technical"}
                aria-controls={techPanelId}
                tabIndex={tab === "technical" ? 0 : -1}
                onClick={() => setTab("technical")}
                className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  tab === "technical"
                    ? "bg-[#2962ff]/20 text-[#d1d4dc] ring-1 ring-[#2962ff]/40"
                    : "text-[#868993] hover:text-[#d1d4dc]"
                }`}
              >
                Technical analysis
              </button>
              <button
                type="button"
                role="tab"
                id={sentTabId}
                aria-selected={tab === "sentiment"}
                aria-controls={sentPanelId}
                tabIndex={tab === "sentiment" ? 0 : -1}
                onClick={() => setTab("sentiment")}
                className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  tab === "sentiment"
                    ? "bg-[#2962ff]/20 text-[#d1d4dc] ring-1 ring-[#2962ff]/40"
                    : "text-[#868993] hover:text-[#d1d4dc]"
                }`}
              >
                Sentiment analysis
              </button>
            </div>
          ) : null}
        </div>

        <div className="max-h-[min(60vh,520px)] overflow-y-auto px-4 py-4">
          {!supportsAnalysis && !loading ? (
            <p className="text-sm leading-relaxed text-[#9aa0ab]">
              Analysis reports are stored in Supabase. Switch to{" "}
              <code className="rounded bg-[#131722] px-1.5 py-0.5 text-xs text-[#d1d4dc]">
                NEXT_PUBLIC_DATA_SOURCE=supabase
              </code>{" "}
              with project credentials to load technical and sentiment narratives here.
            </p>
          ) : null}

          {supportsAnalysis && loading ? (
            <div className="space-y-3 animate-pulse">
              <div className="h-10 rounded-lg bg-[#2a2e39]" />
              <div className="h-24 rounded-lg bg-[#2a2e39]" />
              <div className="h-20 rounded-lg bg-[#2a2e39]" />
            </div>
          ) : null}

          {supportsAnalysis && error ? (
            <p className="text-sm text-[#ef5350]" role="alert">
              {error}
            </p>
          ) : null}

          {supportsAnalysis && !loading && !error ? (
            <>
              <div
                role="tabpanel"
                id={techPanelId}
                aria-labelledby={techTabId}
                hidden={tab !== "technical"}
              >
                {tab === "technical" ? (
                  tech ? (
                    <div className="space-y-4">
                      <ScoreMeter score={tech.technical_score} label="Technical score" />
                      <p className="text-xs text-[#868993]">Report time: {formatWhen(tech.timestamp)}</p>
                      <p className="text-sm leading-relaxed text-[#d1d4dc]">{tech.narrative}</p>
                    </div>
                  ) : (
                    <p className="text-sm text-[#9aa0ab]">
                      No technical analysis available for this symbol at or before this bar.
                    </p>
                  )
                ) : null}
              </div>

              <div
                role="tabpanel"
                id={sentPanelId}
                aria-labelledby={sentTabId}
                hidden={tab !== "sentiment"}
              >
                {tab === "sentiment" ? (
                  sent ? (
                    <div className="space-y-4">
                      <ScoreMeter score={sent.sentiment_score} label="Sentiment score" />
                      <p className="text-xs text-[#868993]">Report time: {formatWhen(sent.timestamp)}</p>
                      <p className="text-sm leading-relaxed text-[#d1d4dc]">{sent.narrative}</p>
                    </div>
                  ) : (
                    <p className="text-sm text-[#9aa0ab]">
                      No sentiment analysis available for this symbol at or before this bar.
                    </p>
                  )
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}
