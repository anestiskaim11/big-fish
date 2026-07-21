"use client";

import type { TimeWindow } from "@/lib/types";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

type WindowCtx = {
  window: TimeWindow;
  setWindow: (w: TimeWindow) => void;
  metricsWindow: TimeWindow;
  setMetricsWindow: (w: TimeWindow) => void;
};

const TimeWindowContext = createContext<WindowCtx | null>(null);

export function TimeWindowProvider({
  children,
  initial,
  initialMetricsWindow,
}: {
  children: ReactNode;
  initial?: TimeWindow;
  initialMetricsWindow?: TimeWindow;
}) {
  const [window, setWindow] = useState<TimeWindow>(initial ?? "1D");
  const [metricsWindow, setMetricsWindow] = useState<TimeWindow>(initialMetricsWindow ?? "ALL");
  const value = useMemo(
    () => ({ window, setWindow, metricsWindow, setMetricsWindow }),
    [window, metricsWindow],
  );
  return <TimeWindowContext.Provider value={value}>{children}</TimeWindowContext.Provider>;
}

export function useTimeWindow(): WindowCtx {
  const ctx = useContext(TimeWindowContext);
  if (!ctx) {
    throw new Error("useTimeWindow must be used within TimeWindowProvider");
  }
  return ctx;
}
