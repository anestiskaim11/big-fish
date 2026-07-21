-- =================================================================
-- TECHNICAL REPORTS — Haiku output, one row per (ticker, cycle)
-- =================================================================
-- Source: technical_features (computed deterministically by feature pipeline,
--   not yet built in this migration — assume the table exists or stub it).
-- One Haiku call analyzes all active tickers and writes one row per ticker.

create table technical_reports (
  id              bigserial   primary key,
  ticker          text        not null references tickers(symbol),
  timestamp       timestamptz not null,
  cycle_id        uuid        not null,
  computed_at     timestamptz not null default now(),
  trend_state           text not null check (trend_state in
    ('strong_up', 'up', 'sideways', 'down', 'strong_down')),
  momentum_state        text not null check (momentum_state in
    ('accelerating_up', 'positive', 'neutral', 'negative', 'accelerating_down')),
  volatility_regime     text not null check (volatility_regime in
    ('compressed', 'normal', 'elevated', 'extreme')),
  mean_reversion_signal text not null check (mean_reversion_signal in
    ('overbought', 'stretched_up', 'neutral', 'stretched_down', 'oversold')),
  technical_score numeric(4,3) not null check (technical_score between -1 and 1),
  confidence      numeric(4,3) not null check (confidence between 0 and 1),
  key_observations jsonb       not null,
  narrative       text         not null,
  raw_response    jsonb,
  unique (ticker, cycle_id)
);

create index technical_reports_ticker_recent_idx
  on technical_reports (ticker, timestamp desc);
create index technical_reports_cycle_idx
  on technical_reports (cycle_id);

alter table technical_reports enable row level security;
create policy "Allow public read" on technical_reports for select using (true);
grant select on technical_reports to anon, authenticated, service_role;
grant all on technical_reports to service_role;

-- =================================================================
-- SENTIMENT REPORTS — Haiku output, one row per (tradeable ticker, cycle)
-- =================================================================
-- Source: news_articles + news_article_tickers, last 3h window.
-- One Haiku call analyzes all active tradeable tickers and writes up to one row per ticker.
-- Context-only tickers (e.g. VIXY, UUP, HYG, IEF) are excluded.

create table sentiment_reports (
  id              bigserial   primary key,
  ticker          text        not null references tickers(symbol),
  timestamp       timestamptz not null,
  cycle_id        uuid        not null,
  computed_at     timestamptz not null default now(),
  window_start    timestamptz not null,
  window_end      timestamptz not null,
  article_count   integer     not null,
  sentiment_score numeric(4,3) not null check (sentiment_score between -1 and 1),
  confidence      numeric(4,3) not null check (confidence between 0 and 1),
  market_regime_signal text not null check (market_regime_signal in
    ('risk_on', 'neutral', 'risk_off')),
  key_themes      jsonb       not null,
  drivers         jsonb       not null,
  notable_events  jsonb,
  narrative       text        not null,
  raw_response    jsonb,
  unique (ticker, cycle_id)
);

create index sentiment_reports_ticker_recent_idx
  on sentiment_reports (ticker, timestamp desc);
create index sentiment_reports_cycle_idx
  on sentiment_reports (cycle_id);

alter table sentiment_reports enable row level security;
create policy "Allow public read" on sentiment_reports for select using (true);
grant select on sentiment_reports to anon, authenticated, service_role;
grant all on sentiment_reports to service_role;
