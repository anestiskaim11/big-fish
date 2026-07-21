-- Daily Alpaca account + position snapshots, written from inside
-- supabase/functions/run-ai-llm-analysis right after the existing
-- GET /v2/account and GET /v2/positions calls. One row per NY calendar
-- date per account, one row per (as_of, symbol) for positions.

create table alpaca_account_snapshots (
  as_of                 date        primary key,
  computed_at           timestamptz not null default now(),
  equity                numeric(18,2),
  last_equity           numeric(18,2),
  cash                  numeric(18,2),
  buying_power          numeric(18,2),
  portfolio_value       numeric(18,2),
  long_market_value     numeric(18,2),
  short_market_value    numeric(18,2),
  daytrade_count        integer,
  pattern_day_trader    boolean,
  account_blocked       boolean,
  trading_blocked       boolean,
  raw                   jsonb       not null
);

create index alpaca_account_snapshots_as_of_idx on alpaca_account_snapshots (as_of desc);

alter table alpaca_account_snapshots enable row level security;
create policy "Allow public read alpaca_account_snapshots"
  on alpaca_account_snapshots for select using (true);
grant select on alpaca_account_snapshots to anon, authenticated, service_role;
grant all   on alpaca_account_snapshots to service_role;

create table alpaca_position_snapshots (
  id               bigserial   primary key,
  as_of            date        not null,
  symbol           text        not null,
  computed_at      timestamptz not null default now(),
  qty              numeric(18,6),
  side             text        check (side in ('long', 'short')),
  avg_entry_price  numeric(18,6),
  current_price    numeric(18,6),
  market_value     numeric(18,2),
  cost_basis       numeric(18,2),
  unrealized_pl    numeric(18,2),
  unrealized_plpc  numeric(10,6),
  change_today     numeric(10,6),
  raw              jsonb       not null,
  unique (as_of, symbol)
);

create index alpaca_position_snapshots_as_of_idx  on alpaca_position_snapshots (as_of desc);
create index alpaca_position_snapshots_symbol_idx on alpaca_position_snapshots (symbol, as_of desc);

alter table alpaca_position_snapshots enable row level security;
create policy "Allow public read alpaca_position_snapshots"
  on alpaca_position_snapshots for select using (true);
grant select on alpaca_position_snapshots to anon, authenticated, service_role;
grant all   on alpaca_position_snapshots to service_role;
