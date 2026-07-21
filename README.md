# bigFish

An end-to-end AI trading system: two independent allocation strategies (a production
momentum model and a research reinforcement-learning agent), a Modal-hosted inference
API, a Supabase backend that runs the daily pipeline and paper-trades via Alpaca, and a
Next.js frontend that visualizes it all.

For infrastructure setup (Supabase, Alpaca, Modal, cron schedules) see **[SETUP.md](SETUP.md)**.
This file explains *what the system does* and *how the code is organized* — start here.

## Contents

- [How it fits together](#how-it-fits-together)
- [Repo layout](#repo-layout)
- [The two strategies](#the-two-strategies)
  - [1. Production: momentum + volatility overlay (`strategy.py`)](#1-production-momentum--volatility-overlay-strategypy)
  - [2. Research: single-agent cross-sectional PPO (`rl/`)](#2-research-single-agent-cross-sectional-ppo-rl)
  - [Legacy / superseded approaches (`prev/`)](#legacy--superseded-approaches-prev)
- [Daily production pipeline](#daily-production-pipeline)
- [Frontend](#frontend)
- [Running things locally](#running-things-locally)
- [Secrets](#secrets)

## How it fits together

```
                 ┌─────────────────────┐
                 │   src/strategy.py    │  trained offline (gradient descent
                 │  (momentum + vol)    │  on a differentiable backtest)
                 └──────────┬───────────┘
                             │ final_weights.json
                             ▼
                 ┌─────────────────────┐
                 │       api.py         │  Modal app — loads the weights,
                 │  (Modal deployment)  │  serves POST /web_predict
                 └──────────┬───────────┘
                             │ HTTP (OHLCV in → weights out)
                             ▼
   ┌───────────────────────────────────────────────────────────┐
   │                  Supabase (Postgres + Edge Functions)      │
   │                                                             │
   │  candles_1day ──▶ run-ai-trading ──▶ ai_trading (table)     │
   │                         │ 15 min later                      │
   │                         ▼                                   │
   │              run-ai-llm-analysis (Claude Sonnet CIO overlay) │
   │                         │                                    │
   │                         ▼                                    │
   │              Alpaca paper orders + account/position snapshots│
   └───────────────────────────────────────────────────────────┘
                             │
                             ▼
                 ┌─────────────────────┐
                 │   frontend/ (Next.js) │  charts, portfolio, ticker pages
                 └─────────────────────┘
```

The RL agent in `src/rl/` is a **separate, not-yet-deployed** research track — it does not
feed `api.py` or the production pipeline. See [below](#2-research-single-agent-cross-sectional-ppo-rl).

## Repo layout

```
bigFish/
├── api.py                    # Modal inference API — serves src/strategy.py (PRODUCTION)
├── final_weights.json        # learned weights consumed by api.py
├── final_weights_regime.json # learned weights for the regime-blend variant (experimental)
├── SETUP.md                  # infra setup: Supabase, Alpaca, Modal, cron
│
├── src/
│   ├── strategy.py                 # production strategy: momentum + bounded-vol tilt
│   ├── strategy_regime_blend.py    # experimental variant: regime-adaptive signal blend
│   ├── walkforward_regime.py       # walk-forward validation harness for the regime blend
│   ├── config.py                   # loads repo-root .env.local; shared ModelConfig for prev/
│   ├── databento_download.py       # 1m OHLCV downloader (Databento) for RL/supervised experiments
│   │
│   ├── rl/                         # RESEARCH: single-agent cross-sectional PPO (not deployed)
│   │   ├── ai_trading_system.py    # v9 model: features, env, PPO agent, trainer
│   │   └── train.py                # `python train.py` — trains + prints val/test metrics
│   │
│   └── prev/                       # legacy / superseded approaches, kept for reference
│       ├── trading_agent.py            # Phase 1: rule-based signal agent + Alpaca execution
│       ├── backtester.py               # Phase 1/2 backtesting engine
│       ├── risk_management.py          # Phase 2: Kelly sizing, regime detection, trailing stops
│       ├── model_supervised.py         # experimental supervised transformer (not used by PPO)
│       ├── supervised_loss.py          # losses for model_supervised.py
│       ├── eval_ensemble_v8.py         # ARCHIVED — evaluator for the pre-v9 multi-agent ensemble
│       └── metrics_ensemble_v8.py      # ARCHIVED — metrics helper used only by the file above
│
├── supabase/
│   ├── functions/             # Edge Functions (Deno) — see SETUP.md for each job's schedule
│   │   ├── fetch-candles/, fetch-news/, run-analysis-cycle/   # market data ingestion
│   │   ├── analyze-technical/, analyze-sentiment/             # on-demand Haiku reports
│   │   ├── run-ai-trading/          # calls api.py, writes `ai_trading`
│   │   ├── run-ai-llm-analysis/     # Claude CIO overlay + Alpaca paper orders
│   │   ├── sync-alpaca-account-tick/, sync-order-fills/, retry-alpaca-orders/
│   └── migrations/            # SQL schema + pg_cron schedules, one file per change
│
├── frontend/                  # Next.js app (charts, portfolio, ticker detail pages)
│
├── scripts/                   # Node/Deno historical backfill scripts (candles, news)
│
├── data/, checkpoints/, models/   # local-only artifacts (gitignored)
└── .env.local                 # local secrets (gitignored, never committed)
```

## The two strategies

Both strategies target the same 16-symbol universe:

```
AAPL, MSFT, GOOGL, AMZN, NVDA, META, TSLA, JPM, V,   # single names
SPY, XLK, XLF, XLE, XLV, TLT, GLD                    # broad / sector / macro ETFs
```

### 1. Production: momentum + volatility overlay (`strategy.py`)

**This is what's live.** `api.py` deploys it to Modal; `run-ai-trading` calls it every
trading morning.

- **Signal**: 4 cross-sectional signals per asset (12-1 momentum, 21d momentum, 20d
  volatility, distance from 50d SMA), z-scored across the universe each day.
- **Model**: a *6-number* model — a learned 4-signal blend plus `vol_ref`/`vol_beta` for a
  bounded volatility multiplier. Trained by gradient descent directly on a differentiable
  backtest (maximize excess Sharpe net of transaction cost), not a neural network and not
  RL — closer to a learned linear scoring rule.
- **Portfolio construction**: `score → softmax → tilt vs. equal-weight → scale by bounded
  vol multiplier ([0.6, 1.3]) → clip to ±20% tilt → normalize`. Long-only, fully invested,
  daily rebalance.
- **Why this shape**: per the module docstring, bigger models, long-short legs, and extra
  price-derived features were all tried and rejected (no incremental signal, or the short
  leg lost money in an uptrend). What survived is intentionally simple.
- **Train**: `cd src && python strategy.py --out final_weights.json`
- **Serve** (no torch needed): `from strategy import load_strategy, compute_weights`

`strategy_regime_blend.py` + `walkforward_regime.py` are an **experimental extension**:
the same pipeline, but the signal blend shifts based on 3 SPY-derived regime flags
(trending / high-vol / low cross-sectional correlation) instead of staying static. Not
yet wired into `api.py` — evaluate with `walkforward_regime.py` before promoting it.

### 2. Research: single-agent cross-sectional PPO (`rl/`)

**Not deployed.** This is an actual reinforcement-learning agent, developed independently
of the production strategy, currently at v9 (`src/rl/ai_trading_system.py`).

- **Features**: 10 per-asset features (short-term reversal, 1m/12-1 momentum, 20d vol,
  distance from SMA20/50, RSI, volume ratio, vol-of-vol), cross-sectionally z-scored per
  day — plus 14 global/regime features (SPY vol, cross-sectional correlation, breadth,
  portfolio state).
- **Model**: shared-weight LSTM per asset → sector embedding → small transformer over
  assets (with a CLS token) → shared scoring head → zero-sum tilts via softmax. No
  per-asset identity embedding, so the policy can't memorize a fixed ranking — it has to
  score assets on their current relative features.
- **Reward**: a single Differential Sharpe Ratio reward on **net-of-cost excess return**
  (no learned reward combiner, no multi-agent ensemble — that was v7/v8's approach; v9
  deliberately dropped it, see docstring in `ai_trading_system.py`).
- **Training**: PPO with GAE, entropy annealing, a no-trade band, and turnover cost baked
  into the reward.
- **Train**: `cd src/rl && python train.py --save_prefix v9 --seed 42`. Training itself
  prints val/test Sharpe, excess-Sharpe, hit rate, drawdown, and turnover every
  `eval_every` episodes and saves the best-val checkpoint as `v9_best.pt` in the current
  directory.
- **No standalone eval script for v9.** The pre-v9 ensemble had a separate `eval.py` for
  post-hoc checkpoint comparison; v9's `Trainer.train()` reports val/test metrics inline
  instead. The old `eval.py`/`metrics.py` pair is archived under `src/prev/` (see below) —
  it targets an ensemble API that v9 replaced and will not run against `rl/ai_trading_system.py`.
- **Status vs. production**: earlier ensemble versions (v7/v8) did not clear a live-trading
  bar (see commit history: "switch to a simpler strategy"), which is why `strategy.py`
  runs in production today. v9 is a from-scratch simplification meant to address that; it
  has not yet been walk-forward validated or promoted to `api.py`.

## Daily production pipeline

See [SETUP.md](SETUP.md) for full setup/deploy instructions. Summary of the automated
weekday schedule (all times UTC):

1. **Market data ingestion** — `run-analysis-cycle` chains `fetch-news` + `fetch-candles`
   every 15 minutes; hourly cron refreshes the `candles_1hour/4hour/1day/1week`
   materialized views.
2. **13:00 — `run-ai-trading`** pulls 450 calendar days of `candles_1day` per active
   ticker, posts OHLCV to the Modal endpoint (`api.py` → `strategy.py`), upserts one row
   per ticker into `ai_trading`.
3. **13:15 — `run-ai-llm-analysis`** loads today's `ai_trading` rows, calls Claude Sonnet
   (with optional web search) for a qualitative CIO overlay, computes tilt-preserving
   final weights into `ai_trading_llm`, then reconciles Alpaca paper positions against
   target weights and submits orders (`ai_trading_orders`). Also snapshots the Alpaca
   account/positions.
4. **13:45 — `sync-order-fills`** reconciles submitted orders against fills.
5. **Every ~2 min — `sync-alpaca-account-tick`** samples equity for the frontend's
   intraday portfolio chart.

## Frontend

`frontend/` is a Next.js app (App Router) that reads directly from Supabase:

- `app/(main)/` — dashboard (chart + portfolio hero) and `ticker/[symbol]` detail pages.
- `components/charts/` — the lightweight-charts-based candlestick chart, `components/dashboard/`, `components/ticker/` — supporting panels (news, technical/sentiment reports).
- `lib/` — Supabase client, data adapters, portfolio math shared with the pages above.

Run it with `cd frontend && npm install && npm run dev` after setting the
`NEXT_PUBLIC_*` variables described in [SETUP.md](SETUP.md#9-frontend-environment).

## Running things locally

| Task | Command |
|---|---|
| Train/export production strategy | `cd src && python strategy.py --out final_weights.json` |
| Run production strategy inference on a CSV | `cd src && python strategy.py --infer closes.csv --weights final_weights.json` |
| Train/export regime-blend variant | `cd src && python strategy_regime_blend.py --out final_weights_regime.json` |
| Walk-forward validate the regime blend | `cd src && python walkforward_regime.py` |
| Train the RL agent (research) | `cd src/rl && python train.py --save_prefix v9` |
| Deploy the Modal inference API | `modal deploy api.py` (see [SETUP.md](SETUP.md#daily-ai-trading-inference-modal-ensemble)) |
| Historical candle backfill | `npm run backfill -- TICKER` |
| Historical news backfill | `npm run backfill-news -- TICKER 730` |

Python dependencies aren't pinned to a single requirements file yet — `strategy.py` needs
`numpy pandas` (+ `torch yfinance` for training), and `src/rl/` additionally needs
`torch gymnasium ta yfinance tqdm scipy`.

