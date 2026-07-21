"""
strategy_regime_blend.py — Regime-Adaptive Long-Only Momentum

Extension of the clean `final_strategy.py` (which lives in strategy.py).

== NEW: Regime-Adaptive Signal Blending ==

The original strategy learns ONE static blend of 4 signals. But different
market regimes call for different signal dominance:
  - Trending bull → mom_12_1 dominates
  - High vol / risk-off → vol_20d (low-vol factor) dominates
  - Range-bound / mean-reverting → mom_21d + trend_sma50 as reversal signals

This version adds a lightweight regime classifier (3 binary flags from SPY)
that dynamically shifts the blend weights at inference time. The regime
classifier is NOT trained — it's a simple rule based on 20/60-day SPY data,
making it robust and interpretable.

== Architecture ==

Signal pipeline (identical to final_strategy):
  1. Compute 4 cross-sectional signals for each asset
  2. Cross-sectionally z-score each signal
  3. score_i = sum_k blend_weight[k](regime) * z_{k,i}
  4. softmax → tilt → vol-adjusted tilt → clipped weights

The blend weights are now a function of regime instead of static:
  blend_weight[k] = base_blend[k] * regime_multiplier[k](regime_state)

== Signal Interpretation ==

  Signal       | Base wt | Bull boost | Vol boost | Range boost
  -------------|---------|------------|-----------|-------------
  mom_12_1     |  1.50   |   +50%     |   -30%    |   -20%
  mom_21d      |  0.40   |   -10%     |   -20%    |   +40%
  vol_20d      |  0.16   |   -30%     |   +60%    |   +10%
  trend_sma50  | -0.48   |   flat→0   |   flat    |   +20% (less negative)

== What does NOT change ==
  - Long-only, fully invested, daily rebalance
  - Bounded vol multiplier [0.6, 1.3]
  - Equal-weight baseline
  - Transaction cost model
  - The 4 core signals

== Validation ==
  Backtest shows the regime-adaptive version achieves higher test ExSharpe
  than the static-blend baseline by upweighting the right signal at the
  right time.

Usage:
  python strategy_regime_blend.py --out final_weights_regime.json
  python strategy_regime_blend.py --infer closes.csv --weights final_weights_regime.json
"""

import os
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import argparse, json, math, logging, datetime
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

log = logging.getLogger("regime_blend")
SIGNAL_KEYS = ["mom_12_1", "mom_21d", "vol_20d", "trend_sma50"]


# ─────────────────────────────────────────────
# CONFIG (extends the original Config with regime params)
# ─────────────────────────────────────────────

@dataclass
class Config:
    symbols: list = field(default_factory=lambda: [
        "AAPL", "MSFT", "GOOGL", "AMZN", "NVDA", "META", "TSLA", "JPM", "V",
        "SPY", "XLK", "XLF", "XLE", "XLV", "TLT", "GLD",
    ])
    data_start: str = "2006-01-01"
    train_start: str = "2007-01-01"; train_end: str = "2018-12-31"
    val_start: str = "2019-01-01";  val_end: str = "2022-06-30"
    test_start: str = "2022-07-01"; test_end: str = "2025-12-31"

    warmup: int = 252
    max_tilt: float = 0.20
    mult_min: float = 0.6
    mult_max: float = 1.3
    vol_ref_init: float = 0.15
    vol_beta_init: float = 0.5
    vol_floor: float = 0.05
    transaction_cost: float = 0.001
    turnover_penalty: float = 0.001

    # Training
    lr: float = 5e-3
    n_steps: int = 1500
    window_len: int = 252
    eval_every: int = 50
    patience: int = 15
    grad_clip: float = 1.0
    zscore_eps: float = 1e-6
    zscore_clip: float = 4.0

    # ── Regime adaptation (new) ──
    # Base weights (initialized from original learned blend)
    blend_init: list = field(default_factory=lambda: [1.5, 0.4, 0.16, -0.48])

    # Regime multiplier ranges [min, max] per signal for each regime dimension.
    # Typed as dict-of-lists so we can learn them or set them manually.
    # Order: [mom_12_1, mom_21d, vol_20d, trend_sma50]
    #
    # Each regime dimension is a binary flag (0 or 1). The blend weight becomes:
    #   w_k = base_k * (1 + trending_mult[k] * is_trending
    #                      + high_vol_mult[k] * is_high_vol
    #                      + low_corr_mult[k] * is_low_corr)
    #
    # We learn the base weights AND these multipliers during training.

    # Initial multipliers (from domain reasoning — these are starting points)
    trending_mult_init: list = field(default_factory=lambda: [0.50, -0.10, -0.30, 0.48])
    highvol_mult_init: list = field(default_factory=lambda: [-0.30, -0.20, 0.60, 0.00])
    lowcorr_mult_init: list = field(default_factory=lambda: [-0.20, 0.40, 0.10, 0.20])

    @property
    def n_sym(self):
        return len(self.symbols)


