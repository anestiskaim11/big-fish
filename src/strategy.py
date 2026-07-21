"""
final_strategy.py — the clean, final long-only strategy.

Distilled from a long sequence of experiments. What survived every test:
  - cross-sectional MOMENTUM (12-1 and 21d) is the only durable signal on this
    universe; it carries the whole edge.
  - a BOUNDED volatility multiplier (scales the active tilt up in calm regimes,
    down in turbulent ones, within [mult_min, mult_max]) is the one risk
    addition that genuinely helped — it cannot collapse the book.
What did NOT survive (and is therefore absent):
  - bigger / deep models (overfit; added nothing over a 1-line momentum rule)
  - long-short (short leg lost money on mega-caps in an uptrend)
  - extra price-derived features incl. risk features (residual-IR ~ 0; they just
    re-derive momentum/vol)

The model is 6 numbers: a 4-signal blend + vol_ref + vol_beta. Long-only,
fully invested, daily rebalance, benchmark = equal weight of the universe.

Train + save:        python final_strategy.py --out final_weights.json
Serve (no torch):    python final_strategy.py --infer closes.csv --weights final_weights.json
  or:  from final_strategy import load_strategy, compute_weights

Setup: pip install torch numpy pandas yfinance   (serving needs only numpy+pandas)
"""

import os
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import argparse, json, math, logging, datetime
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

log = logging.getLogger("final")
SIGNAL_KEYS = ["mom_12_1", "mom_21d", "vol_20d", "trend_sma50"]


# ─────────────────────────────────────────────
# CONFIG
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
    mult_min: float = 0.6          # bounded vol multiplier (cannot collapse book)
    mult_max: float = 1.3
    vol_ref_init: float = 0.15
    vol_beta_init: float = 0.5
    vol_floor: float = 0.05
    transaction_cost: float = 0.001
    turnover_penalty: float = 0.001

    lr: float = 5e-3
    n_steps: int = 1500
    window_len: int = 252
    eval_every: int = 50
    patience: int = 15
    grad_clip: float = 1.0
    zscore_eps: float = 1e-6
    zscore_clip: float = 4.0

    @property
    def n_sym(self):
        return len(self.symbols)


# ─────────────────────────────────────────────
# DATA + SIGNALS (shared by train and serve)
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


def build_split(cfg, closes_all, start, end):
    dates = closes_all.index
    mask = (dates >= np.datetime64(start)) & (dates <= np.datetime64(end))
    closes = closes_all.loc[mask, cfg.symbols]
    T, N = len(closes), cfg.n_sym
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
    vol = np.nan_to_num(spy_vol_series(closes).to_numpy(dtype=np.float32))
    return sig, vol, prices


# ─────────────────────────────────────────────
# TRAINING (torch)
# ─────────────────────────────────────────────

def _torch():
    import torch, torch.nn as nn, torch.optim as optim
    return torch, nn, optim


class Backtest:
    def __init__(self, cfg, sig, vol, prices, device):
        torch, _, _ = _torch()
        T = len(prices); w = cfg.warmup
        self.N = cfg.n_sym
        ar = np.where(prices[:-1] > 0, (prices[1:] - prices[:-1]) / prices[:-1], 0.0).astype(np.float32)
        self.n_dec = (T - 1) - w
        self.sig = torch.from_numpy(sig[w:w + self.n_dec]).to(device)
        self.vol = torch.from_numpy(vol[w:w + self.n_dec]).to(device)
        self.ar = torch.from_numpy(ar[w:w + self.n_dec]).to(device)
        self.uniform = torch.full((self.N,), 1.0 / self.N, device=device)

    def batch(self, d0, L):
        return self.sig[d0:d0 + L], self.vol[d0:d0 + L], self.ar[d0:d0 + L]


