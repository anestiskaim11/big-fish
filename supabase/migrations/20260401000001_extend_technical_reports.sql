alter table technical_reports
  -- Predicted forward return over the 3-hour horizon, in basis points (signed)
  add column predicted_return_bps     numeric(8,2),
  -- Predicted direction (independent of magnitude, used for cross-checks)
  add column predicted_direction      text check (predicted_direction in ('long', 'short', 'no_signal')),
  -- How clear the signal is — used by Sonnet to discount conflicting setups
  add column signal_clarity           text check (signal_clarity in ('clear', 'mixed', 'conflicting', 'no_signal')),
  -- Regime classification — context for the synthesis layer
  add column regime_type              text check (regime_type in ('trending_up', 'trending_down', 'range_bound', 'breakout_attempt', 'compressed', 'volatile_chop')),
  -- One-sentence thesis: what specifically suggests edge?
  add column edge_thesis              text,
  -- Forward horizon in minutes (constant 180 for now)
  add column horizon_minutes          integer not null default 180,
  -- True when the 3h forward window crosses market close
  add column session_boundary_warning boolean not null default false,
  -- True when ticker is within an earnings blackout window
  add column in_earnings_blackout     boolean not null default false;

create index technical_reports_predictive_idx
  on technical_reports (cycle_id, confidence desc)
  where signal_clarity in ('clear', 'mixed') and predicted_direction != 'no_signal';
