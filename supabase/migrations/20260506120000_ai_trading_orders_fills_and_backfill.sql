-- Allow multiple orders per ticker per calendar day (real fills).
-- Idempotent Alpaca sync via partial unique on alpaca_order_id.
-- Backfill: historical filled rows from Alpaca dashboard (alpaca_order_id unknown).

ALTER TABLE ai_trading_orders DROP CONSTRAINT IF EXISTS ai_trading_orders_as_of_ticker_key;

CREATE UNIQUE INDEX IF NOT EXISTS ai_trading_orders_alpaca_order_id_key
  ON ai_trading_orders (alpaca_order_id)
  WHERE alpaca_order_id IS NOT NULL;

-- run_id fallback when no ai_trading_llm / ai_trading row exists for that as_of yet.
COMMENT ON COLUMN ai_trading_orders.run_id IS
  'RL/LLM run id; historically imported orders may use 00000000-0000-4000-a000-000000000001';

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
      (SELECT run_id FROM ai_trading_llm WHERE as_of = DATE '2026-05-06' LIMIT 1),
      (SELECT run_id FROM ai_trading WHERE as_of = DATE '2026-05-06' LIMIT 1),
      '00000000-0000-4000-a000-000000000001'::uuid
    ) AS run_id,
    '2026-05-06' AS d,
    DATE '2026-05-06' AS as_of,
    ticker,
    side,
    qty,
    filled_price::numeric AS filled_price,
    ts_sub AS ts_sub,
    ts_fil AS ts_fil
  FROM (VALUES
    ('AAPL', 'buy'::text, 1, 281.99, '09:15:53', '09:31:13'),
    ('XLF', 'buy', 5, 52.12, '09:15:53', '09:31:37'),
    ('TLT', 'sell', 18, 86.047777, '09:15:53', '09:33:54'),
    ('AMZN', 'sell', 1, 273.56, '09:15:53', '09:32:19'),
    ('XLK', 'sell', 3, 167.55, '09:15:53', '09:33:19'),
    ('MSFT', 'sell', 6, 405.991667, '09:15:53', '09:33:28'),
    ('GLD', 'sell', 1, 430.36, '09:15:53', '09:32:08'),
    ('GOOGL', 'sell', 14, 393.074286, '09:15:53', '09:31:31'),
    ('XLV', 'sell', 4, 145.58, '09:15:53', '09:31:37'),
    ('TSLA', 'sell', 24, 384.804584, '09:15:53', '09:33:08')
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
      (SELECT run_id FROM ai_trading_llm WHERE as_of = DATE '2026-05-05' LIMIT 1),
      (SELECT run_id FROM ai_trading WHERE as_of = DATE '2026-05-05' LIMIT 1),
      '00000000-0000-4000-a000-000000000001'::uuid
    ) AS run_id,
    '2026-05-05' AS d,
    DATE '2026-05-05' AS as_of,
    ticker,
    side,
    qty,
    filled_price::numeric AS filled_price,
    ts_sub AS ts_sub,
    ts_fil AS ts_fil
  FROM (VALUES
    ('MSFT', 'buy'::text, 8, 410.19, '10:53:20', '10:53:22'),
    ('XLE', 'sell', 4, 59.42, '10:53:20', '10:53:22'),
    ('TLT', 'buy', 15, 85.17, '09:32:57', '09:33:14'),
    ('GOOGL', 'buy', 13, 387.648461, '09:32:57', '09:34:02'),
    ('META', 'buy', 5, 608.946, '09:32:57', '09:33:55'),
    ('TSLA', 'buy', 28, 399.5125, '09:32:57', '09:33:53'),
    ('TLT', 'buy', 30, 85.169333, '09:22:21', '09:33:12'),
    ('AMZN', 'buy', 8, 276.86, '09:22:21', '09:30:39'),
    ('JPM', 'buy', 7, 308.41, '09:22:21', '09:31:41'),
    ('SPY', 'buy', 3, 721.77, '09:22:21', '09:31:32'),
    ('XLK', 'buy', 16, 163.90125, '09:22:21', '09:31:52'),
    ('MSFT', 'buy', 12, 415.825, '09:22:21', '09:33:45'),
    ('AAPL', 'buy', 18, 277.62, '09:22:21', '09:30:35'),
    ('V', 'buy', 18, 324.872778, '09:22:21', '09:32:20'),
    ('GOOGL', 'buy', 16, 387.238125, '09:22:20', '09:33:18'),
    ('GLD', 'buy', 15, 420.38, '09:22:20', '09:31:36'),
    ('XLE', 'buy', 108, 59.108148, '09:22:20', '09:32:04'),
    ('XLV', 'buy', 47, 145.381702, '09:22:20', '09:32:03'),
    ('META', 'buy', 16, 611.496875, '09:22:20', '09:33:22'),
    ('XLF', 'buy', 225, 51.44, '09:22:20', '09:30:31'),
    ('TSLA', 'buy', 27, 398.928519, '09:22:20', '09:33:17'),
    ('NVDA', 'buy', 64, 198.81, '09:22:20', '09:30:59')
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