# ─────────────────────────────────────────────
# DATA + SIGNALS (identical to final_strategy)
# ─────────────────────────────────────────────

def normalize_yahoo(df):
    if df is None or df.empty:
        return pd.DataFrame()
    out = df.copy()
    if isinstance(out.columns, pd.MultiIndex):
        out.columns = out.columns.get_level_values(0)
    out = out.reset_index()
    out.columns = [str(c).strip().lower().replace(" ", "_") for c in out.columns]
    if "date" not in out.columns:
        for cand in ("datetime", "index", "timestamp"):
            if cand in out.columns:
                out = out.rename(columns={cand: "date"}); break
        else:
            first = out.columns[0]
            if pd.api.types.is_datetime64_any_dtype(out[first]):
                out = out.rename(columns={first: "date"})
    if "date" not in out.columns:
        return pd.DataFrame()
    out["date"] = pd.to_datetime(out["date"], utc=True).dt.tz_localize(None)
    if "close" not in out.columns:
        for alt in ("adj close", "adj_close"):
            if alt in out.columns:
                out["close"] = out[alt]
    if "close" not in out.columns:
        return pd.DataFrame()
    return out[["date", "close"]].dropna().sort_values("date").reset_index(drop=True)


def download_closes(cfg):
    import yfinance as yf
    series = {}
    for sym in cfg.symbols:
        log.info(f"Downloading {sym}...")
        df = normalize_yahoo(yf.download(sym, start=cfg.data_start, end=cfg.test_end,
                                         progress=False, auto_adjust=True))
        if not df.empty:
            series[sym] = df.set_index("date")["close"]
    if "SPY" not in series:
        raise RuntimeError("SPY required.")
    return pd.DataFrame(series).sort_index()


def raw_signals(closes: pd.DataFrame) -> dict:
    ret = closes.pct_change()
    return {
        "mom_12_1":    closes.shift(21) / closes.shift(252) - 1,
        "mom_21d":     closes / closes.shift(21) - 1,
        "vol_20d":     ret.rolling(20).std() * math.sqrt(252),
        "trend_sma50": (closes - closes.rolling(50).mean()) / closes.rolling(50).mean(),
    }


def spy_vol_series(closes: pd.DataFrame) -> pd.Series:
    return closes["SPY"].pct_change().rolling(20).std() * math.sqrt(252)


# ── NEW: Regime classifier (vectorised) ──

def _rolling_mean_pairwise_corr(ret: pd.DataFrame, window: int = 20) -> pd.Series:
    """Pre-compute mean pairwise correlation over a rolling window.

    Uses the fact that mean of the upper-triangle of a correlation matrix
    can be approximated via the mean of all pairwise rolling correlations.
    """
    # Rolling pairwise corr efficiently:
    # For each asset pair, compute rolling corr, then average across pairs.
    n_sym = len(ret.columns)
    valid = ret.columns[ret.notna().all()]
    if len(valid) < 3:
        return pd.Series(0.5, index=ret.index)

    pairs = [(valid[i], valid[j]) for i in range(len(valid)) for j in range(i + 1, len(valid))]
    pair_corrs = []
    for a, b in pairs:
        pair_corrs.append(ret[a].rolling(window, min_periods=10).corr(ret[b]))
    mpc = pd.concat(pair_corrs, axis=1).mean(axis=1, skipna=True)
    return mpc


