-- Master ticker config. Read by ingestion jobs and frontend.
create table tickers (
  symbol         text        primary key,
  name           text        not null,
  cluster        text        not null,
  tradeable      boolean     not null default true,
  active         boolean     not null default true,  -- soft-disable without deleting
  has_earnings   boolean     not null default false, -- skip earnings logic for ETFs
  -- Per-ticker volatility estimate (annualized, decimal). Used by sizing logic.
  -- Refreshed periodically; null means "use default = 0.20".
  vol_estimate   numeric(6,4),
  -- Display order in frontend selector
  sort_order     integer     not null default 100,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index tickers_active_tradeable_idx on tickers (active, tradeable) where active = true;
create index tickers_cluster_idx on tickers (cluster);

-- Cross-cluster correlation constraint, documented for the future policy layer:
-- TIGHT_TECH_CLUSTER = {SPY, QQQ, NVDA, AMD, AAPL, MSFT, TSLA}
-- Rule: max 2 simultaneous positions from this set, regardless of formal cluster.

-- Public read access; writes via service role only
alter table tickers enable row level security;
create policy "Allow public read" on tickers for select using (true);
grant select on tickers to anon, authenticated, service_role;
grant all on tickers to service_role;

-- Seed data
insert into tickers (symbol, name, cluster, tradeable, has_earnings, sort_order) values
  ('SPY',  'SPDR S&P 500 ETF',                   'US_LARGE_EQUITY',    true,  false, 10),
  ('QQQ',  'Invesco QQQ (Nasdaq 100)',           'US_LARGE_EQUITY',    true,  false, 20),
  ('IWM',  'iShares Russell 2000',               'US_SMALL_EQUITY',    true,  false, 30),
  ('EFA',  'iShares MSCI EAFE',                  'INTL_EQUITY',        true,  false, 40),
  ('EEM',  'iShares MSCI Emerging Markets',      'INTL_EQUITY',        true,  false, 50),
  ('GLD',  'SPDR Gold Trust',                    'PRECIOUS_METALS',    true,  false, 60),
  ('TLT',  'iShares 20+ Year Treasury',          'LONG_DURATION',      true,  false, 70),
  ('USO',  'United States Oil Fund',             'ENERGY',             true,  false, 80),
  ('NVDA', 'NVIDIA',                             'AI_SEMIS',           true,  true,  90),
  ('AMD',  'Advanced Micro Devices',             'AI_SEMIS',           true,  true,  100),
  ('AAPL', 'Apple',                              'MEGA_CAP_TECH',      true,  true,  110),
  ('MSFT', 'Microsoft',                          'MEGA_CAP_TECH',      true,  true,  120),
  ('TSLA', 'Tesla',                              'HIGH_BETA_GROWTH',   true,  true,  130),
  ('VIXY', 'ProShares VIX Short-Term Futures',   'CONTEXT_VOLATILITY', false, false, 200),
  ('UUP',  'Invesco DB US Dollar Index Bullish', 'CONTEXT_DOLLAR',     false, false, 210),
  ('HYG',  'iShares iBoxx $ High Yield Corp',    'CONTEXT_CREDIT',     false, false, 220),
  ('IEF',  'iShares 7-10 Year Treasury',         'CONTEXT_RATES',      false, false, 230);
