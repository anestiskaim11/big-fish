# Supabase + Alpaca setup 

Commands to run **after** this repo’s files are in place. Run from the **project root** (`bigFish/`) unless noted.

## Prerequisites

- [Supabase CLI](https://supabase.com/docs/guides/cli) installed (`supabase --version`).
- [Node.js](https://nodejs.org/) 18+ (for historical backfill: `npm run backfill`).
- [Deno](https://deno.land/) is **optional** — only if you prefer `scripts/backfill.ts` instead of Node.
- Alpaca account with **Data API** keys (free tier uses **IEX** feed only).

## 1. Authenticate Supabase CLI

```bash
supabase login
```

Browser opens → authorize → done.

## 2. Link to your cloud project

```bash
supabase link --project-ref YOUR_PROJECT_REF
```

`YOUR_PROJECT_REF` is the subdomain in `https://YOUR_PROJECT_REF.supabase.co`.

## 3. Push migrations (cron last)

**First push** (table + materialized views only): temporarily skip the cron migration so you are not blocked on placeholders.

```bash
# Windows PowerShell example — rename file
Rename-Item supabase/migrations/20260101000002_setup_cron.sql 20260101000002_setup_cron.sql.skip
supabase db push
Rename-Item supabase/migrations/20260101000002_setup_cron.sql.skip 20260101000002_setup_cron.sql
```

On macOS/Linux you can `mv` instead of `Rename-Item`.

## 4. Set Edge Function secrets (Alpaca)

```bash
supabase secrets set ALPACA_API_KEY=your_key_here
supabase secrets set ALPACA_API_SECRET=your_secret_here
```

(`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically for Edge Functions.)

## 5. Deploy the Edge Function

```bash
supabase functions deploy fetch-candles
```

## 6. Enable cron (after editing placeholders)

1. Open `supabase/migrations/20260101000002_setup_cron.sql`.
2. Replace `YOUR_PROJECT_REF` and `YOUR_ANON_KEY` with your real project ref and **anon** key (used only so `pg_net` can call the function with a JWT Supabase accepts).
3. Push again:

```bash
supabase db push
```

If cron jobs already exist from a failed attempt, unschedule them in the SQL editor or adjust migration before push.

## 7. Smoke-test the function

```bash
curl -X POST "https://YOUR_PROJECT_REF.supabase.co/functions/v1/fetch-candles" ^
  -H "Authorization: Bearer YOUR_ANON_KEY" ^
  -H "Content-Type: application/json"
```

(Use `\` instead of `^` on bash.)

## 8. Historical backfill

Create **`.env.local`** in the project root (see [`.env.example`](.env.example)) with at least:

- `ALPACA_API_KEY`, `ALPACA_API_SECRET`
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`

Then from the **repo root**:

```bash
npm install
npm run backfill -- SPY
```

(`--` forwards the ticker to the script.)

Optional (Deno): `deno run --allow-net --allow-env --allow-read scripts/backfill.ts SPY`

## 8b. Refresh materialized views after a large backfill

The frontend loads higher timeframes from **`candles_1hour`**, **`candles_4hour`**, **`candles_1day`**, and **`candles_1week`**. Those materialized views are populated from `candles_15min` but do not update until refreshed (your hourly cron refreshes them in steady state). After a **large historical backfill**, refresh them once in the Supabase **SQL Editor** so longer chart ranges are not empty:

```sql
refresh materialized view concurrently candles_1hour;
refresh materialized view concurrently candles_4hour;
refresh materialized view concurrently candles_1day;
refresh materialized view concurrently candles_1week;
```

If `CONCURRENTLY` fails (e.g. first refresh), use `refresh materialized view candles_1hour;` (without `concurrently`) for each view, then switch to `concurrently` for later runs.

## 9. Frontend environment

Put the following in **either** the repo-root **`.env.local`** (same file as backfill) **or** **`frontend/.env.local`**. [`frontend/next.config.ts`](frontend/next.config.ts) reads those files and **re-injects** `NEXT_PUBLIC_*` into the client bundle through `env: { … }` so Turbopack always sees them. Only **`NEXT_PUBLIC_*`** keys are available in the browser; `SUPABASE_URL` / service role alone will not drive the chart.

**`frontend/.env.local` wins** over the root file if the same variable is set in both.

Required for Supabase (not CSV):

```env
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_anon_key
NEXT_PUBLIC_DATA_SOURCE=supabase
NEXT_PUBLIC_CHART_TICKER=SPY
```

- `NEXT_PUBLIC_DATA_SOURCE` must be **`supabase`**; otherwise the app stays on the bundled CSV.
- `NEXT_PUBLIC_CHART_TICKER` must match rows you ingested (e.g. **SPY**).
- The chart picks **`candles_15min` / `candles_1hour` / …** automatically from the selected UI timeframe; you do not need `NEXT_PUBLIC_SUPABASE_CANDLES_RELATION` unless you rely on it elsewhere.

Run the dev server from **`frontend/`** (default for this repo):

```bash
cd frontend
npm install
npm run dev
```

`next.config.ts` resolves the repo root from its own path, so root `.env.local` still loads if your shell cwd differs slightly; keeping `cd frontend` avoids other tooling surprises.

Restart `npm run dev` after any `.env.local` change.

## News ingestion setup

Alpaca **News API** (`v1beta1/news`) is ingested into `news_articles` / `news_article_tickers`, with `news_ingest_state` tracking the per-ticker watermark for the recurring job.

1. **Apply migrations** (adds tables + cron placeholder in `20260101000004_setup_news_cron.sql`):

   ```bash
   supabase db push
   ```

2. **Edge Function secrets** — same Alpaca keys as `fetch-candles` (if not already set):

   ```bash
   supabase secrets set ALPACA_API_KEY=your_key_here
   supabase secrets set ALPACA_API_SECRET=your_secret_here
   ```

3. **Deploy the function**:

   ```bash
   supabase functions deploy fetch-news
   ```

4. **Historical backfill (Node)** — from repo root (same `.env.local` as candle backfill: `ALPACA_*`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`):

   ```bash
   npm install
   npm run backfill-news -- SPY 730
   ```

   `730` is about **two years** of calendar lookback from now. The script pages Alpaca news, upserts in chunks of 1000 rows, then updates `news_ingest_state` so the recurring Edge job continues from the newest `updated_at`. If the first page returns no rows, it logs a warning (free-tier history limits).

5. **(Optional) Deno** — same behavior as [`scripts/backfill-news.ts`](scripts/backfill-news.ts):

   ```bash
   deno run --allow-net --allow-env --allow-read scripts/backfill-news.ts SPY 730
   ```

6. **Smoke-test the function** (replace project ref and anon JWT):

   ```bash
   curl -X POST "https://YOUR_PROJECT_REF.supabase.co/functions/v1/fetch-news" ^
     -H "Authorization: Bearer YOUR_ANON_KEY" ^
     -H "Content-Type: application/json"
   ```

7. **Cron** — this migration now only seeds historical behavior. The active recurring schedule is the orchestrator migration [`supabase/migrations/20260429090000_schedule_analysis_orchestrator.sql`](supabase/migrations/20260429090000_schedule_analysis_orchestrator.sql), which runs one cycle at **:05, :20, :35, :50**.

8. **Verify data** in the SQL editor: `select count(*) from news_articles;` and `select * from news_article_tickers limit 20;`.

The frontend `DataSource.getNews()` (see [`frontend/lib/dataAdapter.ts`](frontend/lib/dataAdapter.ts)) reads these tables for a future news panel; no UI yet.

## PostgREST row limit

Each chart request is a **bounded time range** on one table or materialized view, so the default API max rows is usually enough. If **ALL** on weekly bars still truncates, raise **Project Settings → API → Max rows** in the Supabase dashboard.

## TradingView / lightweight-charts

See [`frontend/README.md`](frontend/README.md) for attribution notes on the chart library.

## Multi-ticker setup

1. Apply migrations:

   ```bash
   supabase db push
   ```

2. Backfill all active tickers:

   ```bash
   npm run backfill
   ```

3. Backfill news (tradeable active tickers):

   ```bash
   npm run backfill-news
   ```

4. Verify in Supabase SQL editor:

   ```sql
   select ticker, count(*), min(timestamp), max(timestamp)
   from candles_15min
   group by ticker;
   ```

## Quarterly earnings update procedure

1. For each tradeable single-name ticker (`AAPL`, `MSFT`, `GOOGL`, `AMZN`, `NVDA`, `META`, `TSLA`, `JPM`, `V`), check the company's IR page.
2. Capture confirmed date and time-of-day (`bmo` or `amc`).
3. Insert/update `earnings_dates`:

   ```sql
   insert into earnings_dates (ticker, earnings_date, time_of_day, confirmed, source)
   values ('NVDA', '2026-08-XX', 'amc', true, 'investor.nvidia.com');
   ```

4. If date is estimated, use `confirmed = false` to widen blackout window.
5. Optional cleanup:

   ```sql
   delete from earnings_dates
   where earnings_date < current_date - interval '1 year';
   ```

## Adding a new ticker

1. Insert into `tickers` with `active = true` and chosen `cluster`.
2. Backfill candles for that symbol:

   ```bash
   npm run backfill -- NEWTICKER --days 730
   ```

3. If tradeable, backfill news:

   ```bash
   npm run backfill-news -- NEWTICKER --days 90
   ```

4. If ticker has earnings risk, add an `earnings_dates` row.

## LLM analysis functions (on-demand only)

The scheduled 15-minute job [`run-analysis-cycle`](supabase/functions/run-analysis-cycle/index.ts) **only** chains `fetch-news` then `fetch-candles`. It does **not** call `analyze-technical` or `analyze-sentiment`; technical and sentiment Haiku runs are **manual or external** (curl / separate automation).

1. Set Anthropic key as a Supabase secret (only needed if you invoke the Haiku functions):

   ```bash
   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
   ```

2. Deploy ingestion orchestrator and optional Haiku endpoints:

   ```bash
   supabase functions deploy run-analysis-cycle
   supabase functions deploy analyze-technical
   supabase functions deploy analyze-sentiment
   ```

3. Optional — trigger Haiku analysis manually:

   ```bash
   curl -X POST https://YOUR_PROJECT_REF.supabase.co/functions/v1/analyze-technical \
     -H "Authorization: Bearer YOUR_ANON_KEY" \
     -H "Content-Type: application/json" \
     -d '{}'

   curl -X POST https://YOUR_PROJECT_REF.supabase.co/functions/v1/analyze-sentiment \
     -H "Authorization: Bearer YOUR_ANON_KEY" \
     -H "Content-Type: application/json" \
     -d '{}'
   ```

4. After a manual run, verify rows landed:

   ```sql
   select cycle_id, count(*) from technical_reports group by cycle_id order by cycle_id desc limit 5;
   select cycle_id, count(*) from sentiment_reports group by cycle_id order by cycle_id desc limit 5;
   ```

5. Confirm the ingest cron driver exists (SQL editor):

   ```sql
   select jobname, schedule
   from cron.job
   where jobname in ('run-analysis-cycle-15min', 'fetch-news-15min', 'fetch-candles-15min');
   ```

   Expected steady-state: `run-analysis-cycle-15min` present, old direct fetch jobs absent.

## Daily AI trading inference (Modal ensemble)

The [`api.py`](api.py) Modal app serves the Phase 3 v7 ensemble (`ensemble_v7_hitrate_*`). The edge function [`supabase/functions/run-ai-trading/index.ts`](supabase/functions/run-ai-trading/index.ts) collects the last 90 calendar days of `candles_1day` for every active ticker, posts them to that endpoint, and upserts one row per ticker into `ai_trading` keyed on `(as_of, ticker)`. The stored **`as_of`** is the **America/New_York calendar date** at invocation time (not Modal’s last OHLCV bar date), matching [`run-ai-llm-analysis`](supabase/functions/run-ai-llm-analysis/index.ts). The migration [`supabase/migrations/20260502000000_create_ai_trading_table.sql`](supabase/migrations/20260502000000_create_ai_trading_table.sql) creates the table and schedules the job at **13:00 UTC, Mon-Fri** (= 9 AM ET in EDT, 8 AM ET in EST).

1. **Deploy the Modal app** (one-time, from repo root with `models/` populated):

   ```bash
   modal deploy api.py
   ```

   Copy the printed `web_predict` URL — it looks like `https://<user>--bigfish-ensemble-inference-ensemble-web-predict.modal.run`.

2. **Set the Modal URL as a Supabase secret** so the edge function can rotate it without redeploys:

   ```bash
   supabase secrets set MODAL_API_URL=https://<user>--bigfish-ensemble-inference-ensemble-web-predict.modal.run
   ```

3. **Deploy the edge function**:

   ```bash
   supabase functions deploy run-ai-trading
   ```

4. **Push the migration** (creates `ai_trading` and schedules the cron):

   ```bash
   supabase db push
   ```

5. **Smoke-test the function** (manual one-shot invocation):

   ```bash
   curl -X POST "https://YOUR_PROJECT_REF.supabase.co/functions/v1/run-ai-trading" ^
     -H "Authorization: Bearer YOUR_ANON_KEY" ^
     -H "Content-Type: application/json"
   ```

   Use `\` instead of `^` on bash. Expect `{"ok": true, "run_id": ..., "as_of": "YYYY-MM-DD", "rows_written": 16, ...}`.

6. **Verify rows landed**:

   ```sql
   select as_of, count(*) from ai_trading group by as_of order by as_of desc limit 5;
   select * from ai_trading where as_of = (select max(as_of) from ai_trading) order by portfolio_weight desc;
   ```

7. **Confirm the cron is registered**:

   ```sql
   select jobname, schedule from cron.job where jobname = 'run-ai-trading-daily';
   ```

   Expected: one row with schedule `0 13 * * 1-5`.

Notes:

- `ai_trading.ticker` is FK to `tickers.symbol`, so the universe is whatever's currently active in the `tickers` table (the 16-symbol set from [`supabase/migrations/20260501000000_replace_ticker_universe.sql`](supabase/migrations/20260501000000_replace_ticker_universe.sql)).
- The Modal endpoint requires at least 60 trading days of OHLCV per ticker; the 90 calendar-day window the edge function pulls covers ~62 trading days, so a fresh ticker with less history will trigger an `insufficient_history` 502. Backfill candles first (`npm run backfill -- NEW_TICKER --days 730`) before relying on this job.
- DST shifts the local time of the cron by 1 hour but the job stays well within US pre-market in either regime.

## LLM overlay + Alpaca paper execution

After the daily RL job writes `ai_trading`, a second function ([`supabase/functions/run-ai-llm-analysis/index.ts`](supabase/functions/run-ai-llm-analysis/index.ts)) runs **15 minutes later** (see [`supabase/migrations/20260503000000_ai_trading_llm_and_orders.sql`](supabase/migrations/20260503000000_ai_trading_llm_and_orders.sql)): it loads the same `as_of` (America/New_York calendar date), calls **Claude Sonnet** with the CIO prompt (optionally using Anthropic’s **web search** tool for the top 8 tickers by absolute weight deviation from equal weight), upserts qualitative output into **`ai_trading_llm`**, then reconciles the account against **target weights** and places **paper** orders via Alpaca, recording each line in **`ai_trading_orders`**.

1. **Secrets** (in addition to existing Supabase and Alpaca trading keys used elsewhere):

   ```bash
   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
   supabase secrets set ALPACA_BASE_URL=https://paper-api.alpaca.markets
   ```

   Optional: `ALPACA_DATA_URL=https://data.alpaca.markets` (default) for last-trade prices when sizing **new** positions with no existing holding; `ANTHROPIC_MODEL=claude-sonnet-4-20250514` to pin the model.

2. **Deploy the function**:

   ```bash
   supabase functions deploy run-ai-llm-analysis
   ```

3. **Push the migration** (creates `ai_trading_llm`, `ai_trading_orders`, and schedules the job at **13:15 UTC Mon–Fri**). Edit the `net.http_post` URL and `Authorization` bearer in the migration if your project ref or anon key differ (same pattern as other cron migrations in this repo).

4. **Manual run** (after `ai_trading` has rows for **today’s NY calendar date**):

   ```bash
   curl -X POST "https://YOUR_PROJECT_REF.supabase.co/functions/v1/run-ai-llm-analysis" ^
     -H "Authorization: Bearer YOUR_ANON_KEY" ^
     -H "Content-Type: application/json"
   ```

5. **Verify**:

   ```sql
   select as_of, market_regime, halt_trading, computed_at from ai_trading_llm order by as_of desc limit 3;
   select as_of, ticker, side, qty, status, alpaca_order_id from ai_trading_orders order by submitted_at desc limit 20;
   ```

Behavior notes:

- If there are **no** `ai_trading` rows for today’s NY date, the function returns **404** `no_rl_data`.
- If **Claude** fails validation or the API errors, a **`halt_trading`** row is still upserted into `ai_trading_llm` with an explanatory narrative; the HTTP response may be **502**.
- If Claude sets **`halt_trading`**, no Alpaca orders are sent.
- Orders use **`trade_urgency !== "delay"`** only; **`order_type`** from the LLM overrides the default market sizing path where applicable.

### Daily Alpaca account + positions snapshot

Each `run-ai-llm-analysis` invocation also persists the Alpaca state it just fetched into two tables created by [`supabase/migrations/20260504000000_alpaca_snapshots.sql`](supabase/migrations/20260504000000_alpaca_snapshots.sql):

- **`alpaca_account_snapshots`** — one row per NY date. Equity, cash, buying power, portfolio value, long/short market value, day-trade count, blocked flags, and the full Alpaca account JSON in `raw`.
- **`alpaca_position_snapshots`** — one row per `(as_of, symbol)`. Qty, side, avg entry price, current price, market value, cost basis, unrealized P&L (absolute and %), today's change %, and the full Alpaca position JSON in `raw`. Re-runs on the same day delete-then-reinsert so closed positions don't linger.

The snapshot write is **non-fatal**: if it fails, the LLM and trading flow continues unaffected, and the error is logged as `alpaca_snapshot_failed`. Apply with `supabase db push` and verify:

```sql
select as_of, equity, cash, buying_power
from alpaca_account_snapshots
order by as_of desc limit 10;

select as_of, symbol, qty, market_value, unrealized_plpc
from alpaca_position_snapshots
where as_of = (select max(as_of) from alpaca_position_snapshots)
order by market_value desc;
```