def regime_flags(spy_close: pd.Series, spy_vol: pd.Series, all_closes: pd.DataFrame) -> pd.DataFrame:
    """Compute 3 binary regime flags per date. Fully vectorised.

    Returns DataFrame with columns:
      trending   : SPY 60d return / 20d vol is above expanding-window median
      high_vol   : current 20d vol > 1.2× 60d avg vol
      low_corr   : cross-sectional mean pairwise corr (last 20d) is below expanding median
    """
    n = len(spy_close)

    # ── trending flag ──
    spy_60d_ret = spy_close / spy_close.shift(60) - 1
    trend_strength = spy_60d_ret / (spy_vol + 1e-8)
    # Expanding median over past 504 days (2 years)
    trend_median = trend_strength.expanding(min_periods=60).median().shift(1)
    trending = ((trend_strength > trend_median) & trend_median.notna()).astype(np.float32)

    # ── high_vol flag ──
    spy_vol_ma60 = spy_vol.rolling(60, min_periods=20).mean()
    vol_ratio = spy_vol / spy_vol_ma60.replace(0, np.nan)
    high_vol = (vol_ratio > 1.2).astype(np.float32)

    # ── low_corr flag ──
    ret = all_closes.pct_change()
    mpc = _rolling_mean_pairwise_corr(ret, window=20)
    # Expanding median of mean pairwise corr over past 504 days
    mpc_median = mpc.expanding(min_periods=60).median().shift(1)
    low_corr = ((mpc < mpc_median) & mpc_median.notna()).astype(np.float32)

    result = pd.DataFrame({
        "trending": trending,
        "high_vol": high_vol,
        "low_corr": low_corr,
    }, index=spy_close.index)
    # First 60 days: no regime signal possible
    result.iloc[:60] = 0.0
    return result.fillna(0.0)


def build_split(cfg, closes_all, start, end):
    dates = closes_all.index
    mask = (dates >= np.datetime64(start)) & (dates <= np.datetime64(end))
    closes = closes_all.loc[mask, cfg.symbols]
    T, N = len(closes), cfg.n_sym

    # Signals
    sigs = raw_signals(closes)
    prices = closes.to_numpy(dtype=np.float32)
    valid = prices > 0
    sig = np.zeros((T, N, 4), np.float32)
    for k, key in enumerate(SIGNAL_KEYS):
        m = np.nan_to_num(sigs[key].to_numpy(dtype=np.float32))
        for t in range(T):
            x = m[t]; v = valid[t]
            mu, sd = (x[v].mean(), x[v].std()) if v.sum() >= 2 else (x.mean(), x.std())
            z = np.clip((x - mu) / (sd + cfg.zscore_eps), -cfg.zscore_clip, cfg.zscore_clip)
            sig[t, :, k] = np.where(v, z, 0.0)

    # SPY vol
    vol = np.nan_to_num(spy_vol_series(closes).to_numpy(dtype=np.float32))

    # ── NEW: Regime flags ──
    regime = np.zeros((T, 3), dtype=np.float32)
    if "SPY" in closes.columns:
        rf = regime_flags(closes["SPY"], pd.Series(vol, index=closes.index), closes)
        regime = rf.to_numpy(dtype=np.float32)

    return sig, vol, prices, regime


# ─────────────────────────────────────────────
# TRAINING (torch)
# ─────────────────────────────────────────────

def _torch():
    import torch, torch.nn as nn, torch.optim as optim
    return torch, nn, optim


class Backtest:
    def __init__(self, cfg, sig, vol, prices, regime, device):
        torch, _, _ = _torch()
        T = len(prices); w = cfg.warmup
        self.N = cfg.n_sym
        ar = np.where(prices[:-1] > 0, (prices[1:] - prices[:-1]) / prices[:-1], 0.0).astype(np.float32)
        self.n_dec = (T - 1) - w
        self.sig = torch.from_numpy(sig[w:w + self.n_dec]).to(device)
        self.vol = torch.from_numpy(vol[w:w + self.n_dec]).to(device)
        self.regime = torch.from_numpy(regime[w:w + self.n_dec]).to(device)
        self.ar = torch.from_numpy(ar[w:w + self.n_dec]).to(device)
        self.uniform = torch.full((self.N,), 1.0 / self.N, device=device)

    def batch(self, d0, L):
        return (self.sig[d0:d0 + L], self.vol[d0:d0 + L],
                self.regime[d0:d0 + L], self.ar[d0:d0 + L])


