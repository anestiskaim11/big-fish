"""
v9: Single-Agent Cross-Sectional PPO Trading System
====================================================
A deliberate simplification of the v7/v8 multi-reward ensemble. The previous
version learned ONE static in-sample ranking and held it (no real trading,
negative test ExS). This version targets the three root causes:

1. CROSS-SECTIONAL FEATURES (the key fix)
   Every per-asset feature is z-scored across the 16 assets each day (over the
   assets actually trading that day). The model therefore sees an asset's
   RELATIVE position among its peers, not a memorizable absolute level. This
   forces a state-conditional relative bet instead of a fixed ranking, and adds
   the two cross-sectional signals that historically carry edge on equities:
   12-1 momentum (skip the most recent month) and short-horizon reversal.

2. ONE WELL-POSED REWARD
   Drops the LogReturn / Sortino agents and the learned combiner (they optimized
   on incomparable numeric scales). A single Differential Sharpe agent on
   NET-OF-COST excess return is the objective that matches an excess-Sharpe goal
   and gives a dense per-step signal.

3. TURNOVER IS EXPENSIVE
   Cost is inside the reward, a no-trade band damps micro-rebalancing on noise,
   and max tilt drops 0.20 -> 0.10. This attacks the sub-50% hit rate, which on
   a near-neutral overlay is mostly cost drag.

Plus: ~100x smaller model (a few hundred K params), and honest checkpoint
selection on net excess Sharpe over a clean val slice instead of a hand-tuned
hit-rate composite.

Setup:
  pip install torch gymnasium numpy pandas ta yfinance tqdm scipy
"""

import os

# Avoid OpenMP crash when PyTorch + MKL/NumPy both load libiomp5.
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import logging, math
from dataclasses import dataclass, field
from collections import deque

import numpy as np
import pandas as pd
import torch
import torch.nn as nn
import torch.nn.functional as F
import torch.optim as optim
from torch.distributions import Normal
import gymnasium as gym
from gymnasium import spaces

import yfinance as yf
from tqdm import tqdm

from ta.momentum import RSIIndicator
from ta.trend import MACD, SMAIndicator, ADXIndicator
from ta.volatility import BollingerBands, AverageTrueRange


# ─────────────────────────────────────────────
# 1. CONFIGURATION
# ─────────────────────────────────────────────

@dataclass
class Config:
    symbols: list = field(default_factory=lambda: [
        "AAPL", "MSFT", "GOOGL", "AMZN", "NVDA",
        "META", "TSLA", "JPM", "V",
        "SPY", "XLK", "XLF", "XLE", "XLV",
        "TLT", "GLD",
    ])

    # Dates
    data_start: str = "2006-01-01"
    train_start: str = "2007-01-01"
    train_end: str = "2018-12-31"
    val_start: str = "2019-01-01"
    val_end: str = "2022-06-30"
    test_start: str = "2022-07-01"
    test_end: str = "2025-12-31"

    # Model (much smaller than v8 — capacity was never the constraint)
    seq_len: int = 60
    n_features_per_asset: int = 10
    lstm_hidden: int = 64
    lstm_layers: int = 1
    d_model: int = 64
    n_heads: int = 4
    n_encoder_layers: int = 2
    d_ff: int = 128
    dropout: float = 0.10
    scoring_hidden: int = 64
    sector_embedding_dim: int = 8
    softmax_temperature: float = 1.0

    # PPO
    lr: float = 3e-4
    gamma: float = 0.99
    gae_lambda: float = 0.95
    clip_eps: float = 0.2
    value_coef: float = 0.5
    max_grad_norm: float = 1.0
    ppo_epochs: int = 4
    mini_batch_size: int = 64
    weight_decay: float = 1e-4

    # Entropy schedule (modest — we are NOT trying to encourage big bets)
    entropy_coef_start: float = 0.01
    entropy_coef_end: float = 0.002
    entropy_decay_episodes: int = 200

    # Alpha overlay — smaller bets than v8
    max_tilt: float = 0.10
    tilt_scale_init: float = 0.05
    tilt_scale_max: float = 0.15
    feature_dropout: float = 0.05

    # Turnover control
    no_trade_band: float = 0.01        # ignore target weight changes below 1%
    transaction_cost: float = 0.001    # 10 bps per unit turnover

    # Training
    max_episode_steps: int = 504
    random_start: bool = True
    n_episodes: int = 400
    eval_every: int = 5
    early_stop_patience: int = 60
    initial_capital: float = 100_000.0

    sector_map: dict = field(default_factory=lambda: {
        "AAPL": "Tech", "MSFT": "Tech", "GOOGL": "Tech",
        "AMZN": "Consumer", "NVDA": "Tech", "META": "Tech",
        "TSLA": "Consumer", "JPM": "Finance", "V": "Finance",
        "SPY": "Market", "XLK": "Tech", "XLF": "Finance",
        "XLE": "Energy", "XLV": "Healthcare",
        "TLT": "Bonds", "GLD": "Commodities",
    })

    @property
    def n_sym(self): return len(self.symbols)
    @property
    def action_dim(self): return self.n_sym
    @property
    def global_feature_dim(self): return 14
    @property
    def n_sectors(self): return len(set(self.sector_map.values()))


