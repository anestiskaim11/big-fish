-- Earnings dates, manually maintained.
-- Used by the policy layer to enforce blackout windows around reports.
create table earnings_dates (
  ticker         text        not null references tickers(symbol),
  earnings_date  date        not null,
  -- 'bmo' = before market open (~6-8am ET), 'amc' = after market close (~4-5pm ET)
  time_of_day    text        not null check (time_of_day in ('bmo', 'amc')),
  -- True if confirmed by company IR; false if estimated from historical pattern.
  -- Unconfirmed dates should trigger a wider blackout window.
  confirmed      boolean     not null default false,
  source         text,
  notes          text,
  added_at       timestamptz not null default now(),
  primary key (ticker, earnings_date)
);

create index earnings_dates_upcoming_idx on earnings_dates (earnings_date);

alter table earnings_dates enable row level security;
create policy "Allow public read" on earnings_dates for select using (true);
grant select on earnings_dates to anon, authenticated, service_role;
grant all on earnings_dates to service_role;

-- Seed data: next earnings for the 5 tech tickers as of April 2026
-- IMPORTANT: These dates need manual quarterly refresh. See SETUP.md.
insert into earnings_dates (ticker, earnings_date, time_of_day, confirmed, source) values
  ('MSFT', '2026-04-29', 'amc', true,  'investor.microsoft.com'),
  ('AAPL', '2026-04-30', 'amc', true,  'investor.apple.com'),
  ('AMD',  '2026-05-05', 'amc', true,  'ir.amd.com'),
  ('NVDA', '2026-05-20', 'amc', false, 'wallstreethorizon.com (unconfirmed, may be 5/27)'),
  ('TSLA', '2026-07-22', 'amc', false, 'estimated from historical pattern');

-- Helper view: tickers in earnings blackout right now.
-- Blackout window:
--   AMC: from 12:00 ET on report day until next session's 9:30 ET open
--   BMO: from previous session's 16:00 ET close until 10:00 ET on report day
-- Unconfirmed dates get an extra ±1 day on each side.
create or replace view tickers_in_earnings_blackout as
with windows as (
  select
    ed.ticker,
    ed.earnings_date,
    ed.time_of_day,
    ed.confirmed,
    case
      when ed.time_of_day = 'amc' and ed.confirmed
        then (ed.earnings_date::timestamp + interval '12 hours') at time zone 'America/New_York'
      when ed.time_of_day = 'amc' and not ed.confirmed
        then ((ed.earnings_date - 1)::timestamp + interval '12 hours') at time zone 'America/New_York'
      when ed.time_of_day = 'bmo' and ed.confirmed
        then ((ed.earnings_date - 1)::timestamp + interval '16 hours') at time zone 'America/New_York'
      when ed.time_of_day = 'bmo' and not ed.confirmed
        then ((ed.earnings_date - 2)::timestamp + interval '16 hours') at time zone 'America/New_York'
    end as blackout_start,
    case
      when ed.time_of_day = 'amc' and ed.confirmed
        then ((ed.earnings_date + 1)::timestamp + interval '9 hours 30 minutes') at time zone 'America/New_York'
      when ed.time_of_day = 'amc' and not ed.confirmed
        then ((ed.earnings_date + 2)::timestamp + interval '9 hours 30 minutes') at time zone 'America/New_York'
      when ed.time_of_day = 'bmo' and ed.confirmed
        then (ed.earnings_date::timestamp + interval '10 hours') at time zone 'America/New_York'
      when ed.time_of_day = 'bmo' and not ed.confirmed
        then ((ed.earnings_date + 1)::timestamp + interval '10 hours') at time zone 'America/New_York'
    end as blackout_end
  from earnings_dates ed
)
select ticker, earnings_date, time_of_day, confirmed, blackout_start, blackout_end
from windows
where now() between blackout_start and blackout_end;

grant select on tickers_in_earnings_blackout to anon, authenticated;
