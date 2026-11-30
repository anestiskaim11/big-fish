import { supabase } from "@/lib/supabase";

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