# ─────────────────────────────────────────────
# 2. FEATURE ENGINE (cross-sectional)
# ─────────────────────────────────────────────

class FeatureEngine:
    """Builds per-asset features, then z-scores each feature ACROSS assets per
    day (over the assets actually trading that day). The cross-sectional step is
    what stops the model from memorizing a fixed per-asset ranking."""

    def __init__(self, cfg: Config):
        self.cfg = cfg

    def compute_all(self, data, dates):
        n, ns, nf = len(dates), self.cfg.n_sym, self.cfg.n_features_per_asset
        features = np.zeros((n, ns, nf), np.float32)
        prices = np.zeros((n, ns), np.float32)
        aligned = {}
        for si, sym in enumerate(self.cfg.symbols):
            if sym not in data:
                continue
            df = data[sym].set_index("date").sort_index()
            df = df.reindex(pd.DatetimeIndex(dates), method="ffill")
            aligned[sym] = df
            prices[:, si] = df["close"].values.astype(np.float32)
        for si, sym in enumerate(self.cfg.symbols):
            if sym not in aligned:
                continue
            features[:, si, :] = self._asset_features(aligned[sym])

        # Cross-sectional z-score per (timestep, feature) over valid assets only.
        valid = prices > 0
        for t in range(n):
            v = valid[t]
            if v.sum() >= 2:
                block = features[t, v, :]            # [n_valid, nf]
                mu = block.mean(axis=0)
                sd = block.std(axis=0) + 1e-6
                features[t, v, :] = (block - mu) / sd
            features[t, ~v, :] = 0.0                  # zero out non-trading assets
        features = np.clip(features, -4.0, 4.0).astype(np.float32)

        global_feats = self._global_features(aligned, prices, n)
        return features, prices, global_feats

    def _asset_features(self, df):
        n, nf = len(df), self.cfg.n_features_per_asset
        r = np.zeros((n, nf), np.float32)
        c, h, l, v = df["close"], df["high"], df["low"], df["volume"]
        ret = c.pct_change()

        r[:, 0] = ret.values                              # 1d return (reversal)
        r[:, 1] = c.pct_change(5).values                  # 5d return (reversal)
        r[:, 2] = c.pct_change(21).values                 # 1m momentum
        r[:, 3] = (c.shift(21) / c.shift(252) - 1).values # 12-1 momentum (skip last month)
        r[:, 4] = (ret.rolling(20).std() * np.sqrt(252)).values  # 20d vol (low-vol factor)
        s20 = c.rolling(20).mean()
        s50 = c.rolling(50).mean()
        r[:, 5] = ((c - s20) / s20.replace(0, np.nan)).fillna(0).values   # dist from SMA20
        r[:, 6] = ((c - s50) / s50.replace(0, np.nan)).fillna(0).values   # dist from SMA50
        r[:, 7] = ((RSIIndicator(c, 14).rsi() - 50) / 50).values          # RSI centered
        vm = v.rolling(20).mean()
        r[:, 8] = (v / vm.replace(0, np.nan) - 1).fillna(0).values        # volume ratio
        vol5 = ret.rolling(5).std()
        vol60 = ret.rolling(60).std()
        r[:, 9] = (vol5 / vol60.replace(0, np.nan) - 1).fillna(0).values  # vol regime

        return np.nan_to_num(r, nan=0.0, posinf=0.0, neginf=0.0)

    def _global_features(self, aligned, prices, n):
        """Absolute market-regime context (indices 0-6). The env fills 7-13 at
        runtime with portfolio state. Kept absolute on purpose: the per-asset
        features are now relative, so the regime info lives here."""
        r = np.zeros((n, self.cfg.global_feature_dim), np.float32)
        ns = self.cfg.n_sym
        ret_mat = np.zeros((n, ns), np.float32)
        for si, sym in enumerate(self.cfg.symbols):
            if sym not in aligned:
                continue
            ret_mat[:, si] = aligned[sym]["close"].pct_change().values
        spy_i = self.cfg.symbols.index("SPY") if "SPY" in self.cfg.symbols else -1
        tlt_i = self.cfg.symbols.index("TLT") if "TLT" in self.cfg.symbols else -1
        for t in range(60, n):
            if spy_i >= 0:
                sw = ret_mat[t - 20:t, spy_i]; sw = sw[~np.isnan(sw)]
                if len(sw) >= 10:
                    r[t, 0] = np.std(sw) * np.sqrt(252)
            rw = ret_mat[t - 20:t]; valid = ~np.all(rw == 0, axis=0)
            if valid.sum() >= 3:
                rv = rw[:, valid]; corr = np.corrcoef(rv.T)
                tri = np.triu(np.ones_like(corr, bool), k=1)
                if tri.sum() > 0:
                    r[t, 1] = corr[tri].mean()
                r[t, 2] = rw[:, valid].std(axis=1).mean() * np.sqrt(252)
            pos = 0; tot = 0
            for si in range(ns):
                if t >= 20 and prices[t, si] > 0 and prices[t - 20, si] > 0:
                    tot += 1
                    if prices[t, si] > prices[t - 20, si]:
                        pos += 1
            r[t, 3] = pos / max(tot, 1)
            if spy_i >= 0:
                r[t, 4] = np.nansum(ret_mat[t - 60:t, spy_i])
            if spy_i >= 0 and tlt_i >= 0:
                sw2 = ret_mat[t - 20:t, spy_i]; tw2 = ret_mat[t - 20:t, tlt_i]
                v2 = ~(np.isnan(sw2) | np.isnan(tw2))
                if v2.sum() >= 10:
                    r[t, 5] = np.corrcoef(sw2[v2], tw2[v2])[0, 1]
            if spy_i >= 0 and t >= 60:
                vs = pd.Series(ret_mat[t - 60:t, spy_i]).rolling(10).std().dropna().values
                if len(vs) > 5:
                    r[t, 6] = np.std(vs) * np.sqrt(252)
        return np.nan_to_num(r, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)


