# SPX chart (Next.js)

Dark-mode trading-style chart for the S&P 500 using demo OHLCV data from a CSV file.

## Run locally

```bash
cd frontend
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Data

Sample bars live at `public/data/sp500.csv` (`date,open,high,low,close,volume`). To regenerate ~250 weekday rows:

```bash
node scripts/generate-sp500-csv.mjs
```

## CSV vs Supabase

Default is CSV (`NEXT_PUBLIC_DATA_SOURCE` unset or `csv`). For live data:

1. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_DATA_SOURCE=supabase`, and `NEXT_PUBLIC_CHART_TICKER` to match your ingested symbol (e.g. **SPY**) in **repo-root `.env.local` or `frontend/.env.local`**. [`next.config.ts`](next.config.ts) forwards those `NEXT_PUBLIC_*` values into the client via `env` (see [`SETUP.md`](../SETUP.md) §9).
2. The app maps each toolbar timeframe to the right Supabase relation (`candles_15min`, `candles_1hour`, …); refresh materialized views after backfills (see [`SETUP.md`](../SETUP.md) §8b).
3. Restart `npm run dev` after env changes.

See repo-root [`SETUP.md`](../SETUP.md) for database, Edge Function, and backfill steps.

[`lib/dataAdapter.ts`](lib/dataAdapter.ts) exposes `createDataSource()` (used by [`app/page.tsx`](app/page.tsx)) and `SupabaseDataSource`.

## lightweight-charts attribution

The chart sets `attributionLogo: false`. The [library license](https://github.com/tradingview/lightweight-charts/blob/master/LICENSE) still requires appropriate attribution (e.g. link to TradingView) on pages that ship this library—enable the logo or add that notice before production.

## Build

```bash
npm run build
npm start
```
