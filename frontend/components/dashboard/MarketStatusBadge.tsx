"use client";

import { useEffect, useState } from "react";

/** US equities session heuristic (NYSE regular hours Mon–Fri, no holiday calendar). */
function isMarketOpen(now: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const t = hour * 60 + minute;
  const isWeekend = weekday === "Sat" || weekday === "Sun";
  const openMinutes = 9 * 60 + 30;
  const closeMinutes = 16 * 60;
  return !isWeekend && t >= openMinutes && t < closeMinutes;
}

export function MarketStatusBadge() {
  const [open, setOpen] = useState<boolean>(() => isMarketOpen(new Date()));

  useEffect(() => {
    const id = window.setInterval(() => setOpen(isMarketOpen(new Date())), 30_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <span
      className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
        open ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400" : "border-[#2a2e3d] bg-[#131722] text-[#9ba1b0]"
      }`}
    >
      {open ? "Market open (US)" : "Market closed"}
    </span>
  );
}