# ─────────────────────────────────────────────
# 3. REWARD (single, net of cost)
# ─────────────────────────────────────────────

class DiffSharpeReward:
    """Differential Sharpe ratio on NET excess returns. Dense per-step signal
    aligned with an excess-Sharpe objective; cost is already inside the excess
    so improving the reward implicitly penalizes turnover."""

    def __init__(self, eta=0.01):
        self.eta = eta
        self.A = 0.0
        self.B = 0.0
        self.first = True

    def reset(self):
        self.A = 0.0; self.B = 0.0; self.first = True

    def compute(self, excess):
        if self.first:
            self.A = excess; self.B = excess ** 2; self.first = False
            return 0.0
        dA = excess - self.A
        dB = excess ** 2 - self.B
        denom = (self.B - self.A ** 2) ** 1.5
        if abs(denom) < 1e-12:
            ds = excess * 50
        else:
            ds = (self.B * dA - 0.5 * self.A * dB) / denom
        self.A += self.eta * dA
        self.B += self.eta * dB
        return float(np.clip(ds, -10, 10))


# ─────────────────────────────────────────────
# 4. MODEL
# ─────────────────────────────────────────────

class FeatureDropout(nn.Module):
    def __init__(self, p=0.05):
        super().__init__()
        self.p = p

    def forward(self, x):
        if not self.training or self.p == 0:
            return x
        if x.dim() == 3:
            mask = (torch.rand(x.shape[0], 1, x.shape[2], device=x.device) > self.p).float()
        else:
            mask = (torch.rand_like(x) > self.p).float()
        return x * mask / (1 - self.p + 1e-8)


def scores_to_tilts(scores, tilt_scale, max_tilt, temperature=1.0):
    """tilts = tilt_scale * (softmax(scores/T) - 1/N), clamped. Zero-sum, so
    every overweight is funded by an underweight and net beta stays near the
    equal-weight baseline."""
    w = F.softmax(scores / temperature, dim=-1)
    tilts = tilt_scale * (w - 1.0 / scores.shape[-1])
    return tilts.clamp(-max_tilt, max_tilt)


class SharedTemporalEncoder(nn.Module):
    """One LSTM with shared weights across all assets — cannot encode a per-asset
    bias. Reshapes [B,T,N,F] -> [B*N,T,F]."""

    def __init__(self, n_features, hidden, layers):
        super().__init__()
        self.lstm = nn.LSTM(
            n_features, hidden, layers, batch_first=True,
            dropout=0.1 if layers > 1 else 0.0,
        )

    def forward(self, x):  # [B, T, N, F]
        B, T, N, Fdim = x.shape
        x = x.permute(0, 2, 1, 3).reshape(B * N, T, Fdim)
        _, (h, _) = self.lstm(x)
        return h[-1].reshape(B, N, -1)