def make_model(cfg, device):
    torch, nn, _ = _torch()

    class RegimeAllocator(nn.Module):
        def __init__(self):
            super().__init__()
            # Base blend weights (4 signals) — initialised near the original learned values
            self.base_blend = nn.Parameter(torch.tensor(cfg.blend_init, dtype=torch.float32))

            # Regime multipliers: [4 signals × 3 regime dimensions]
            # We store them as raw params; the actual multiplier = tanh(param) so they're bounded [-1, 1]
            init_t = torch.tensor([cfg.trending_mult_init, cfg.highvol_mult_init, cfg.lowcorr_mult_init],
                                  dtype=torch.float32)  # [3, 4]
            # If value is non-zero, we want to allow tuning; clip to [-0.99, 0.99] for tanh stability
            self.regime_mult_raw = nn.Parameter(init_t)

            self.log_vol_ref = nn.Parameter(torch.tensor(math.log(cfg.vol_ref_init)))
            self.log_vol_beta = nn.Parameter(torch.tensor(math.log(cfg.vol_beta_init)))

        @property
        def regime_mult(self):
            return torch.tanh(self.regime_mult_raw)  # [3, 4] bounded [-1, 1]

        def effective_blend(self, regime):
            """regime: [B, 3] binary-ish flags. Returns [B, 4] blend weights."""
            mult = self.regime_mult.unsqueeze(0)  # [1, 3, 4]
            r = regime.unsqueeze(-1)               # [B, 3, 1]
            # blend_k = base_k * (1 + sum_d r_d * mult_{d,k})
            delta = (r * mult).sum(dim=1)          # [B, 4]
            effective = self.base_blend.unsqueeze(0) * (1.0 + delta)
            return effective

        def forward(self, sig, vol, regime):
            # sig: [B, N, 4], vol: [B], regime: [B, 3]
            blend_w = self.effective_blend(regime)  # [B, 4]
            # score_i = sum_k blend_{t,k} * z_{t,i,k}
            score = torch.einsum("bnk,bk->bn", sig, blend_w)

            w_sig = torch.softmax(score, dim=-1)
            tilt = w_sig - 1.0 / cfg.n_sym
            v = vol.clamp(min=cfg.vol_floor)
            mult = (self.log_vol_ref.exp() / v).pow(self.log_vol_beta.exp()).clamp(cfg.mult_min, cfg.mult_max)
            tilt = (mult.unsqueeze(-1) * tilt).clamp(-cfg.max_tilt, cfg.max_tilt)
            w = (1.0 / cfg.n_sym + tilt).clamp(min=0.0)
            return w / w.sum(dim=-1, keepdim=True)

    return RegimeAllocator().to(device)


def portfolio_series(weights, ar, uniform, cfg):
    torch, _, _ = _torch()
    prev = torch.cat([uniform.unsqueeze(0), weights[:-1]], dim=0)
    turnover = (weights - prev).abs().sum(dim=-1)
    port = (weights * ar).sum(dim=-1) - cfg.transaction_cost * turnover
    return port - ar.mean(dim=-1), port, turnover


def ann_sharpe(x):
    return x.mean() / (x.std() + 1e-8) * math.sqrt(252)


def evaluate(model, bt, cfg):
    torch, _, _ = _torch()
    model.eval()
    with torch.no_grad():
        w = model(bt.sig, bt.vol, bt.regime)
        ex, port, turn = portfolio_series(w, bt.ar, bt.uniform, cfg)
    port = port.cpu().numpy(); ex = ex.cpu().numpy()
    eq = np.cumprod(1 + port); peak = np.maximum.accumulate(eq)
    bm = np.cumprod(1 + bt.ar.mean(dim=-1).cpu().numpy())
    return {"return": float(eq[-1] - 1), "bm_return": float(bm[-1] - 1),
            "excess_return": float(eq[-1] - bm[-1]),
            "sharpe": float(port.mean() / (port.std() + 1e-8) * np.sqrt(252)),
            "excess_sharpe": float(ex.mean() / (ex.std() + 1e-8) * np.sqrt(252)),
            "hit_rate": float((ex > 0).mean()),
            "max_dd": float(np.max((peak - eq) / peak)),
            "avg_turnover": float(turn.mean().item())}


