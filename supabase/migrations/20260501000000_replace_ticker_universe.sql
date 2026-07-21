-- Replace ticker universe with the 16-symbol set from src/prev/ai_trading_system.py
-- (Config.symbols + Config.sector_map). Forward-only, idempotent.
--
-- New universe: AAPL, MSFT, GOOGL, AMZN, NVDA, META, TSLA, JPM, V,
--               SPY, XLK, XLF, XLE, XLV, TLT, GLD.
-- Cluster labels mirror Config.sector_map: Tech / Consumer / Finance /
-- Market / Energy / Healthcare / Bonds / Commodities.
--
-- Symbols leaving the system: QQQ, IWM, EFA, EEM, USO, AMD, VIXY, UUP, HYG, IEF.
-- Their candles in candles_15min are intentionally left intact (no FK to tickers),
-- so the historical bars remain queryable if the universe shifts again.
-- Surviving symbols (SPY, NVDA, AAPL, MSFT, TSLA, TLT, GLD) keep their
-- technical_reports / sentiment_reports rows because the upsert only updates
-- the ticker row in place.

-- 1. Strip FK dependents that point at symbols leaving the universe.
delete from technical_reports
 where ticker not in (
   'AAPL','MSFT','GOOGL','AMZN','NVDA','META','TSLA','JPM','V',
   'SPY','XLK','XLF','XLE','XLV','TLT','GLD'
 );

delete from sentiment_reports
 where ticker not in (
   'AAPL','MSFT','GOOGL','AMZN','NVDA','META','TSLA','JPM','V',
   'SPY','XLK','XLF','XLE','XLV','TLT','GLD'
 );

delete from earnings_dates
 where ticker not in (
   'AAPL','MSFT','GOOGL','AMZN','NVDA','META','TSLA','JPM','V',
   'SPY','XLK','XLF','XLE','XLV','TLT','GLD'
 );

delete from news_ingest_state
 where ticker not in (
   'AAPL','MSFT','GOOGL','AMZN','NVDA','META','TSLA','JPM','V',
   'SPY','XLK','XLF','XLE','XLV','TLT','GLD'
 );

-- 2. Drop ticker rows that are no longer in the universe.
delete from tickers
 where symbol not in (
   'AAPL','MSFT','GOOGL','AMZN','NVDA','META','TSLA','JPM','V',
   'SPY','XLK','XLF','XLE','XLV','TLT','GLD'
 );

-- 3. Upsert the new universe. Surviving symbols get re-tagged into the new
--    sector taxonomy without losing report history.
insert into tickers (symbol, name, cluster, tradeable, has_earnings, sort_order) values
  ('AAPL',  'Apple',                              'Tech',        true,  true,  10),
  ('MSFT',  'Microsoft',                          'Tech',        true,  true,  20),
  ('GOOGL', 'Alphabet (Class A)',                 'Tech',        true,  true,  30),
  ('AMZN',  'Amazon.com',                         'Consumer',    true,  true,  40),
  ('NVDA',  'NVIDIA',                             'Tech',        true,  true,  50),
  ('META',  'Meta Platforms',                     'Tech',        true,  true,  60),
  ('TSLA',  'Tesla',                              'Consumer',    true,  true,  70),
  ('JPM',   'JPMorgan Chase',                     'Finance',     true,  true,  80),
  ('V',     'Visa',                               'Finance',     true,  true,  90),
  ('SPY',   'SPDR S&P 500 ETF',                   'Market',      true,  false, 100),
  ('XLK',   'Technology Select Sector SPDR',      'Tech',        true,  false, 110),
  ('XLF',   'Financial Select Sector SPDR',       'Finance',     true,  false, 120),
  ('XLE',   'Energy Select Sector SPDR',          'Energy',      true,  false, 130),
  ('XLV',   'Health Care Select Sector SPDR',     'Healthcare',  true,  false, 140),
  ('TLT',   'iShares 20+ Year Treasury Bond',     'Bonds',       true,  false, 150),
  ('GLD',   'SPDR Gold Trust',                    'Commodities', true,  false, 160)
on conflict (symbol) do update set
  name         = excluded.name,
  cluster      = excluded.cluster,
  tradeable    = excluded.tradeable,
  has_earnings = excluded.has_earnings,
  active       = true,
  sort_order   = excluded.sort_order,
  updated_at   = now();
