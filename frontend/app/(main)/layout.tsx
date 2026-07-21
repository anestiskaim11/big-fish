import { AppShell } from "@/components/dashboard/AppShell";
import { getTickers } from "@/lib/supabase";
import type { ReactNode } from "react";

export default async function MainLayout({ children }: { children: ReactNode }) {
  const tickers = await getTickers();
  return <AppShell tickers={tickers}>{children}</AppShell>;
}