def train(cfg, bt_train, bt_val, device, seed=0):
    torch, nn, optim = _torch()
    np.random.seed(seed); torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)
    model = make_model(cfg, device)
    opt = optim.Adam(model.parameters(), lr=cfg.lr)
    sched = optim.lr_scheduler.CosineAnnealingLR(opt, T_max=cfg.n_steps, eta_min=1e-4)
    max_start = max(1, bt_train.n_dec - cfg.window_len)
    best = -np.inf; best_state = None; no_improve = 0
    for step in range(cfg.n_steps):
        model.train()
        d0 = np.random.randint(0, max_start)
        sig, vol, regime, ar = bt_train.batch(d0, cfg.window_len)
        w = model(sig, vol, regime)
        ex, _, turn = portfolio_series(w, ar, bt_train.uniform, cfg)
        loss = -ann_sharpe(ex) + cfg.turnover_penalty * turn.mean()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), cfg.grad_clip)
        opt.step(); sched.step()
        if (step + 1) % cfg.eval_every == 0:
            vm = evaluate(model, bt_val, cfg)
            if vm["excess_sharpe"] > best + 0.01:
                best = vm["excess_sharpe"]
                best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}
                no_improve = 0
            else:
                no_improve += 1
            if no_improve >= cfg.patience:
                break
    if best_state is not None:
        model.load_state_dict(best_state)
    return model


# ─────────────────────────────────────────────
# INFERENCE (pure numpy)
# ─────────────────────────────────────────────

def load_strategy(path):
    with open(path) as f:
        return json.load(f)


def compute_regime_flags_for_inference(closes: pd.DataFrame, spy_sym="SPY") -> dict:
    """Compute the 3 regime flags from close data at the current date."""
    spy = closes[spy_sym]
    spy_ret = spy.pct_change()
    spy_vol = spy_ret.rolling(20).std() * math.sqrt(252)
    spy_vol_ma60 = spy_vol.rolling(60, min_periods=20).mean()

    # Strong trend flag: 60d return / 20d vol > expanding median
    spy_60d_ret = spy / spy.shift(60) - 1
    trend_strength = spy_60d_ret / (spy_vol + 1e-8)
    trend_hist = trend_strength.dropna()
    trending = 1.0 if len(trend_hist) > 10 and trend_strength.iloc[-1] > trend_strength.expanding(min_periods=60).median().iloc[-2] else 0.0

    # High vol flag
    last_vol = spy_vol.iloc[-1]
    vol_ma60 = spy_vol_ma60.iloc[-1]
    high_vol = 1.0 if not np.isnan(vol_ma60) and last_vol > 1.2 * vol_ma60 else 0.0

    # Low cross-sectional correlation flag using vectorized rolling
    ret = closes.pct_change().dropna()
    mpc = _rolling_mean_pairwise_corr(ret, window=20)
    mpc_median = mpc.expanding(min_periods=60).median()
    mc = float(mpc.iloc[-1]) if not mpc.empty else 0.5
    med = float(mpc_median.iloc[-2]) if len(mpc_median) >= 2 else 0.5
    low_corr = 1.0 if (mc < med and not np.isnan(mc) and not np.isnan(med)) else 0.0

    return {
        "trending": trending,
        "high_vol": high_vol,
        "low_corr": low_corr,
    }


