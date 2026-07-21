-- Add predictive structure to sentiment reports.
-- These fields exist to force Haiku into predictive (not descriptive) reasoning
-- and to give the downstream policy/synthesis layer hard signals it can filter on.

alter table sentiment_reports
  add column edge_thesis           text,
  add column staleness             text check (staleness in ('fresh', 'developing', 'stale', 'mixed', 'no_news')),
  add column surprise_assessment   text check (surprise_assessment in ('high_surprise', 'mild_surprise', 'as_expected', 'no_news')),
  add column priced_in_assessment  text check (priced_in_assessment in ('not_priced', 'partially_priced', 'fully_priced', 'over_reaction', 'no_news')),
  add column horizon_minutes       integer not null default 180,
  add column session_boundary_warning boolean not null default false;

-- Index for filtering high-confidence predictive signals downstream
create index sentiment_reports_predictive_idx
  on sentiment_reports (cycle_id, confidence desc)
  where staleness != 'stale' and surprise_assessment != 'as_expected';