class CrossAssetScoringModel(nn.Module):
    """Shared LSTM -> sector projection -> small cross-asset transformer ->
    shared scoring head -> zero-sum tilts. No per-asset identity embedding and a
    single scoring MLP for every asset, so the policy must score on (now
    relative) features rather than memorize a ticker."""

    def __init__(self, cfg: Config):
        super().__init__()
        self.cfg = cfg
        d = cfg.d_model

        self.feature_drop = FeatureDropout(cfg.feature_dropout)
        self.temporal = SharedTemporalEncoder(cfg.n_features_per_asset, cfg.lstm_hidden, cfg.lstm_layers)

        sectors = sorted(set(cfg.sector_map.values()))
        sec_idx = {s: i for i, s in enumerate(sectors)}
        onehot = torch.zeros(cfg.n_sym, len(sectors))
        for si, sym in enumerate(cfg.symbols):
            onehot[si, sec_idx[cfg.sector_map[sym]]] = 1.0
        self.register_buffer("sector_onehot", onehot)
        self.sector_encoder = nn.Sequential(
            nn.Linear(len(sectors), cfg.sector_embedding_dim), nn.Mish(),
        )

        self.projection = nn.Sequential(
            nn.Linear(cfg.lstm_hidden + cfg.sector_embedding_dim, d),
            nn.LayerNorm(d), nn.Mish(),
        )
        self.global_encoder = nn.Sequential(
            nn.Linear(cfg.global_feature_dim, d),
            nn.LayerNorm(d), nn.Mish(), nn.Dropout(cfg.dropout),
        )
        self.cls_token = nn.Parameter(torch.randn(1, 1, d) * 0.02)

        enc_layer = nn.TransformerEncoderLayer(
            d_model=d, nhead=cfg.n_heads, dim_feedforward=cfg.d_ff,
            dropout=cfg.dropout, activation='gelu', batch_first=True, norm_first=True,
        )
        self.transformer = nn.TransformerEncoder(enc_layer, num_layers=cfg.n_encoder_layers)
        self.final_norm = nn.LayerNorm(d)

        self.scoring_head = nn.Sequential(
            nn.Linear(d, cfg.scoring_hidden), nn.Mish(), nn.Dropout(cfg.dropout),
            nn.Linear(cfg.scoring_hidden, 1),
        )
        self.critic_head = nn.Sequential(
            nn.Linear(d, d // 2), nn.Mish(), nn.Dropout(cfg.dropout),
            nn.Linear(d // 2, 1),
        )

        self.log_tilt_scale = nn.Parameter(torch.tensor(math.log(cfg.tilt_scale_init)))
        self.log_std = nn.Parameter(torch.full((cfg.action_dim,), -0.5))

        total = sum(p.numel() for p in self.parameters())
        logging.getLogger("Model").info(f"Model: {total:,} params ({total * 4 / 1e6:.2f}MB)")

    @property
    def tilt_scale(self):
        return self.log_tilt_scale.exp().clamp(max=self.cfg.tilt_scale_max)

    def _encode(self, asset_seq, global_feat):
        B = asset_seq.shape[0]
        d = self.cfg.d_model
        asset_seq = self.feature_drop(asset_seq)
        emb = self.temporal(asset_seq)                                   # [B, N, lstm_hidden]
        sec = self.sector_encoder(self.sector_onehot).unsqueeze(0).expand(B, -1, -1)
        tokens = self.projection(torch.cat([emb, sec], dim=-1))          # [B, N, d]
        gt = self.global_encoder(global_feat).unsqueeze(1)
        cls = self.cls_token.expand(B, 1, d)
        seq = torch.cat([cls, gt, tokens], dim=1)
        seq = self.final_norm(self.transformer(seq))
        return seq[:, 2:], seq[:, 0]                                     # asset tokens, CLS

    def _score(self, asset_tokens):
        B, N, d = asset_tokens.shape
        return self.scoring_head(asset_tokens.reshape(B * N, d)).reshape(B, N)

    def get_tilts_and_value(self, asset_seq, global_feat, tilts=None):
        asset_tokens, cls_out = self._encode(asset_seq, global_feat)
        scores = self._score(asset_tokens)
        mu = scores_to_tilts(scores, self.tilt_scale, self.cfg.max_tilt, self.cfg.softmax_temperature)
        std = self.log_std.exp().clamp(min=0.005, max=0.5)
        dist = Normal(mu, std)
        if tilts is None:
            tilts = dist.rsample().clamp(-self.cfg.max_tilt, self.cfg.max_tilt)
        lp = dist.log_prob(tilts).sum(-1)
        ent = dist.entropy().sum(-1)
        val = self.critic_head(cls_out).squeeze(-1)
        return tilts, lp, ent, val

    def get_deterministic(self, asset_seq, global_feat):
        asset_tokens, _ = self._encode(asset_seq, global_feat)
        scores = self._score(asset_tokens)
        return scores_to_tilts(scores, self.tilt_scale, self.cfg.max_tilt, self.cfg.softmax_temperature)


# ─────────────────────────────────────────────
# 5. ENVIRONMENT (with no-trade band)
# ─────────────────────────────────────────────

class TradingEnv(gym.Env):
    def __init__(self, cfg, asset_features, prices, global_features):
        super().__init__()
        self.cfg = cfg
        self.asset_features = asset_features
        self.prices = prices
        self.global_features = global_features
        self.n_dates = len(prices)
        self.warmup = max(60, cfg.seq_len)
        self.n_sym = cfg.n_sym
        self.adim = cfg.action_dim
        self.action_space = spaces.Box(-cfg.max_tilt, cfg.max_tilt, (self.adim,), np.float32)
        self.t = 0; self.ep_end = 0
        self.equity = cfg.initial_capital
        self.bm_equity = cfg.initial_capital
        self.peak = cfg.initial_capital
        self.weights = np.ones(self.n_sym + 1, np.float32) / (self.n_sym + 1)
        self.recent_rets = deque(maxlen=20)

    def _tilts_to_weights(self, tilts):
        """Target weights from tilts, then apply a no-trade band so small moves
        do not generate turnover/cost on noise."""
        base = np.ones(self.n_sym, np.float32) / (self.n_sym + 1)
        adj = np.maximum(base + tilts, 0)
        cash = max(0.0, 1.0 - adj.sum())
        target = np.append(adj, cash)
        target = target / (target.sum() + 1e-8)

        prev = self.weights
        changed = np.abs(target - prev) > self.cfg.no_trade_band
        new = np.where(changed, target, prev)
        return (new / (new.sum() + 1e-8)).astype(np.float32)

    def _get_obs(self):
        t, sl = self.t, self.cfg.seq_len
        start = max(0, t - sl)
        seq = self.asset_features[start:t]
        if len(seq) < sl:
            pad = np.zeros((sl - len(seq), self.n_sym, self.cfg.n_features_per_asset), np.float32)
            seq = np.concatenate([pad, seq], axis=0)
        gf = self.global_features[t].copy()
        dd = (self.peak - self.equity) / max(self.peak, 1e-8)
        rets = np.array(self.recent_rets) if self.recent_rets else np.zeros(1)
        gf[7] = self.weights[-1]
        gf[8] = dd
        gf[9] = float(np.sum(self.weights[:-1] > 0.01))
        gf[10] = rets.mean() * 252 if len(rets) > 1 else 0
        gf[11] = rets.std() * np.sqrt(252) if len(rets) > 1 else 0
        gf[12] = (self.equity - self.bm_equity) / max(self.bm_equity, 1e-8)
        gf[13] = (rets.mean() / (rets.std() + 1e-8)) * np.sqrt(252) if len(rets) > 5 else 0
        return seq, gf

    def reset(self, seed=None, options=None):
        super().reset(seed=seed)
        is_training = (options or {}).get("training", False)
        if is_training and self.cfg.random_start and self.cfg.max_episode_steps > 0:
            mx = self.n_dates - self.cfg.max_episode_steps - 1
            self.t = np.random.randint(self.warmup, max(self.warmup + 1, mx))
            self.ep_end = min(self.t + self.cfg.max_episode_steps, self.n_dates - 1)
        else:
            self.t = self.warmup; self.ep_end = self.n_dates - 1
        self.equity = self.cfg.initial_capital
        self.bm_equity = self.cfg.initial_capital
        self.peak = self.cfg.initial_capital
        self.weights = np.ones(self.n_sym + 1, np.float32) / (self.n_sym + 1)
        self.recent_rets.clear()
        seq, gf = self._get_obs()
        return {"asset_seq": seq, "global_feat": gf}, {}

    def step(self, tilts):
        tilts = np.clip(tilts, -self.cfg.max_tilt, self.cfg.max_tilt)
        prev = self.weights.copy()
        self.weights = self._tilts_to_weights(tilts)
        if self.t + 1 >= self.ep_end:
            seq, gf = self._get_obs()
            return {"asset_seq": seq, "global_feat": gf}, 0.0, 0.0, 0.0, True, {}
        cp = self.prices[self.t]; np_ = self.prices[self.t + 1]
        ar = np.where(cp > 0, (np_ - cp) / cp, 0.0).astype(np.float32)
        pr = float(np.sum(self.weights[:-1] * ar))
        to = float(np.sum(np.abs(self.weights - prev)))
        pr -= to * self.cfg.transaction_cost          # net of cost
        bm_r = float(ar.mean())
        self.equity *= (1 + pr)
        self.bm_equity *= (1 + bm_r)
        self.peak = max(self.peak, self.equity)
        self.recent_rets.append(pr)
        self.t += 1
        done = self.t >= self.ep_end
        seq, gf = self._get_obs()
        return {"asset_seq": seq, "global_feat": gf}, pr, bm_r, to, done, {
            "equity": self.equity, "bm_equity": self.bm_equity,
            "drawdown": (self.peak - self.equity) / max(self.peak, 1e-8),
        }


# ─────────────────────────────────────────────
# 6. PPO AGENT
# ─────────────────────────────────────────────

class PPOAgent:
    def __init__(self, cfg, device=None):
        self.cfg = cfg
        self.dev = device or torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.model = CrossAssetScoringModel(cfg).to(self.dev)
        self.reward_fn = DiffSharpeReward()
        self.use_amp = self.dev.type == "cuda"
        self.scaler = torch.amp.GradScaler("cuda", enabled=self.use_amp)
        self.opt = optim.AdamW(self.model.parameters(), lr=cfg.lr, weight_decay=cfg.weight_decay)
        self.scheduler = optim.lr_scheduler.CosineAnnealingWarmRestarts(self.opt, T_0=80, T_mult=2, eta_min=1e-6)
        self.episode = 0

    @property
    def entropy_coef(self):
        progress = min(self.episode / self.cfg.entropy_decay_episodes, 1.0)
        return self.cfg.entropy_coef_start + (self.cfg.entropy_coef_end - self.cfg.entropy_coef_start) * progress

    def _to_tensor(self, obs):
        return (torch.from_numpy(obs["asset_seq"]).unsqueeze(0).to(self.dev),
                torch.from_numpy(obs["global_feat"]).unsqueeze(0).to(self.dev))

    def act(self, obs, deterministic=False):
        s, g = self._to_tensor(obs)
        with torch.no_grad(), torch.amp.autocast("cuda", enabled=self.use_amp):
            if deterministic:
                return self.model.get_deterministic(s, g).cpu().numpy().flatten()
            tilts, lp, _, val = self.model.get_tilts_and_value(s, g)
            return tilts.cpu().numpy().flatten(), lp.item(), val.item()

    def update(self, rollout):
        seqs = torch.from_numpy(np.array(rollout["seqs"])).to(self.dev)
        gfs = torch.from_numpy(np.array(rollout["gfs"])).to(self.dev)
        tilts = torch.from_numpy(np.array(rollout["tilts"])).to(self.dev)
        old_lps = torch.tensor(rollout["log_probs"], dtype=torch.float32).to(self.dev)
        rewards = rollout["rewards"]
        values = rollout["values"]
        dones = rollout["dones"]

        advs = []; gae = 0; nv = 0
        for t in reversed(range(len(rewards))):
            if dones[t]:
                nv = 0; gae = 0
            delta = rewards[t] + self.cfg.gamma * nv - values[t]
            gae = delta + self.cfg.gamma * self.cfg.gae_lambda * gae
            advs.insert(0, gae); nv = values[t]
        advs = torch.tensor(advs, dtype=torch.float32).to(self.dev)
        returns = advs + torch.tensor(values, dtype=torch.float32).to(self.dev)
        advs = (advs - advs.mean()) / (advs.std() + 1e-8)

        n = len(rewards)
        stats = {"ploss": 0, "vloss": 0, "entropy": 0, "n": 0}
        ec = self.entropy_coef

        for _ in range(self.cfg.ppo_epochs):
            idx = np.random.permutation(n)
            for start in range(0, n, self.cfg.mini_batch_size):
                mb = idx[start:start + self.cfg.mini_batch_size]
                with torch.amp.autocast("cuda", enabled=self.use_amp):
                    _, new_lp, ent, new_val = self.model.get_tilts_and_value(seqs[mb], gfs[mb], tilts[mb])
                    ratio = (new_lp - old_lps[mb]).exp()
                    s1 = ratio * advs[mb]
                    s2 = torch.clamp(ratio, 1 - self.cfg.clip_eps, 1 + self.cfg.clip_eps) * advs[mb]
                    ploss = -torch.min(s1, s2).mean()
                    vloss = F.huber_loss(new_val, returns[mb])
                    loss = ploss + self.cfg.value_coef * vloss - ec * ent.mean()

                self.opt.zero_grad(set_to_none=True)
                self.scaler.scale(loss).backward()
                self.scaler.unscale_(self.opt)
                nn.utils.clip_grad_norm_(self.model.parameters(), self.cfg.max_grad_norm)
                self.scaler.step(self.opt)
                self.scaler.update()

                stats["ploss"] += ploss.item(); stats["vloss"] += vloss.item()
                stats["entropy"] += ent.mean().item(); stats["n"] += 1

        self.scheduler.step()
        self.episode += 1
        for k in ["ploss", "vloss", "entropy"]:
            stats[k] /= max(stats["n"], 1)
        stats["tilt_scale"] = self.model.tilt_scale.item()
        return stats

    def save(self, path):
        torch.save({k: v.cpu() for k, v in self.model.state_dict().items()}, path)

    def load(self, path):
        self.model.load_state_dict(torch.load(path, map_location=self.dev, weights_only=True))


# ─────────────────────────────────────────────
# 7. EVALUATION
# ─────────────────────────────────────────────

def compute_benchmark(prices, warmup=60):
    eq = 100_000.0; rets = []
    for t in range(warmup, len(prices) - 1):
        cp, np_ = prices[t], prices[t + 1]
        r = np.where(cp > 0, (np_ - cp) / cp, 0.0)
        eq *= (1 + r.mean()); rets.append(r.mean())
    rets = np.array(rets)
    sharpe = rets.mean() / (rets.std() + 1e-8) * np.sqrt(252)
    pk = 100000; mdd = 0; e = 100000
    for r in rets:
        e *= (1 + r); pk = max(pk, e); mdd = max(mdd, (pk - e) / pk)
    return {"return": (eq - 100000) / 100000, "sharpe": sharpe, "max_dd": mdd}


def evaluate(agent, env):
    obs, _ = env.reset()
    done = False
    rets, excesses, turnover = [], [], []
    while not done:
        tilts = agent.act(obs, deterministic=True)
        prev = env.weights.copy()
        obs, pr, bm_r, to, done, _ = env.step(tilts)
        rets.append(pr); excesses.append(pr - bm_r); turnover.append(to)
    rets = np.array(rets); excesses = np.array(excesses)
    total_ret = (env.equity - 100000) / 100000
    bm_total = (env.bm_equity - 100000) / 100000
    sharpe = rets.mean() / (rets.std() + 1e-8) * np.sqrt(252)
    ex_sharpe = excesses.mean() / (excesses.std() + 1e-8) * np.sqrt(252)
    pk = 100000; mdd = 0; e = 100000
    for r in rets:
        e *= (1 + r); pk = max(pk, e); mdd = max(mdd, (pk - e) / pk)
    return {
        "return": total_ret, "bm_return": bm_total, "excess_return": total_ret - bm_total,
        "sharpe": sharpe, "excess_sharpe": ex_sharpe, "max_dd": mdd,
        "hit_rate": (excesses > 0).mean(), "avg_turnover": float(np.mean(turnover)),
    }


# ─────────────────────────────────────────────
# YAHOO OHLCV NORMALIZATION
# ─────────────────────────────────────────────

def normalize_yahoo_ohlcv(df: pd.DataFrame) -> pd.DataFrame:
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
                out = out.rename(columns={cand: "date"})
                break
        else:
            first = out.columns[0]
            if pd.api.types.is_datetime64_any_dtype(out[first]):
                out = out.rename(columns={first: "date"})
    if "date" not in out.columns:
        return pd.DataFrame()
    out["date"] = pd.to_datetime(out["date"], utc=True).dt.tz_localize(None)
    if "adj close" in out.columns and "close" not in out.columns:
        out["close"] = out["adj close"]
    if "adj_close" in out.columns and "close" not in out.columns:
        out["close"] = out["adj_close"]
    required = ("open", "high", "low", "close", "volume")
    for col in required:
        if col not in out.columns:
            return pd.DataFrame()
    out = out[list(required) + ["date"]].dropna(subset=["date", "close"])
    return out.sort_values("date").reset_index(drop=True)


# ─────────────────────────────────────────────
# 8. TRAINER
# ─────────────────────────────────────────────

class Trainer:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.log = logging.getLogger("Trainer")

    def load_data(self):
        data = {}
        for sym in self.cfg.symbols:
            self.log.info(f"Downloading {sym}...")
            try:
                raw = yf.download(sym, start=self.cfg.data_start, end=self.cfg.test_end,
                                  progress=False, auto_adjust=True)
                df = normalize_yahoo_ohlcv(raw)
                if df.empty:
                    self.log.warning("No usable data for %s", sym)
                    continue
                data[sym] = df
            except Exception as exc:
                self.log.warning("Failed to download %s: %s", sym, exc)
        if "SPY" not in data:
            raise RuntimeError("SPY data required for calendar splits.")
        return data

    def prepare_envs(self, data):
        spy = data["SPY"]
        dates = spy["date"].values

        def slice_dates(a, b):
            return dates[(dates >= np.datetime64(a)) & (dates <= np.datetime64(b))]

        train_d = slice_dates(self.cfg.train_start, self.cfg.train_end)
        val_d = slice_dates(self.cfg.val_start, self.cfg.val_end)
        test_d = slice_dates(self.cfg.test_start, self.cfg.test_end)
        self.log.info(f"Train: {len(train_d)}d | Val: {len(val_d)}d | Test: {len(test_d)}d")

        fe = FeatureEngine(self.cfg)
        self.log.info("Computing features...")
        tr_f, tr_p, tr_g = fe.compute_all(data, train_d)
        va_f, va_p, va_g = fe.compute_all(data, val_d)
        te_f, te_p, te_g = fe.compute_all(data, test_d)

        bm_va = compute_benchmark(va_p)
        bm_te = compute_benchmark(te_p)
        self.log.info(
            f"EW Bench — Val: {bm_va['return']:.1%} S={bm_va['sharpe']:.2f} | "
            f"Test: {bm_te['return']:.1%} S={bm_te['sharpe']:.2f}")

        return {
            "tr_env": TradingEnv(self.cfg, tr_f, tr_p, tr_g),
            "va_env": TradingEnv(self.cfg, va_f, va_p, va_g),
            "te_env": TradingEnv(self.cfg, te_f, te_p, te_g),
            "bm_va": bm_va, "bm_te": bm_te,
        }

    def train(self, save_prefix="v9"):
        self.log.info("Loading data...")
        data = self.load_data()
        envs = self.prepare_envs(data)
        tr_env, va_env, te_env = envs["tr_env"], envs["va_env"], envs["te_env"]
        bm_va, bm_te = envs["bm_va"], envs["bm_te"]

        agent = PPOAgent(self.cfg)
        self.log.info(f"  Agent device: {agent.dev}")

        best_val_exs = -np.inf
        no_improve = 0

        pbar = tqdm(range(self.cfg.n_episodes), desc="Training", unit="ep")
        for ep in pbar:
            agent.reward_fn.reset()
            rollout = {"seqs": [], "gfs": [], "tilts": [], "log_probs": [],
                       "rewards": [], "values": [], "dones": []}
            obs, _ = tr_env.reset(options={"training": True})
            done = False
            while not done:
                tilts, lp, val = agent.act(obs, deterministic=False)
                rollout["seqs"].append(obs["asset_seq"])
                rollout["gfs"].append(obs["global_feat"])
                rollout["tilts"].append(tilts)
                rollout["log_probs"].append(lp)
                rollout["values"].append(val)
                obs, pr, bm_r, to, done, _ = tr_env.step(tilts)
                rollout["rewards"].append(agent.reward_fn.compute(pr - bm_r))
                rollout["dones"].append(done)

            stats = agent.update(rollout)

            if (ep + 1) % self.cfg.eval_every == 0:
                vm = evaluate(agent, va_env)
                tm = evaluate(agent, te_env)

                improved = vm["excess_sharpe"] > best_val_exs + 0.01
                if improved:
                    best_val_exs = vm["excess_sharpe"]
                    agent.save(f"{save_prefix}_best.pt")
                    no_improve = 0
                else:
                    no_improve += 1

                self.log.info(
                    f"Ep {ep+1} | Val: Ret={vm['return']:.1%} ExS={vm['excess_sharpe']:.2f} "
                    f"ExR={vm['excess_return']:+.1%} Hit={vm['hit_rate']:.0%} "
                    f"TO={vm['avg_turnover']:.3f} | "
                    f"Test: ExS={tm['excess_sharpe']:.2f} ExR={tm['excess_return']:+.1%} "
                    f"Hit={tm['hit_rate']:.0%} | "
                    f"ts={stats['tilt_scale']:.3f} {'✓' if improved else ''}")

                if no_improve >= self.cfg.early_stop_patience:
                    self.log.info(f"Early stopping at ep {ep+1}")
                    break

            pbar.set_postfix(best_val_exs=f"{best_val_exs:.2f}")

        # Final report on the best checkpoint
        if os.path.exists(f"{save_prefix}_best.pt"):
            agent.load(f"{save_prefix}_best.pt")
        v = evaluate(agent, va_env)
        t = evaluate(agent, te_env)

        self.log.info("\n" + "=" * 70)
        self.log.info("FINAL RESULTS (best val ExS checkpoint)")
        self.log.info("=" * 70)
        self.log.info(f"  Val:  Ret={v['return']:.2%} S={v['sharpe']:.2f} "
                      f"ExR={v['excess_return']:+.2%} ExS={v['excess_sharpe']:.2f} "
                      f"Hit={v['hit_rate']:.0%} DD={v['max_dd']:.1%} TO={v['avg_turnover']:.3f}")
        self.log.info(f"  Test: Ret={t['return']:.2%} S={t['sharpe']:.2f} "
                      f"ExR={t['excess_return']:+.2%} ExS={t['excess_sharpe']:.2f} "
                      f"Hit={t['hit_rate']:.0%} DD={t['max_dd']:.1%} TO={t['avg_turnover']:.3f}")
        self.log.info(f"  BM:   Val={bm_va['return']:.2%} S={bm_va['sharpe']:.2f} | "
                      f"Test={bm_te['return']:.2%} S={bm_te['sharpe']:.2f}")
        self.log.info("=" * 70)

        target = t["excess_sharpe"] >= 0.5
        self.log.info(f"\n  TARGET ExS >= 0.5: {'✅ ACHIEVED' if target else '❌ NOT YET'} "
                      f"(test ExS = {t['excess_sharpe']:.2f})")
        return {"val": v, "test": t, "bm_val": bm_va, "bm_test": bm_te}


def set_seed(seed: int) -> None:
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def run_training(save_prefix="v9", seed=None) -> dict:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
        datefmt="%H:%M:%S",
    )
    if seed is not None:
        set_seed(seed)
    return Trainer(Config()).train(save_prefix=save_prefix)


if __name__ == "__main__":
    import argparse
    _p = argparse.ArgumentParser(description="Single-agent cross-sectional PPO trader")
    _p.add_argument("--save_prefix", type=str, default="v9")
    _p.add_argument("--seed", type=int, default=None)
    _args = _p.parse_args()
    run_training(save_prefix=_args.save_prefix, seed=_args.seed)