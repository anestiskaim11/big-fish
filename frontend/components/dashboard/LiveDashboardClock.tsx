"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export function LiveDashboardClock() {
  const router = useRouter();
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 30_000);
    const refresh = window.setInterval(() => router.refresh(), 60_000);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(refresh);
    };
  }, [router]);

  const dateStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(now);

  return (
    <p className="text-sm text-[--text-secondary]">
      {dateStr} ET
    </p>
  );
}
