-- Backfill 2026-05-07 filled orders from Alpaca dashboard (alpaca_order_id unknown).

INSERT INTO ai_trading_orders (
  run_id,
  as_of,
  ticker,
  side,
  qty,
  order_type,
  time_in_force,
  alpaca_order_id,
  status,
  submitted_at,
  filled_at,
  filled_price,
  filled_qty,
  error_message
)
SELECT
  b.run_id,
  b.as_of::date,
  b.ticker,
  b.side,
  b.qty,
  'market',
  'day',
  NULL,
  'filled',
  (b.d::text || ' ' || b.ts_sub)::timestamp AT TIME ZONE 'America/New_York',
  (b.d::text || ' ' || b.ts_fil)::timestamp AT TIME ZONE 'America/New_York',
  b.filled_price,
  b.qty,
  NULL
FROM (
  SELECT
    COALESCE(
      (SELECT run_id FROM ai_trading_llm WHERE as_of = DATE '2026-05-07' LIMIT 1),
      (SELECT run_id FROM ai_trading WHERE as_of = DATE '2026-05-07' LIMIT 1),
      '00000000-0000-4000-a000-000000000001'::uuid
    ) AS run_id,
    '2026-05-07' AS d,
    DATE '2026-05-07' AS as_of,
    ticker,
    side,
    qty,
    filled_price::numeric AS filled_price,
    ts_sub AS ts_sub,
    ts_fil AS ts_fil
  FROM (VALUES
    ('V', 'buy'::text, 1, 322.80, '09:17:26', '09:30:45'),
    ('XLF', 'buy', 6, 52.01, '09:17:01', '09:33:10'),
    ('XLK', 'sell', 1, 170.08, '09:16:36', '09:31:50'),
    ('XLV', 'sell', 1, 145.57, '09:16:10', '09:30:44'),
    ('NVDA', 'sell', 1, 206.94, '09:15:45', '09:32:01')
  ) AS t(ticker, side, qty, filled_price, ts_sub, ts_fil)
) AS b
WHERE NOT EXISTS (
  SELECT 1
  FROM ai_trading_orders o
  WHERE o.as_of = b.as_of
    AND o.ticker = b.ticker
    AND o.side = b.side
    AND o.qty = b.qty
    AND o.alpaca_order_id IS NULL
    AND o.submitted_at = (b.d::text || ' ' || b.ts_sub)::timestamp AT TIME ZONE 'America/New_York'
);
