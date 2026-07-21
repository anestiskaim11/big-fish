-- LLM layer on top of daily RL ensemble output + Alpaca paper order audit trail.
-- Edge function: supabase/functions/run-ai-llm-analysis
-- Schedule: 13:15 UTC Mon–Fri (15 min after run-ai-trading at 13:00 UTC)

create table ai_trading_llm (
  id                      bigserial   primary key,
  run_id                  uuid        not null,
  as_of                   date        not null,
  computed_at             timestamptz not null default now(),

  ticker_analyses         jsonb       not null,

  market_regime           text        not null
    check (market_regime in ('risk_on', 'risk_off', 'transitioning', 'crisis')),
  regime_confidence       numeric(4,3) check (regime_confidence is null or (regime_confidence between 0 and 1)),
  overall_risk_multiplier numeric(4,3) not null check (overall_risk_multiplier between 0.5 and 1.5),
  halt_trading            boolean     not null default false,
  halt_reason             text        not null default '',

  market_narrative        text        not null,
  portfolio_narrative     text        not null,
  trade_plan_narrative    text        not null,

  final_weights           jsonb       not null,
  final_cash_weight       numeric(6,4) not null check (final_cash_weight between 0 and 1),

  unique (as_of)
);

create index ai_trading_llm_as_of_idx on ai_trading_llm (as_of desc);
create index ai_trading_llm_run_idx on ai_trading_llm (run_id);

alter table ai_trading_llm enable row level security;
create policy "Allow public read ai_trading_llm" on ai_trading_llm for select using (true);
grant select on ai_trading_llm to anon, authenticated, service_role;
grant all on ai_trading_llm to service_role;

create table ai_trading_orders (
  id                bigserial   primary key,
  run_id            uuid        not null,
  as_of             date        not null,
  ticker            text        not null references tickers(symbol),
  side              text        not null check (side in ('buy', 'sell')),
  qty               integer     not null check (qty > 0),
  order_type        text        not null default 'market'
    check (order_type in ('market', 'limit')),
  time_in_force     text        not null default 'day'
    check (time_in_force in ('day', 'gtc')),
  limit_price       numeric(18,6),
  alpaca_order_id   text,
  status            text        not null default 'pending'
    check (status in ('pending', 'filled', 'rejected', 'cancelled', 'submitted', 'new', 'accepted')),
  submitted_at      timestamptz not null default now(),
  filled_at         timestamptz,
  filled_price      numeric(18,6),
  filled_qty        integer,
  error_message     text,

  unique (as_of, ticker)
);

create index ai_trading_orders_as_of_idx on ai_trading_orders (as_of desc);
create index ai_trading_orders_run_idx on ai_trading_orders (run_id);

alter table ai_trading_orders enable row level security;
create policy "Allow public read ai_trading_orders" on ai_trading_orders for select using (true);
grant select on ai_trading_orders to anon, authenticated, service_role;
grant all on ai_trading_orders to service_role;

-- Daily LLM + trade step: 15 min after RL inference cron
do $$
begin
  if exists (select 1 from cron.job where jobname = 'run-ai-llm-analysis-daily') then
    perform cron.unschedule('run-ai-llm-analysis-daily');
  end if;
end $$;

select cron.schedule(
  'run-ai-llm-analysis-daily',
  '15 13 * * 1-5',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/run-ai-llm-analysis',
    headers := jsonb_build_object(
      'Authorization', 'Bearer YOUR_ANON_KEY',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);
