import { parseOhlcvCsv } from "@/lib/csvLoader";
import { aggregateCandlesToResolution, filterCandlesByRange } from "@/lib/csvAggregate";
import type { Resolution } from "@/lib/resolution";
import type { Candle } from "@/types/chart";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type { Resolution } from "@/lib/resolution";

const TABLE_BY_RESOLUTION: Record<Resolution, string> = {
  "15min": "candles_15min",
  "1hour": "candles_1hour",
  "4hour": "candles_4hour",
  "1day": "candles_1day",
  "1week": "candles_1week",
};

/** Alpaca news row for the future news panel (camelCase). */
export interface NewsArticle {
  id: number;
  headline: string;
  summary: string | null;
  author: string | null;
  source: string | null;
  url: string | null;
  createdAt: Date;
  imageUrl: string | null;
}

export interface Ticker {
  symbol: string;
  name: string;
  cluster: string;
  tradeable: boolean;
  hasEarnings: boolean;
}

export interface EarningsBlackout {
  ticker: string;
  date: string;
  confirmed: boolean;
  timeOfDay: "bmo" | "amc";
}

/** Latest Haiku technical row with `timestamp <= asOf` (Supabase only; CSV returns nulls). */
export interface TechnicalReportAsOf {
  technical_score: number;
  narrative: string;
  timestamp: string;
}

/** Latest Haiku sentiment row with `timestamp <= asOf` (Supabase only; CSV returns nulls). */
export interface SentimentReportAsOf {
  sentiment_score: number;
  narrative: string;
  timestamp: string;
}

export interface AnalysisReportsAsOf {
  technical: TechnicalReportAsOf | null;
  sentiment: SentimentReportAsOf | null;
}

/** Pluggable market data backend (CSV or Supabase). */
export interface DataSource {
  getCandles(
    ticker: string,
    resolution: Resolution,
    from?: Date,
    to?: Date,
  ): Promise<Candle[]>;
  /** Headlines for a symbol in optional `created_at` range (Supabase only; CSV returns []). */
  getNews(ticker: string, from?: Date, to?: Date, limit?: number): Promise<NewsArticle[]>;
  getTickers(opts?: { tradeableOnly?: boolean }): Promise<Ticker[]>;
  getEarningsBlackouts(): Promise<EarningsBlackout[]>;
  /** Reports at or before `asOf`; CSV mode returns both null. */
  getAnalysisReportsAsOf(ticker: string, asOf: Date): Promise<AnalysisReportsAsOf>;
  /** Whether Haiku report tables are available (false for CSV demo mode). */
  supportsAnalysisReports(): boolean;
}

const DEFAULT_CSV_PATH = "/data/sp500.csv";

export class CSVDataSource implements DataSource {
  constructor(private readonly csvUrl: string = DEFAULT_CSV_PATH) {}

  async getNews(ticker: string, from?: Date, to?: Date, limit?: number): Promise<NewsArticle[]> {
    void ticker;
    void from;
    void to;
    void limit;
    return [];
  }

  async getTickers(opts?: { tradeableOnly?: boolean }): Promise<Ticker[]> {
    const rows = [
      {
        symbol: "SPY",
        name: "SPDR S&P 500 ETF",
        cluster: "US_LARGE_EQUITY",
        tradeable: true,
        hasEarnings: false,
      },
    ];
    return opts?.tradeableOnly ? rows.filter((r) => r.tradeable) : rows;
  }

  async getEarningsBlackouts(): Promise<EarningsBlackout[]> {
    return [];
  }

  async getAnalysisReportsAsOf(ticker: string, asOf: Date): Promise<AnalysisReportsAsOf> {
    void ticker;
    void asOf;
    return { technical: null, sentiment: null };
  }

  supportsAnalysisReports(): boolean {
    return false;
  }

  async getCandles(
    ticker: string,
    resolution: Resolution,
    from?: Date,
    to?: Date,
  ): Promise<Candle[]> {
    void ticker;
    const res = await fetch(this.csvUrl);
    if (!res.ok) {
      throw new Error(`Failed to load ${this.csvUrl}: ${res.status} ${res.statusText}`);
    }
    const text = await res.text();
    const all = parseOhlcvCsv(text);
    const toDate = to ?? new Date();
    const filtered = filterCandlesByRange(all, from, toDate);
    return aggregateCandlesToResolution(filtered, resolution);
  }
}