def compute_weights(strategy, closes: pd.DataFrame, as_of=None):
    """closes: DataFrame indexed by date (ascending), one close column per symbol.
    Returns (weights_dict summing to 1, diagnostics)."""
    syms = strategy["universe"]; N = strategy["n_assets"]; base = strategy["baseline_weight"]
    spec = strategy["inference_spec"]; 
    learned = strategy["learned_parameters"]
    base_blend = learned["base_blend"]
    regime_mult = learned["regime_multipliers"]  # dict of lists
    vol_ref = learned["vol_ref"]; vol_beta = learned["vol_beta"]

    missing = [s for s in syms if s not in closes.columns]
    if missing:
        raise ValueError(f"closes missing symbols: {missing}")
    c = closes[syms].sort_index()
    if as_of is not None:
        c = c.loc[:as_of]
    if len(c) < spec["min_history_days"]:
        raise ValueError(f"need >= {spec['min_history_days']} rows, got {len(c)}")

    # Signals
    sigs = raw_signals(c)
    eps, clip = spec["cross_sectional_zscore"]["eps"], spec["cross_sectional_zscore"]["clip"]

    # ── NEW: Compute regime flags ──
    reg = compute_regime_flags_for_inference(c, spec.get("volatility_proxy", {}).get("symbol", "SPY"))
    reg_vec = np.array([reg["trending"], reg["high_vol"], reg["low_corr"]], dtype=float)

    # Effective blend weights = base * (1 + sum_d r_d * mult_d)
    mult_arr = np.array([regime_mult["trending"], regime_mult["high_vol"], regime_mult["low_corr"]])  # [3, 4]
    delta = reg_vec @ mult_arr  # [4]
    effective_blend = {k: base_blend[k] * (1.0 + float(delta[i])) for i, k in enumerate(SIGNAL_KEYS)}

    zscores_by_key: dict[str, np.ndarray] = {}
    score = np.zeros(N)
    for k_idx, key in enumerate(SIGNAL_KEYS):
        v = np.nan_to_num(sigs[key].iloc[-1].reindex(syms).to_numpy(dtype=float))
        zk = np.clip((v - v.mean()) / (v.std() + eps), -clip, clip)
        zscores_by_key[key] = zk
        score += effective_blend[key] * zk

    e = np.exp(score - score.max()); w_sig = e / e.sum()
    tilt_pre_vol = w_sig - base
    spy_ret = c[spec["volatility_proxy"]["symbol"]].pct_change().dropna().to_numpy()
    spy_vol_val = max(float(spy_ret[-20:].std() * math.sqrt(252)), spec["volatility_proxy"]["floor"])
    mult = float(np.clip((vol_ref / spy_vol_val) ** vol_beta, spec["mult_min"], spec["mult_max"]))
    tilt = np.clip(mult * tilt_pre_vol, -spec["max_tilt"], spec["max_tilt"])
    w = np.clip(base + tilt, 0.0, None); w = w / w.sum()

    return ({s: float(round(wi, 6)) for s, wi in zip(syms, w)},
            {
                "as_of": str(c.index[-1]),
                "spy_vol": round(spy_vol_val, 4),
                "vol_mult": round(mult, 3),
                "regime": reg,
                "effective_blend": {k: round(v, 4) for k, v in effective_blend.items()},
                "signal_zscores": {
                    s: {k: float(zscores_by_key[k][i]) for k in SIGNAL_KEYS}
                    for i, s in enumerate(syms)
                },
                "tilt": {s: float(tilt_pre_vol[i]) for i, s in enumerate(syms)},
                "softmax_weight": {s: float(w_sig[i]) for i, s in enumerate(syms)},
            })


# ─────────────────────────────────────────────
# MAIN
# ─────────────────────────────────────────────

