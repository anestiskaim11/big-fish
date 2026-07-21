-- Base table: 15-minute bars from Alpaca (free tier IEX feed)
-- This is the source of truth; coarser timeframes are derived via materialized views.

create table candles_15min (
  ticker      text          not null,
  timestamp   timestamptz   not null,  -- bar OPEN time, UTC (Alpaca convention)
  open        numeric(12,4) not null,
  high        numeric(12,4) not null,
  low         numeric(12,4) not null,
  close       numeric(12,4) not null,
  volume      bigint        not null,
  trade_count integer,
  vwap        numeric(12,4),
  primary key (ticker, timestamp)
);

-- Optimized for "give me the last N candles for ticker X" queries
create index candles_15min_recent_idx
  on candles_15min (ticker, timestamp desc);

-- Row Level Security: allow anon read for the frontend, only service role can write
alter table candles_15min enable row level security;

create policy "Allow public read access"
  on candles_15min for select
  using (true);

-- Note: no insert/update/delete policy = only service_role key can write

grant select on candles_15min to anon, authenticated, service_role;
