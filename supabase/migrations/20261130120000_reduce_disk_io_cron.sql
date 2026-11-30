-- Reduce Supabase disk IO: refresh only the matview the app reads; run heavy jobs in UTC market hours (Mon–Fri 13:00–21:59).
-- Uses cron.alter_job only (no unschedule/schedule) so prod HTTP commands and credentials are preserved.

-- refresh-candle-views: schedule + command (only candles_1day; other matviews remain in schema, not dropped).
do $$
declare
  jid bigint;
begin
  select jobid into jid from cron.job where jobname = 'refresh-candle-views' limit 1;
  if jid is not null then
    perform cron.alter_job(
      jid,
      '55 13-21 * * 1-5',
      $$
      refresh materialized view concurrently candles_1day;
      $$
    );
  end if;
end $$;

-- alpaca-account-tick-2m: schedule only (keep existing net.http_post command).
do $$
declare
  jid bigint;
begin
  select jobid into jid from cron.job where jobname = 'alpaca-account-tick-2m' limit 1;
  if jid is not null then
    perform cron.alter_job(jid, '*/2 13-21 * * 1-5');
  end if;
end $$;