-- Ensure news ingest runs before candle ingest each 15-minute cycle.
-- News at :03/:18/:33/:48, candles at :05/:20/:35/:50.
do $$
begin
  if exists (
    select 1
    from cron.job
    where jobname = 'fetch-news-15min'
  ) then
    perform cron.unschedule('fetch-news-15min');
  end if;
end $$;

select cron.schedule(
  'fetch-news-15min',
  '3,18,33,48 * * * *',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/fetch-news',
    headers := jsonb_build_object(
      'Authorization', 'Bearer YOUR_ANON_KEY',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);