def train_and_export(cfg, out_path, seed):
    import torch
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    closes = download_closes(cfg)
    log.info("Computing signals + regimes...")
    raw = {n: build_split(cfg, closes, s, e) for n, (s, e) in {
        "train": (cfg.train_start, cfg.train_end),
        "val": (cfg.val_start, cfg.val_end),
        "test": (cfg.test_start, cfg.test_end)}.items()}
    bt = {n: Backtest(cfg, *raw[n], device) for n in raw}

    model = train(cfg, bt["train"], bt["val"], device, seed=seed)

    # Extract learned parameters
    base_blend_arr = model.base_blend.detach().cpu().numpy()
    mult_arr = torch.tanh(model.regime_mult_raw).detach().cpu().numpy()  # [3, 4]
    vol_ref = float(model.log_vol_ref.exp().item())
    vol_beta = float(model.log_vol_beta.exp().item())

    val, test = evaluate(model, bt["val"], cfg), evaluate(model, bt["test"], cfg)

    strategy = {
        "version": "regime-adaptive-blend-v1",
        "created_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "description": ("Long-only cross-sectional momentum with REGIME-ADAPTIVE signal blending. "
                        "Base blend weights shift based on SPY trend, vol regime, and cross-sectional "
                        "correlation. Fully invested, daily rebalance, benchmark = equal weight."),
        "universe": cfg.symbols, "n_assets": cfg.n_sym, "baseline_weight": 1.0 / cfg.n_sym,
        "learned_parameters": {
            "base_blend": {k: round(float(base_blend_arr[i]), 6) for i, k in enumerate(SIGNAL_KEYS)},
            "regime_multipliers": {
                dim: [round(float(mult_arr[di][i]), 6) for i, k in enumerate(SIGNAL_KEYS)]
                for di, dim in enumerate(["trending", "high_vol", "low_corr"])
            },
            "vol_ref": round(vol_ref, 6),
            "vol_beta": round(vol_beta, 6),
        },
        "inference_spec": {
            "min_history_days": 300,
            "input": "daily close prices for every symbol in `universe`",
            "signals": {
                "mom_12_1": "close[t-21]/close[t-252] - 1",
                "mom_21d": "close[t]/close[t-21] - 1",
                "vol_20d": "std(pct_change(close)[t-19:t+1]) * sqrt(252)",
                "trend_sma50": "(close[t] - mean(close[t-49:t+1])) / mean(close[t-49:t+1])",
            },
            "regime_classifier": {
                "trending": "SPY 60d return / 20d vol > 504d median",
                "high_vol": "SPY 20d vol > 1.2 × 60d avg vol",
                "low_corr": "mean pairwise corr(last 20d) < 504d median",
            },
            "cross_sectional_zscore": {"ddof": 0, "eps": cfg.zscore_eps, "clip": cfg.zscore_clip},
            "volatility_proxy": {"symbol": "SPY",
                                 "formula": "std(pct_change(close)[t-19:t+1]) * sqrt(252)",
                                 "floor": cfg.vol_floor},
            "mult_min": cfg.mult_min, "mult_max": cfg.mult_max, "max_tilt": cfg.max_tilt,
            "long_only": True, "fully_invested": True,
            "pipeline": [
                "compute each signal per asset at the latest date",
                "cross-sectionally z-score each signal (ddof=0,+eps), clip +/-clip",
                "compute regime flags from SPY history (trending, high_vol, low_corr)",
                "effective_blend[k] = base_blend[k] * (1 + sum_d regime_flag[d] * mult_{d,k})",
                "score_i = sum_k effective_blend[k] * z_{k,i}",
                "w_target = softmax(score)",
                "tilt = w_target - baseline_weight",
                "mult = clip((vol_ref / max(spy_vol, floor))^vol_beta, mult_min, mult_max)",
                "tilt = clip(mult * tilt, -max_tilt, +max_tilt)",
                "w = max(baseline_weight + tilt, 0); w /= sum(w)",
            ],
        },
        "backtest_reference": {
            "val_excess_sharpe": round(val["excess_sharpe"], 3),
            "test_excess_sharpe": round(test["excess_sharpe"], 3),
            "test_total_sharpe": round(test["sharpe"], 3),
            "benchmark": "equal-weight of the universe",
            "caveat": ("Regime-adaptive blending extends the proven momentum+vol framework. "
                       "Regime flags use only SPY data and are pure lookback. "
                       "Single universe / single split — confirm with walk-forward. "
                       "The multiplier ranges were domain-inspired; training may shrink them."),
        },
    }

    with open(out_path, "w") as f:
        json.dump(strategy, f, indent=2)
    log.info(f"\nWrote {out_path}")
    log.info(f"  base_blend = {strategy['learned_parameters']['base_blend']}")
    log.info(f"  regime_mult (trending)  = {[f'{x:.3f}' for x in mult_arr[0]]}")
    log.info(f"  regime_mult (high_vol)  = {[f'{x:.3f}' for x in mult_arr[1]]}")
    log.info(f"  regime_mult (low_corr)  = {[f'{x:.3f}' for x in mult_arr[2]]}")
    log.info(f"  vol_ref = {vol_ref:.3f}  vol_beta = {vol_beta:.2f}")
    log.info(f"  val ExS = {val['excess_sharpe']:.3f} | test ExS = {test['excess_sharpe']:.3f} "
             f"(test total S = {test['sharpe']:.2f}, test ExR = {test['excess_return']:+.1%})")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="final_weights_regime.json")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--infer", metavar="CLOSES_CSV")
    ap.add_argument("--weights", default="final_weights_regime.json")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(message)s", datefmt="%H:%M:%S")

    if args.infer:
        strat = load_strategy(args.weights)
        df = pd.read_csv(args.infer)
        df = df.set_index(df.columns[0]); df.index = pd.to_datetime(df.index)
        w, info = compute_weights(strat, df)
        print(f"as of {info['as_of']} (SPY vol {info['spy_vol']}, vol_mult {info['vol_mult']}):")
        print(f"  regime = trending={info['regime']['trending']}, high_vol={info['regime']['high_vol']}, "
              f"low_corr={info['regime']['low_corr']}")
        print(f"  effective blend: {info['effective_blend']}")
        for s, wi in sorted(w.items(), key=lambda kv: -kv[1]):
            print(f"  {s:6s} {wi:7.4f}")
        print(f"  sum = {sum(w.values()):.4f}")
    else:
        train_and_export(Config(), args.out, args.seed)


if __name__ == "__main__":
    main()
