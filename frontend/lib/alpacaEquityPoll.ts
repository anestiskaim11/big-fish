import { supabase } from "@/lib/supabase";

/** Client-side polling over `alpaca_account_equity_ticks` (not Alpaca REST). Default 2 minutes. */
export function createTwoMinutePortfolioPoll(onTick: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const ms = Number(process.env.NEXT_PUBLIC_PORTFOLIO_TICK_POLL_MS ?? 120_000);
  const id = window.setInterval(onTick, Number.isFinite(ms) && ms > 0 ? ms : 120_000);
  return () => window.clearInterval(id);
}

/** Optional; enable `alpaca_account_equity_ticks` in Supabase Replication for realtime. */
export function subscribeAlpacaEquityTicks(onInsert: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const channel = supabase
    .channel("alpaca_equity_ticks")
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "alpaca_account_equity_ticks" },
      () => onInsert(),
    )
    .subscribe();
  return () => void supabase.removeChannel(channel);
}
