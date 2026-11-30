-- Reduce Supabase disk IO: refresh only the matview the app reads; run heavy jobs in UTC market hours (Mon–Fri 13:00–21:59).

-- refresh-candle-views: was hourly @ :55 refreshing all four matviews; only candles_1day is queried (dashboard, ticker, run-ai-trading).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'refresh-candle-views') then
    perform cron.unschedule('refresh-candle-views');
  end if;
end $$;

select cron.schedule(
  'refresh-candle-views',
  '55 13-21 * * 1-5',
  $$
  refresh materialized view concurrently candles_1day;
  $$
);

-- alpaca-account-tick-2m: was every 2 minutes 24/7; align with weekday market hours.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'alpaca-account-tick-2m') then
    perform cron.unschedule('alpaca-account-tick-2m');
  end if;
end $$;

select cron.schedule(
  'alpaca-account-tick-2m',
  '*/2 13-21 * * 1-5',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/sync-alpaca-account-tick',
    headers := jsonb_build_object(
      'Authorization', 'Bearer YOUR_ANON_KEY',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);