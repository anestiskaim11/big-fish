import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

/**
 * Minimal .env parser using only Node built-ins (no @next/env, no import.meta).
 * Sets process.env only if the key is NOT already defined (respects shell overrides).
 * Only the LAST file loaded wins for a given key when allowOverride = true.
 */
function loadEnvFile(filePath: string, allowOverride = false): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!key) continue;
      let val = trimmed.slice(eq + 1);
      val = val.trim().replace(/^["']|["']$/g, "").trim();
      if (allowOverride || !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    /* ignore – file may not exist */
  }
}

// cwd is `frontend/` when running `npm run dev` from frontend/ (standard usage).
const frontendDir = process.cwd();
const repoRoot = path.resolve(frontendDir, "..");

// Load order: repo root first, then frontend/ overrides.
loadEnvFile(path.join(repoRoot, ".env"));
loadEnvFile(path.join(repoRoot, ".env.local"), true);
loadEnvFile(path.join(frontendDir, ".env"));
loadEnvFile(path.join(frontendDir, ".env.local"), true);

// Strip spaces, BOM, and quotes from a URL; validate and return origin only.
function cleanUrl(raw: string | undefined): string {
  if (!raw) return "";
  const s = String(raw).replace(/[\u200B-\u200D\uFEFF]/g, "").trim().replace(/\s+/g, "").replace(/^["']|["']$/g, "");
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
}

function cleanStr(raw: string | undefined): string {
  if (!raw) return "";
  return String(raw).replace(/[\u200B-\u200D\uFEFF]/g, "").trim().replace(/\s+/g, "").replace(/^["']|["']$/g, "");
}

const supabaseUrl =
  cleanUrl(process.env.NEXT_PUBLIC_SUPABASE_URL) ||
  cleanUrl(process.env.SUPABASE_URL);

const supabaseAnon =
  cleanStr(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) ||
  cleanStr(process.env.SUPABASE_ANON_KEY);

const dataSource =
  cleanStr(process.env.NEXT_PUBLIC_DATA_SOURCE) ||
  (supabaseUrl && supabaseAnon ? "supabase" : "csv");

const ticker = cleanStr(process.env.NEXT_PUBLIC_CHART_TICKER) || "SPX";
const instrumentName = cleanStr(process.env.NEXT_PUBLIC_INSTRUMENT_NAME) || "S&P 500";

// Startup diagnostic so you can verify values in the terminal.
console.log(
  `[next.config] DATA_SOURCE=${dataSource} | URL=${supabaseUrl ? "✓" : "✗ MISSING"} | ANON=${supabaseAnon ? "✓" : "✗ MISSING"} | TICKER=${ticker}`,
);

const nextConfig: NextConfig = {
  /**
   * Explicitly embed all resolved NEXT_PUBLIC_* into the client bundle via `env`.
   * This is more reliable than relying on Turbopack's automatic NEXT_PUBLIC_ discovery
   * for env files that live outside the `frontend/` directory.
   */
  env: {
    NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: supabaseAnon,
    NEXT_PUBLIC_DATA_SOURCE: dataSource,
    NEXT_PUBLIC_CHART_TICKER: ticker,
    NEXT_PUBLIC_INSTRUMENT_NAME: instrumentName,
  },
  /** Monorepo root must match Turbopack so Vercel does not warn and tracing stays consistent. */
  outputFileTracingRoot: repoRoot,
  turbopack: {
    root: repoRoot,
  },
};

export default nextConfig;