def make_model(cfg, device):
    torch, nn, _ = _torch()

    class Allocator(nn.Module):
        def __init__(self):
            super().__init__()
            init = torch.zeros(4); init[0] = 1.5
            self.blend = nn.Parameter(init)
            self.log_vol_ref = nn.Parameter(torch.tensor(math.log(cfg.vol_ref_init)))
            self.log_vol_beta = nn.Parameter(torch.tensor(math.log(cfg.vol_beta_init)))

        def forward(self, sig, vol):
            score = sig.matmul(self.blend)
            w_sig = torch.softmax(score, dim=-1)
            tilt = w_sig - 1.0 / cfg.n_sym
            v = vol.clamp(min=cfg.vol_floor)
            mult = (self.log_vol_ref.exp() / v).pow(self.log_vol_beta.exp()).clamp(cfg.mult_min, cfg.mult_max)
            tilt = (mult.unsqueeze(-1) * tilt).clamp(-cfg.max_tilt, cfg.max_tilt)
            w = (1.0 / cfg.n_sym + tilt).clamp(min=0.0)
            return w / w.sum(dim=-1, keepdim=True)

    return Allocator().to(device)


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
        w = model(bt.sig, bt.vol)
        ex, port, turn = portfolio_series(w, bt.ar, bt.uniform, cfg)
        mult_gross = w.abs().sum(dim=-1)
    port = port.cpu().numpy(); ex = ex.cpu().numpy()
    eq = np.cumprod(1 + port); peak = np.maximum.accumulate(eq)
    bm = np.cumprod(1 + bt.ar.mean(dim=-1).cpu().numpy())
    return {"return": float(eq[-1] - 1), "bm_return": float(bm[-1] - 1),
            "excess_return": float(eq[-1] - bm[-1]),
            "sharpe": float(port.mean() / (port.std() + 1e-8) * np.sqrt(252)),
            "excess_sharpe": float(ex.mean() / (ex.std() + 1e-8) * np.sqrt(252)),
            "hit_rate": float((ex > 0).mean()),
            "max_dd": float(np.max((peak - eq) / peak)),
            "avg_turnover": float(turn.mean().item()),
            "avg_invested": float(mult_gross.mean().item())}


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
        sig, vol, ar = bt_train.batch(d0, cfg.window_len)
        w = model(sig, vol)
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
# INFERENCE (pure numpy — the API path)
# ─────────────────────────────────────────────

def load_strategy(path):
    with open(path) as f:
        return json.load(f)


