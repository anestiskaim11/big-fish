-- Append-only Alpaca equity samples every ~2 minutes (EdgeFn + cron).
-- One row per sample; complements one-row-per-day `alpaca_account_snapshots`.

create table alpaca_account_equity_ticks (
  sampled_at timestamptz primary key default now(),
  equity numeric(18, 2) not null,
  portfolio_value numeric(18, 2),
  cash numeric(18, 2),
  raw jsonb not null default '{}'::jsonb
);

create index alpaca_account_equity_ticks_sampled_at_brin on alpaca_account_equity_ticks using brin (sampled_at);

alter table alpaca_account_equity_ticks enable row level security;
create policy "Allow public read alpaca_account_equity_ticks"
  on alpaca_account_equity_ticks for select using (true);
grant select on alpaca_account_equity_ticks to anon, authenticated;
grant all privileges on alpaca_account_equity_ticks to service_role;

-- Prefer adding this table to the `supabase_realtime` publication in the dashboard
-- (Database → Replication) if you enable client realtime subscriptions.

-- pg_cron: invoke Edge Function every 2 minutes (same pattern as analysis cycle migrations).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'alpaca-account-tick-2m') then
    perform cron.unschedule('alpaca-account-tick-2m');
  end if;
end $$;

select cron.schedule(
  'alpaca-account-tick-2m',
  '*/2 * * * *',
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
