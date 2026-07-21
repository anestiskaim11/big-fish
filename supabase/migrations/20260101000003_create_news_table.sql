-- News articles from Alpaca. One article can mention multiple tickers,
-- so we use a junction table to keep the relationship clean.

create table news_articles (
  id            bigint        primary key,  -- Alpaca's article ID, stable across fetches
  headline      text          not null,
  summary       text,
  author        text,
  source        text,
  url           text,
  created_at    timestamptz   not null,     -- when Alpaca published it
  updated_at    timestamptz   not null,     -- when Alpaca last modified it
  content       text,                       -- full article HTML when available
  image_url     text                        -- primary image, if any
);

-- Junction: which tickers does each article mention?
create table news_article_tickers (
  article_id bigint not null references news_articles(id) on delete cascade,
  ticker     text   not null,
  primary key (article_id, ticker)
);

-- Indexes for the two query patterns the frontend will use:
-- 1. "Latest news for ticker X"
create index news_article_tickers_ticker_idx
  on news_article_tickers (ticker);

-- 2. "All news in a date range, joined to tickers"
create index news_articles_created_at_idx
  on news_articles (created_at desc);

-- Track the latest `updated_at` we've ingested per ticker, so the recurring
-- fetch only pulls new/modified articles. Single-row-per-ticker state table.
create table news_ingest_state (
  ticker         text        primary key,
  last_updated   timestamptz not null,
  last_fetched   timestamptz not null default now()
);

-- RLS: public can read articles + junction; only service role writes.
-- news_ingest_state: no read policy for anon (internal bookkeeping).
alter table news_articles enable row level security;
alter table news_article_tickers enable row level security;
alter table news_ingest_state enable row level security;

create policy "Allow public read" on news_articles for select using (true);
create policy "Allow public read" on news_article_tickers for select using (true);

grant select on news_articles to anon, authenticated, service_role;
grant select on news_article_tickers to anon, authenticated, service_role;
grant all on news_articles to service_role;
grant all on news_article_tickers to service_role;
grant all on news_ingest_state to service_role;