def compute_weights(strategy, closes: pd.DataFrame, as_of=None):
    """closes: DataFrame indexed by date (ascending), one close column per symbol.
    Returns (weights_dict summing to 1, diagnostics)."""
    syms = strategy["universe"]; N = strategy["n_assets"]; base = strategy["baseline_weight"]
    spec = strategy["inference_spec"]; blend = strategy["learned_parameters"]["blend"]
    vol_ref = strategy["learned_parameters"]["vol_ref"]; vol_beta = strategy["learned_parameters"]["vol_beta"]
    missing = [s for s in syms if s not in closes.columns]
    if missing:
        raise ValueError(f"closes missing symbols: {missing}")
    c = closes[syms].sort_index()
    if as_of is not None:
        c = c.loc[:as_of]
    if len(c) < spec["min_history_days"]:
        raise ValueError(f"need >= {spec['min_history_days']} rows, got {len(c)}")

    sigs = raw_signals(c)
    eps, clip = spec["cross_sectional_zscore"]["eps"], spec["cross_sectional_zscore"]["clip"]
    zscores_by_key: dict[str, np.ndarray] = {}
    score = np.zeros(N)
    for key in SIGNAL_KEYS:
        v = np.nan_to_num(sigs[key].iloc[-1].reindex(syms).to_numpy(dtype=float))
        zk = np.clip((v - v.mean()) / (v.std() + eps), -clip, clip)
        zscores_by_key[key] = zk
        score += blend[key] * zk

    e = np.exp(score - score.max()); w_sig = e / e.sum()
    tilt_pre_vol = w_sig - base
    spy_ret = c[spec["volatility_proxy"]["symbol"]].pct_change().dropna().to_numpy()
    spy_vol = max(float(spy_ret[-20:].std() * math.sqrt(252)), spec["volatility_proxy"]["floor"])
    mult = float(np.clip((vol_ref / spy_vol) ** vol_beta, spec["mult_min"], spec["mult_max"]))
    tilt = np.clip(mult * tilt_pre_vol, -spec["max_tilt"], spec["max_tilt"])
    w = np.clip(base + tilt, 0.0, None); w = w / w.sum()
    return ({s: float(round(wi, 6)) for s, wi in zip(syms, w)},
            {
                "as_of": str(c.index[-1]),
                "spy_vol": round(spy_vol, 4),
                "vol_mult": round(mult, 3),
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
    log.info("Computing signals...")
    raw = {n: build_split(cfg, closes, s, e) for n, (s, e) in {
        "train": (cfg.train_start, cfg.train_end),
        "val": (cfg.val_start, cfg.val_end),
        "test": (cfg.test_start, cfg.test_end)}.items()}
    bt = {n: Backtest(cfg, *raw[n], device) for n in raw}

    model = train(cfg, bt["train"], bt["val"], device, seed=seed)
    blend = {k: float(b) for k, b in zip(SIGNAL_KEYS, model.blend.detach().cpu().numpy())}
    vol_ref = float(model.log_vol_ref.exp().item()); vol_beta = float(model.log_vol_beta.exp().item())
    val, test = evaluate(model, bt["val"], cfg), evaluate(model, bt["test"], cfg)

    strategy = {
        "version": "final-longonly-momentum-volmanaged",
        "created_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "description": ("Long-only cross-sectional momentum tilt with bounded volatility management. "
                        "Fully invested over a fixed universe; daily rebalance; benchmark = equal weight."),
        "universe": cfg.symbols, "n_assets": cfg.n_sym, "baseline_weight": 1.0 / cfg.n_sym,
        "learned_parameters": {
            "blend": {k: round(v, 6) for k, v in blend.items()},
            "vol_ref": round(vol_ref, 6), "vol_beta": round(vol_beta, 6),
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
            "cross_sectional_zscore": {"ddof": 0, "eps": cfg.zscore_eps, "clip": cfg.zscore_clip},
            "volatility_proxy": {"symbol": "SPY",
                                 "formula": "std(pct_change(close)[t-19:t+1]) * sqrt(252)",
                                 "floor": cfg.vol_floor},
            "mult_min": cfg.mult_min, "mult_max": cfg.mult_max, "max_tilt": cfg.max_tilt,
            "long_only": True, "fully_invested": True,
            "pipeline": [
                "compute each signal per asset at the latest date",
                "cross-sectionally z-score each signal across the universe (ddof=0,+eps), clip +/-clip",
                "score_i = sum_k blend[k] * z_{k,i}",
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
            "caveat": ("Edge is cross-sectional momentum; vol-management is the marginal lever. "
                       "Long-short and added features were tested and rejected (no incremental signal; "
                       "short leg lost money). Single universe / single split, flat fee only. "
                       "Hypothesis, not validated live alpha — confirm with walk-forward and real costs."),
        },
    }
    with open(out_path, "w") as f:
        json.dump(strategy, f, indent=2)
    log.info(f"\nWrote {out_path}")
    log.info(f"  blend = {strategy['learned_parameters']['blend']}")
    log.info(f"  vol_ref = {vol_ref:.3f}  vol_beta = {vol_beta:.2f}")
    log.info(f"  val ExS = {val['excess_sharpe']:.3f} | test ExS = {test['excess_sharpe']:.3f} "
             f"(test total S = {test['sharpe']:.2f}, test ExR = {test['excess_return']:+.1%})")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="final_weights.json")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--infer", metavar="CLOSES_CSV")
    ap.add_argument("--weights", default="final_weights.json")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(message)s", datefmt="%H:%M:%S")

    if args.infer:
        strat = load_strategy(args.weights)
        df = pd.read_csv(args.infer)
        df = df.set_index(df.columns[0]); df.index = pd.to_datetime(df.index)
        w, info = compute_weights(strat, df)
        print(f"as of {info['as_of']} (SPY vol {info['spy_vol']}, vol_mult {info['vol_mult']}):")
        for s, wi in sorted(w.items(), key=lambda kv: -kv[1]):
            print(f"  {s:6s} {wi:7.4f}")
        print(f"  sum = {sum(w.values()):.4f}")
    else:
        train_and_export(Config(), args.out, args.seed)


if __name__ == "__main__":
    main()