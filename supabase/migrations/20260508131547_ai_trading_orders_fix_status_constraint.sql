-- Fix ai_trading_orders_status_check to include Alpaca statuses that weren't allowed.
-- Alpaca returns 'pending_new' for freshly submitted orders, which caused insert failures.
-- We also insert the 4 orders that failed on 2026-05-08 due to this constraint.

ALTER TABLE ai_trading_orders DROP CONSTRAINT ai_trading_orders_status_check;
ALTER TABLE ai_trading_orders ADD CONSTRAINT ai_trading_orders_status_check
  CHECK (status IN (
    'pending', 'pending_new', 'new', 'accepted', 'accepted_for_bidding',
    'submitted', 'held',
    'partially_filled', 'filled', 'done_for_day',
    'rejected', 'cancelled', 'canceled', 'expired', 'replaced',
    'pending_cancel', 'pending_replace',
    'stopped', 'suspended', 'calculated'
  ));

-- Backfill the 4 orders that failed on 2026-05-08 due to the constraint violation.
-- They were successfully submitted to Alpaca (alpaca_order_ids are real).
-- run_id = 12b535bd-30b7-44ef-8530-091d8fb42911 (from the log)
INSERT INTO ai_trading_orders (
  run_id,
  as_of,
  ticker,
  side,
  qty,
  order_type,
  time_in_force,
  limit_price,
  alpaca_order_id,
  status,
  submitted_at,
  filled_at,
  filled_price,
  filled_qty,
  error_message
)
SELECT
  v.run_id,
  v.as_of,
  v.ticker,
  v.side,
  v.qty,
  v.order_type,
  v.time_in_force,
  v.limit_price,
  v.alpaca_order_id,
  v.status,
  v.submitted_at,
  v.filled_at,
  v.filled_price,
  v.filled_qty,
  v.error_message
FROM (
  VALUES
    (
      '12b535bd-30b7-44ef-8530-091d8fb42911'::uuid,
      '2026-05-08'::date,
      'NVDA', 'sell', 2, 'market', 'day',
      NULL::numeric,
      '6a331b53-d629-4320-a7b2-ff2a9899064b',
      'pending_new',
      '2026-05-08 13:15:47.185296+00'::timestamptz,
      NULL::timestamptz, NULL::numeric, NULL::integer, NULL::text
    ),
    (
      '12b535bd-30b7-44ef-8530-091d8fb42911'::uuid,
      '2026-05-08'::date,
      'XLV', 'sell', 1, 'market', 'day',
      NULL::numeric,
      'c9807377-2ecd-423e-9981-d0f77c229fc8',
      'pending_new',
      '2026-05-08 13:15:47.286509+00'::timestamptz,
      NULL::timestamptz, NULL::numeric, NULL::integer, NULL::text
    ),
    (
      '12b535bd-30b7-44ef-8530-091d8fb42911'::uuid,
      '2026-05-08'::date,
      'XLK', 'sell', 1, 'market', 'day',
      NULL::numeric,
      'edad1c9a-c83c-49bd-bbe7-0ef6e1f051d3',
      'pending_new',
      '2026-05-08 13:15:47.354571+00'::timestamptz,
      NULL::timestamptz, NULL::numeric, NULL::integer, NULL::text
    ),
    (
      '12b535bd-30b7-44ef-8530-091d8fb42911'::uuid,
      '2026-05-08'::date,
      'XLF', 'buy', 5, 'market', 'day',
      NULL::numeric,
      '4166bea8-6edc-4f7a-afdf-beec3746edff',
      'pending_new',
      '2026-05-08 13:15:47.406221+00'::timestamptz,
      NULL::timestamptz, NULL::numeric, NULL::integer, NULL::text
    )
) AS v(
  run_id,
  as_of,
  ticker,
  side,
  qty,
  order_type,
  time_in_force,
  limit_price,
  alpaca_order_id,
  status,
  submitted_at,
  filled_at,
  filled_price,
  filled_qty,
  error_message
)
WHERE NOT EXISTS (
  SELECT 1
  FROM ai_trading_orders o
  WHERE o.alpaca_order_id = v.alpaca_order_id
);