function toNumber(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") return parseFloat(v);
  return Number.NaN;
}

function rowToCandle(row: {
  timestamp: string;
  open: unknown;
  high: unknown;
  low: unknown;
  close: unknown;
  volume: unknown;
}): Candle {
  const ts = row.timestamp;
  const date = ts.includes("T") ? new Date(ts).toISOString() : ts.slice(0, 10);
  return {
    date,
    open: toNumber(row.open),
    high: toNumber(row.high),
    low: toNumber(row.low),
    close: toNumber(row.close),
    volume: toNumber(row.volume),
  };
}

/**
 * Reads OHLCV from Supabase tables / materialized views (PostgREST).
 * Resolution selects `candles_15min`, `candles_1hour`, etc.
 */
function mapNewsRow(row: {
  id: number;
  headline: string;
  summary: string | null;
  author: string | null;
  source: string | null;
  url: string | null;
  created_at: string;
  image_url: string | null;
}): NewsArticle {
  return {
    id: row.id,
    headline: row.headline,
    summary: row.summary,
    author: row.author,
    source: row.source,
    url: row.url,
    createdAt: new Date(row.created_at),
    imageUrl: row.image_url,
  };
}

function mapTickerRow(row: {
  symbol: string;
  name: string;
  cluster: string;
  tradeable: boolean;
  has_earnings: boolean;
}): Ticker {
  return {
    symbol: row.symbol,
    name: row.name,
    cluster: row.cluster,
    tradeable: row.tradeable,
    hasEarnings: row.has_earnings,
  };
}

export class SupabaseDataSource implements DataSource {
  constructor(private readonly client: SupabaseClient) {}

  async getNews(ticker: string, from?: Date, to?: Date, limit = 50): Promise<NewsArticle[]> {
    const sym = ticker.toUpperCase();
    const toDate = to ?? new Date();

    let q = this.client
      .from("news_articles")
      .select(
        "id, headline, summary, author, source, url, created_at, image_url, news_article_tickers!inner(ticker)",
      )
      .eq("news_article_tickers.ticker", sym)
      .lte("created_at", toDate.toISOString());

    if (from) q = q.gte("created_at", from.toISOString());

    q = q.order("created_at", { ascending: false }).limit(limit);

    const { data, error } = await q;

    if (error) throw new Error(`Supabase news: ${error.message}`);
    const rows = data ?? [];
    return rows.map((r) => {
      const row = r as {
        id: number;
        headline: string;
        summary: string | null;
        author: string | null;
        source: string | null;
        url: string | null;
        created_at: string;
        image_url: string | null;
        news_article_tickers: unknown;
      };
      return mapNewsRow(row);
    });
  }

  async getCandles(
    ticker: string,
    resolution: Resolution,
    from?: Date,
    to?: Date,
  ): Promise<Candle[]> {
    const table = TABLE_BY_RESOLUTION[resolution];
    const toDate = to ?? new Date();

    let q = this.client
      .from(table)
      .select("timestamp,open,high,low,close,volume")
      .eq("ticker", ticker)
      .lte("timestamp", toDate.toISOString());

    if (from) q = q.gte("timestamp", from.toISOString());

    q = q.order("timestamp", { ascending: true });

    const { data, error } = await q;
    if (error) throw new Error(`Supabase: ${error.message}`);
    const rows = data ?? [];
    return rows.map((r) => {
      const row = r as {
        timestamp: string;
        open: unknown;
        high: unknown;
        low: unknown;
        close: unknown;
        volume: unknown;
      };
      return rowToCandle(row);
    });
  }

  async getTickers(opts?: { tradeableOnly?: boolean }): Promise<Ticker[]> {
    let q = this.client
      .from("tickers")
      .select("symbol,name,cluster,tradeable,has_earnings,sort_order")
      .eq("active", true)
      .order("sort_order", { ascending: true });
    if (opts?.tradeableOnly) q = q.eq("tradeable", true);
    const { data, error } = await q;
    if (error) throw new Error(`Supabase tickers: ${error.message}`);
    return (data ?? []).map((r) =>
      mapTickerRow(r as {
        symbol: string;
        name: string;
        cluster: string;
        tradeable: boolean;
        has_earnings: boolean;
      })
    );
  }

