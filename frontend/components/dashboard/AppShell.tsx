"use client";

import type { TickerRow } from "@/lib/types";
import type { ReactNode } from "react";
import { DashboardSidebar } from "./DashboardSidebar";

export function AppShell({ tickers, children }: { tickers: TickerRow[]; children: ReactNode }) {
  return (
    <div className="flex min-h-[100dvh] w-full min-w-0 flex-col bg-[#0f1118] md:flex-row">
      <DashboardSidebar tickers={tickers} />
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}
