-- Schedule sync-order-fills: 30 min after run-ai-llm-analysis (13:15 UTC → 13:45 UTC Mon–Fri, ≈9:45 ET in EDT).
-- Fetches filled/status data from Alpaca for today's ai_trading_orders rows and patches
-- status, filled_at, filled_price, filled_qty back into the DB.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'sync-order-fills-daily') then
    perform cron.unschedule('sync-order-fills-daily');
  end if;
end $$;

select cron.schedule(
  'sync-order-fills-daily',
  '45 13 * * 1-5',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/sync-order-fills',
    headers := jsonb_build_object(
      'Authorization', 'Bearer YOUR_ANON_KEY',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);
