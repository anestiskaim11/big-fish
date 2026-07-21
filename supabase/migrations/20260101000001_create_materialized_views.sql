-- Aggregate 15-minute bars into higher timeframes.
-- Rules: first open, max high, min low, last close (by bar open time), sum volume.
-- trade_count: sum of component trade_count; vwap: volume-weighted where vwap is present.
--
-- Timezone: hourly and 4-hour buckets use UTC (simple wall-clock alignment).
-- Daily and weekly buckets use America/New_York so calendar days match US equity sessions.

-- 1-hour (UTC hour buckets)
create materialized view candles_1hour as
select
  ticker,
  date_trunc('hour', "timestamp") as "timestamp",
  (array_agg(open order by "timestamp"))[1]::numeric(12,4) as open,
  max(high)::numeric(12,4) as high,
  min(low)::numeric(12,4) as low,
  (array_agg(close order by "timestamp" desc))[1]::numeric(12,4) as close,
  sum(volume)::bigint as volume,
  sum(coalesce(trade_count, 0))::integer as trade_count,
  case
    when sum(volume) filter (where vwap is not null) > 0 then
      (sum((vwap * volume::numeric)) filter (where vwap is not null)
        / sum(volume) filter (where vwap is not null))::numeric(12,4)
    else null
  end as vwap
from candles_15min
group by ticker, date_trunc('hour', "timestamp");

create unique index candles_1hour_ticker_timestamp_idx on candles_1hour (ticker, "timestamp");

-- 4-hour (UTC, origin aligned to Unix epoch)
create materialized view candles_4hour as
select
  ticker,
  date_bin('4 hours', "timestamp", timestamptz '1970-01-01 00:00:00+00') as "timestamp",
  (array_agg(open order by "timestamp"))[1]::numeric(12,4) as open,
  max(high)::numeric(12,4) as high,
  min(low)::numeric(12,4) as low,
  (array_agg(close order by "timestamp" desc))[1]::numeric(12,4) as close,
  sum(volume)::bigint as volume,
  sum(coalesce(trade_count, 0))::integer as trade_count,
  case
    when sum(volume) filter (where vwap is not null) > 0 then
      (sum((vwap * volume::numeric)) filter (where vwap is not null)
        / sum(volume) filter (where vwap is not null))::numeric(12,4)
    else null
  end as vwap
from candles_15min
group by ticker, date_bin('4 hours', "timestamp", timestamptz '1970-01-01 00:00:00+00');

create unique index candles_4hour_ticker_timestamp_idx on candles_4hour (ticker, "timestamp");

-- 1-day (calendar day in America/New_York; bar "timestamp" is start of that NY day as timestamptz)
create materialized view candles_1day as
select
  ticker,
  date_trunc('day', "timestamp", 'America/New_York') as "timestamp",
  (array_agg(open order by "timestamp"))[1]::numeric(12,4) as open,
  max(high)::numeric(12,4) as high,
  min(low)::numeric(12,4) as low,
  (array_agg(close order by "timestamp" desc))[1]::numeric(12,4) as close,
  sum(volume)::bigint as volume,
  sum(coalesce(trade_count, 0))::integer as trade_count,
  case
    when sum(volume) filter (where vwap is not null) > 0 then
      (sum((vwap * volume::numeric)) filter (where vwap is not null)
        / sum(volume) filter (where vwap is not null))::numeric(12,4)
    else null
  end as vwap
from candles_15min
group by ticker, date_trunc('day', "timestamp", 'America/New_York');

create unique index candles_1day_ticker_timestamp_idx on candles_1day (ticker, "timestamp");

-- 1-week (week buckets in America/New_York; PostgreSQL week starts Monday)
create materialized view candles_1week as
select
  ticker,
  date_trunc('week', "timestamp", 'America/New_York') as "timestamp",
  (array_agg(open order by "timestamp"))[1]::numeric(12,4) as open,
  max(high)::numeric(12,4) as high,
  min(low)::numeric(12,4) as low,
  (array_agg(close order by "timestamp" desc))[1]::numeric(12,4) as close,
  sum(volume)::bigint as volume,
  sum(coalesce(trade_count, 0))::integer as trade_count,
  case
    when sum(volume) filter (where vwap is not null) > 0 then
      (sum((vwap * volume::numeric)) filter (where vwap is not null)
        / sum(volume) filter (where vwap is not null))::numeric(12,4)
    else null
  end as vwap
from candles_15min
group by ticker, date_trunc('week', "timestamp", 'America/New_York');

create unique index candles_1week_ticker_timestamp_idx on candles_1week (ticker, "timestamp");

-- PostgREST: expose reads to the same roles as the base table
grant select on candles_1hour to anon, authenticated, service_role;
grant select on candles_4hour to anon, authenticated, service_role;
grant select on candles_1day to anon, authenticated, service_role;
grant select on candles_1week to anon, authenticated, service_role;
