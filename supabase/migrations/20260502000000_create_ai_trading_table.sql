-- Stores one row per (as_of, ticker) for the daily ensemble inference run.
-- Source: supabase/functions/run-ai-trading posts the last 90 calendar days of
-- candles_1day to the Modal endpoint (api.py) and upserts the response here.

create table ai_trading (
  id                       bigserial   primary key,
  run_id                   uuid        not null,
  as_of                    date        not null,
  ticker                   text        not null references tickers(symbol),
  computed_at              timestamptz not null default now(),

  agent0_score             numeric(6,4) not null check (agent0_score between -1 and 1),
  agent1_score             numeric(6,4) not null check (agent1_score between -1 and 1),
  agent2_score             numeric(6,4) not null check (agent2_score between -1 and 1),
  combined_score           numeric(6,4) not null check (combined_score between -1 and 1),

  combiner_weight_agent0   numeric(6,4) not null check (combiner_weight_agent0 between 0 and 1),
  combiner_weight_agent1   numeric(6,4) not null check (combiner_weight_agent1 between 0 and 1),
  combiner_weight_agent2   numeric(6,4) not null check (combiner_weight_agent2 between 0 and 1),

  portfolio_weight         numeric(6,4) not null check (portfolio_weight between 0 and 1),
  cash_weight              numeric(6,4) not null check (cash_weight between 0 and 1),

  unique (as_of, ticker)
);

create index ai_trading_ticker_recent_idx on ai_trading (ticker, as_of desc);
create index ai_trading_as_of_idx on ai_trading (as_of desc);
create index ai_trading_run_idx on ai_trading (run_id);

alter table ai_trading enable row level security;
create policy "Allow public read" on ai_trading for select using (true);
grant select on ai_trading to anon, authenticated, service_role;
grant all on ai_trading to service_role;

-- Schedule the daily inference job. 13:00 UTC, Mon-Fri:
--   EDT (Mar-Nov): 9:00 AM ET
--   EST (Nov-Mar): 8:00 AM ET
-- pg_cron runs in UTC; DST shifts the local time by 1 hour but the job stays
-- well within US pre-market either way. Yesterday's NY-day bar in candles_1day
-- is fully refreshed by then (refresh-candle-views runs at :55 every hour).

do $$
begin
  if exists (select 1 from cron.job where jobname = 'run-ai-trading-daily') then
    perform cron.unschedule('run-ai-trading-daily');
  end if;
end $$;

select cron.schedule(
  'run-ai-trading-daily',
  '0 13 * * 1-5',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/run-ai-trading',
    headers := jsonb_build_object(
      'Authorization', 'Bearer YOUR_ANON_KEY',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);
