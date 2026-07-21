"use client";

import type { TickerRow } from "@/lib/types";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo } from "react";

export function DashboardSidebar({ tickers }: { tickers: TickerRow[] }) {
  const pathname = usePathname();

  const sorted = useMemo(
    () => [...tickers].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
    [tickers],
  );

  const itemClass = (active: boolean) =>
    active
      ? "border-[--accent] bg-[#242836] text-[--text-primary] shadow-[inset_0_0_0_1px_rgba(0,191,165,0.25)]"
      : "border-transparent text-[--text-secondary] hover:bg-[#242836]/80 hover:text-[--text-primary]";

  const dashboardActive = pathname === "/" || pathname === "";

  return (
    <aside className="flex shrink-0 flex-col border-b border-[#2a2e3d] bg-[#1a1d28] md:h-[100dvh] md:w-[220px] md:border-r md:border-b-0">
      <div className="border-b border-[#2a2e3d] px-3 py-3 md:py-4">
        <Link href="/" className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[--text-primary]">
          <span className="select-none text-2xl leading-none shrink-0" aria-hidden>
            🐟
          </span>
          <span>Big Fish</span>
        </Link>
        <p className="mt-1 pl-10 text-xs text-[--text-tertiary]">Portfolio intelligence</p>
      </div>

      <nav className="flex flex-row gap-1 overflow-x-auto p-2 md:flex-col md:gap-2 md:overflow-y-auto md:overflow-x-visible md:p-3">
        <Link
          href="/"
          className={`${itemClass(dashboardActive)} shrink-0 rounded-lg border px-3 py-2 text-sm font-medium transition-colors md:w-full`}
        >
          Dashboard
        </Link>

        <div className="mx-2 hidden h-px bg-[#2a2e3d] md:mx-0 md:block" aria-hidden />

        <p className="hidden shrink-0 px-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-[--text-tertiary] md:block md:py-1">
          Tickers
        </p>

        {sorted.map((t) => {
          const sym = t.symbol.toUpperCase();
          const href = `/ticker/${sym}`;
          const tickerSlug = pathname?.match(/^\/ticker\/([^/]+)$/i)?.[1];
          const active = tickerSlug != null && tickerSlug.toUpperCase() === sym;
          return (
            <Link
              key={t.id ?? t.symbol}
              href={href}
              className={`${itemClass(active)} flex min-w-[8rem] flex-col rounded-lg border px-3 py-2 text-sm transition-colors md:min-w-0 md:w-full`}
            >
              <span className="font-semibold text-[--text-primary]">{sym}</span>
              <span className="truncate text-xs font-normal text-[--text-tertiary]">{t.name ?? "—"}</span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
