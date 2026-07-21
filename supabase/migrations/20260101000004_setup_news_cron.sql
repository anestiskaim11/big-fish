-- Schedule news ingest 2 minutes before candle cron (:05/:20/:35/:50).
-- Replace YOUR_PROJECT_REF and YOUR_ANON_KEY before pushing to production.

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
