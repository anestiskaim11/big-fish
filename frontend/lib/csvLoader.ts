import Papa from "papaparse";
import type { Candle } from "@/types/chart";

const REQUIRED = ["date", "open", "high", "low", "close", "volume"] as const;

export class CsvParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvParseError";
  }
}

function num(row: Record<string, string>, key: string): number {
  const v = row[key]?.trim();
  if (v === undefined || v === "") throw new CsvParseError(`Missing numeric column: ${key}`);
  const n = Number(v);
  if (!Number.isFinite(n)) throw new CsvParseError(`Invalid number for ${key}: ${v}`);
  return n;
}

function dateStr(row: Record<string, string>): string {
  const d = row.date?.trim();
  if (!d) throw new CsvParseError("Missing date");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    throw new CsvParseError(`Invalid date format (expected YYYY-MM-DD): ${d}`);
  }
  return d;
}

/** Parse OHLCV CSV text into candles (throws CsvParseError on bad data). */
export function parseOhlcvCsv(csvText: string): Candle[] {
  const result = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim().toLowerCase(),
  });

  if (result.errors.length > 0) {
    const first = result.errors[0];
    throw new CsvParseError(first.message ?? "CSV parse error");
  }

  const rows = result.data;
  if (rows.length === 0) throw new CsvParseError("CSV has no rows");

  const headers = result.meta.fields?.map((h) => h.trim().toLowerCase()) ?? [];
  for (const col of REQUIRED) {
    if (!headers.includes(col)) {
      throw new CsvParseError(`Missing required column: ${col}`);
    }
  }

  const candles: Candle[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      candles.push({
        date: dateStr(row),
        open: num(row, "open"),
        high: num(row, "high"),
        low: num(row, "low"),
        close: num(row, "close"),
        volume: num(row, "volume"),
      });
    } catch (e) {
      if (e instanceof CsvParseError) {
        throw new CsvParseError(`Row ${i + 2}: ${e.message}`);
      }
      throw e;
    }
  }

  candles.sort((a, b) => a.date.localeCompare(b.date));

  for (let i = 1; i < candles.length; i++) {
    if (candles[i].date === candles[i - 1].date) {
      throw new CsvParseError(`Duplicate date: ${candles[i].date}`);
    }
  }

  return candles;
}
