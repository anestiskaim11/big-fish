-- Run one orchestrated ingestion + analysis cycle every 15 minutes.
-- This replaces independent fetch-news and fetch-candles cron jobs.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'fetch-news-15min') then
    perform cron.unschedule('fetch-news-15min');
  end if;

  if exists (select 1 from cron.job where jobname = 'fetch-candles-15min') then
    perform cron.unschedule('fetch-candles-15min');
  end if;

  if exists (select 1 from cron.job where jobname = 'run-analysis-cycle-15min') then
    perform cron.unschedule('run-analysis-cycle-15min');
  end if;
end $$;

select cron.schedule(
  'run-analysis-cycle-15min',
  '5,20,35,50 * * * *',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/run-analysis-cycle',
    headers := jsonb_build_object(
      'Authorization', 'Bearer YOUR_ANON_KEY',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);