  async getEarningsBlackouts(): Promise<EarningsBlackout[]> {
    const { data, error } = await this.client
      .from("tickers_in_earnings_blackout")
      .select("ticker,earnings_date,time_of_day,confirmed");
    if (error) throw new Error(`Supabase earnings blackout: ${error.message}`);
    return (data ?? []).map((r) => {
      const row = r as {
        ticker: string;
        earnings_date: string;
        time_of_day: "bmo" | "amc";
        confirmed: boolean;
      };
      return {
        ticker: row.ticker,
        date: row.earnings_date,
        confirmed: row.confirmed,
        timeOfDay: row.time_of_day,
      };
    });
  }

  async getAnalysisReportsAsOf(ticker: string, asOf: Date): Promise<AnalysisReportsAsOf> {
    const sym = ticker.toUpperCase();
    const upper = asOf.toISOString();

    const [techRes, sentRes] = await Promise.all([
      this.client
        .from("technical_reports")
        .select("technical_score,narrative,timestamp")
        .eq("ticker", sym)
        .lte("timestamp", upper)
        .order("timestamp", { ascending: false })
        .limit(1)
        .maybeSingle(),
      this.client
        .from("sentiment_reports")
        .select("sentiment_score,narrative,timestamp")
        .eq("ticker", sym)
        .lte("timestamp", upper)
        .order("timestamp", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (techRes.error) throw new Error(`Supabase technical_reports: ${techRes.error.message}`);
    if (sentRes.error) throw new Error(`Supabase sentiment_reports: ${sentRes.error.message}`);

    const tr = techRes.data as {
      technical_score: number;
      narrative: string;
      timestamp: string;
    } | null;
    const sr = sentRes.data as {
      sentiment_score: number;
      narrative: string;
      timestamp: string;
    } | null;

    return {
      technical: tr
        ? {
            technical_score: tr.technical_score,
            narrative: tr.narrative,
            timestamp: tr.timestamp,
          }
        : null,
      sentiment: sr
        ? {
            sentiment_score: sr.sentiment_score,
            narrative: sr.narrative,
            timestamp: sr.timestamp,
          }
        : null,
    };
  }

  supportsAnalysisReports(): boolean {
    return true;
  }
}

function cleanSupabaseUrl(raw?: string): string | undefined {
  if (raw == null) return undefined;
  let s = String(raw)
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
  s = s.replace(/^["']|["']$/g, "").trim();
  s = s.replace(/\s+/g, "");
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

function cleanSupabaseAnonKey(raw?: string): string | undefined {
  if (raw == null) return undefined;
  let s = String(raw)
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
  s = s.replace(/^["']|["']$/g, "").trim();
  s = s.replace(/\s+/g, "");
  return s || undefined;
}

export function createDataSource(): DataSource {
  const isServer = typeof window === "undefined";
  const normalize = (value?: string) => (value ? value.trim() : undefined);
  const normalizedMode = normalize(process.env.NEXT_PUBLIC_DATA_SOURCE);
  const normalizedUrl =
    cleanSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL) ??
    (isServer ? cleanSupabaseUrl(process.env.SUPABASE_URL) : undefined);
  const normalizedAnon =
    cleanSupabaseAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) ??
    (isServer ? cleanSupabaseAnonKey(process.env.SUPABASE_ANON_KEY) : undefined);

  const mode =
    normalizedMode ??
    (normalizedUrl && normalizedAnon ? "supabase" : "csv");

  if (mode.toLowerCase() === "supabase") {
    if (!normalizedUrl || !normalizedAnon) {
      throw new Error(
        "NEXT_PUBLIC_DATA_SOURCE=supabase requires a valid https URL and anon key. Remove spaces after '=' in .env.local (use NEXT_PUBLIC_SUPABASE_URL=https://...project.supabase.co).",
      );
    }
    return new SupabaseDataSource(createClient(normalizedUrl, normalizedAnon));
  }
  return new CSVDataSource();
}
