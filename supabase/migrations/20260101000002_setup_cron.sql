-- Enable required extensions (Supabase: typically under extensions schema)
create extension if not exists pg_cron with schema extensions;
create extension if not exists pg_net with schema extensions;

-- Schedule the edge function to run at :05, :20, :35, :50 of every hour
-- (5 minutes after each 15-min bar closes, to ensure Alpaca has the data)
-- Replace YOUR_PROJECT_REF and YOUR_ANON_KEY before pushing to production.
select cron.schedule(
  'fetch-candles-15min',
  '5,20,35,50 * * * *',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/fetch-candles',
    headers := jsonb_build_object(
      'Authorization', 'Bearer YOUR_ANON_KEY',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);

-- Refresh materialized views every hour (after the :50 ingest completes)
select cron.schedule(
  'refresh-candle-views',
  '55 * * * *',
  $$
  refresh materialized view concurrently candles_1hour;
  refresh materialized view concurrently candles_4hour;
  refresh materialized view concurrently candles_1day;
  refresh materialized view concurrently candles_1week;
  $$
);
