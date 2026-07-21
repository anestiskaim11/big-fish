-- Latest-only mirror of Alpaca GET /v2/positions, refreshed every ~2 minutes by
-- supabase/functions/sync-alpaca-account-tick. One row per currently-held symbol.
-- Closed positions are deleted on each sync so the dashboard reflects the broker
-- state without any local recomputation.

create table alpaca_current_holdings (
  symbol                    text        primary key,
  synced_at                 timestamptz not null default now(),
  asset_id                  text,
  exchange                  text,
  asset_class               text,
  qty                       numeric(18, 6),
  side                      text        check (side in ('long', 'short')),
  avg_entry_price           numeric(18, 6),
  current_price             numeric(18, 6),
  market_value              numeric(18, 2),
  cost_basis                numeric(18, 2),
  unrealized_pl             numeric(18, 2),
  unrealized_plpc           numeric(10, 6),
  unrealized_intraday_pl    numeric(18, 2),
  unrealized_intraday_plpc  numeric(10, 6),
  change_today              numeric(10, 6),
  raw                       jsonb       not null
);

create index alpaca_current_holdings_synced_at_idx
  on alpaca_current_holdings (synced_at desc);

alter table alpaca_current_holdings enable row level security;

create policy "Allow public read alpaca_current_holdings"
  on alpaca_current_holdings for select using (true);

grant select on alpaca_current_holdings to anon, authenticated, service_role;
grant all    on alpaca_current_holdings to service_role;
