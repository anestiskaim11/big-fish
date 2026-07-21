/**
 * Deterministic ~1y of weekday SPX-style OHLCV → stdout as CSV.
 * Run: node scripts/generate-sp500-csv.mjs > public/data/sp500.csv
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, "..", "public", "data", "sp500.csv");

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(0x5f3759df);

function addWeekdays(startY, startM, startD, count) {
  const dates = [];
  const d = new Date(Date.UTC(startY, startM - 1, startD));
  while (dates.length < count) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

const TARGET = 250;
const dates = addWeekdays(2024, 1, 2, TARGET);

let close = 4745 + rand() * 40;
const rows = ["date,open,high,low,close,volume"];

for (let i = 0; i < dates.length; i++) {
  const dailyRet = (rand() - 0.48) * 0.012;
  const open = close * (1 + (rand() - 0.5) * 0.002);
  close = open * (1 + dailyRet);
  const intraday = Math.abs(rand() - 0.5) * 0.008;
  const high = Math.max(open, close) * (1 + intraday * rand());
  const low = Math.min(open, close) * (1 - intraday * rand());
  const vol = Math.round((3.2e9 + rand() * 1.8e9) / 1e6) * 1e6;

  rows.push(
    `${dates[i]},${open.toFixed(2)},${high.toFixed(2)},${low.toFixed(2)},${close.toFixed(2)},${vol}`
  );
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, rows.join("\n") + "\n", "utf8");
console.log("Wrote", OUT, rows.length - 1, "rows");
