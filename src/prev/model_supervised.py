"""
model_supervised.py — Causal transformer for multi-asset return prediction (experimental).

Not used by PPO training; kept under ``prev/`` for optional supervised experiments.

Architecture:
- Patch embedding over time (chunks of P bars)
- Per-asset tokens with cross-asset attention at every layer
- Causal mask over time, full attention over assets
- Multi-horizon prediction head: outputs (mean, log_var) for H forward horizons

Training is supervised on next-window returns. Causal masking means the model
*could* be run autoregressively at inference, but the production path uses the
last-position output directly (one forward pass per cycle).
"""

from __future__ import annotations

import torch
import torch.nn as nn
import torch.nn.functional as F

import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from config import ModelConfig
from prev.supervised_loss import trading_loss

# ─────────────────────────────────────────────
# PATCH EMBEDDING
# ─────────────────────────────────────────────

class PatchEmbedding(nn.Module):
    """[B, T, N, F] -> [B, n_patches, N, d_model] via per-asset 1D conv over time."""

    def __init__(self, n_asset_features: int, patch_len: int, d_model: int):
        super().__init__()
        self.patch_len = patch_len
        self.proj = nn.Conv1d(
            in_channels=n_asset_features,
            out_channels=d_model,
            kernel_size=patch_len,
            stride=patch_len,
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, T, N, F]
        B, T, N, F_dim = x.shape
        assert T % self.patch_len == 0, (
            f"seq_len {T} must be divisible by patch_len {self.patch_len}"
        )
        # Move N into batch, channels=F, length=T
        x = x.permute(0, 2, 3, 1).reshape(B * N, F_dim, T)  # [B*N, F, T]
        x = self.proj(x)  # [B*N, d, n_patches]
        d, n_patches = x.shape[1], x.shape[2]
        x = x.reshape(B, N, d, n_patches).permute(0, 3, 1, 2)  # [B, n_patches, N, d]
        return x


# ─────────────────────────────────────────────
# REVIN
# ─────────────────────────────────────────────

class RevIN(nn.Module):
    """
    Reversible Instance Normalization for non-stationary time series.
    Normalizes per (sample, asset, feature) using stats from the lookback window,
    then de-normalizes predictions using those same stats.

    Reference: Kim et al. 2022, "Reversible Instance Normalization for Accurate
    Time-Series Forecasting against Distribution Shift"
    """

    def __init__(self, n_features: int, eps: float = 1e-5, affine: bool = True):
        super().__init__()
        self.eps = eps
        self.affine = affine
        if affine:
            self.weight = nn.Parameter(torch.ones(n_features))
            self.bias = nn.Parameter(torch.zeros(n_features))

    def forward(self, x: torch.Tensor, mode: str) -> torch.Tensor:
        # x: [B, T, N, F]  for normalize; [B, N, H] for denormalize (mean) — but we
        # only normalize features here; targets are already vol-normalized upstream.
        if mode == "norm":
            # Compute per (B, N, F) stats over T
            self._mean = x.mean(dim=1, keepdim=True).detach()  # [B, 1, N, F]
            self._std = (
                x.var(dim=1, keepdim=True, unbiased=False) + self.eps
            ).sqrt().detach()
            x = (x - self._mean) / self._std
            if self.affine:
                x = x * self.weight + self.bias
            return x
        if mode == "denorm":
            raise NotImplementedError(
                "Targets are vol-normalized in dataloader; no denorm needed.",
            )
        raise ValueError(f"Unknown mode: {mode}")


# ─────────────────────────────────────────────
# STOCHASTIC DEPTH (per-sample drop path)
# ─────────────────────────────────────────────

class DropPath(nn.Module):
    def __init__(self, p: float = 0.0):
        super().__init__()
        self.p = p

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if self.p == 0.0 or not self.training:
            return x
        keep = 1 - self.p
        shape = (x.shape[0],) + (1,) * (x.ndim - 1)
        mask = x.new_empty(shape).bernoulli_(keep) / keep
        return x * mask


# ─────────────────────────────────────────────
# TRANSFORMER BLOCK: time-causal + asset-full attention
# ─────────────────────────────────────────────

class CrossAssetTimeBlock(nn.Module):
    """
    Each layer does two attentions:
    1. Time attention (causal) within each asset
    2. Asset attention (full) within each timestep
    Plus an FFN. Pre-norm.
    """

    def __init__(
        self,
        d_model: int,
        n_heads: int,
        d_ff: int,
        dropout: float,
        drop_path_rate: float = 0.0,
    ):
        super().__init__()
        self.norm1 = nn.LayerNorm(d_model)
        self.time_attn = nn.MultiheadAttention(d_model, n_heads, dropout=dropout, batch_first=True)
        self.norm2 = nn.LayerNorm(d_model)
        self.asset_attn = nn.MultiheadAttention(d_model, n_heads, dropout=dropout, batch_first=True)
        self.norm3 = nn.LayerNorm(d_model)
        self.ffn = nn.Sequential(
            nn.Linear(d_model, d_ff),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(d_ff, d_model),
        )
        self.drop = nn.Dropout(dropout)
        self.drop_path = DropPath(drop_path_rate)

    def forward(self, x: torch.Tensor, time_mask: torch.Tensor) -> torch.Tensor:
        # x: [B, T_p, N, d]
        B, T_p, N, d = x.shape

        # 1. Time attention (causal): collapse asset dim into batch
        h = self.norm1(x)
        h = h.permute(0, 2, 1, 3).reshape(B * N, T_p, d)  # [B*N, T_p, d]
        h, _ = self.time_attn(h, h, h, attn_mask=time_mask, need_weights=False)
        h = h.reshape(B, N, T_p, d).permute(0, 2, 1, 3)   # [B, T_p, N, d]
        x = x + self.drop_path(self.drop(h))

        # 2. Asset attention (full): collapse time dim into batch
        h = self.norm2(x)
        h = h.reshape(B * T_p, N, d)
        h, _ = self.asset_attn(h, h, h, need_weights=False)
        h = h.reshape(B, T_p, N, d)
        x = x + self.drop_path(self.drop(h))

        # 3. FFN
        h = self.norm3(x)
        h = self.ffn(h)
        x = x + self.drop_path(self.drop(h))

        return x


# ─────────────────────────────────────────────
# MAIN MODEL
# ─────────────────────────────────────────────

class TradingTransformer(nn.Module):
    """
    Inputs:
      asset_seq:  [B, T, N, F_asset]
      global_seq: [B, T, F_global]   (broadcast onto asset tokens)

    Outputs:
      pred_mean:  [B, N, H]   predicted log return at each horizon
      pred_logvar: [B, N, H]  predicted log-variance (uncertainty)
    """

    def __init__(self, cfg: ModelConfig):
        super().__init__()
        self.cfg = cfg
        d = cfg.d_model

        # Patch embedding for asset features
        self.patch_embed = PatchEmbedding(cfg.n_asset_features, cfg.patch_len, d)
        self.revin = RevIN(n_features=cfg.n_asset_features, affine=True)

        # Global feature projection (per-patch)
        self.global_proj = nn.Sequential(
            nn.Linear(cfg.n_global_features * cfg.patch_len, d),
            nn.GELU(),
            nn.LayerNorm(d),
        )

        # Positional embeddings (learned, over patches)
        self.pos_embed = nn.Parameter(torch.zeros(1, cfg.n_patches, 1, d))
        nn.init.trunc_normal_(self.pos_embed, std=0.02)

        # Asset identity embedding
        self.asset_embed = nn.Parameter(torch.zeros(1, 1, cfg.n_assets, d))
        nn.init.trunc_normal_(self.asset_embed, std=0.02)

        # Causal mask (registered buffer)
        mask = torch.triu(torch.ones(cfg.n_patches, cfg.n_patches), diagonal=1).bool()
        self.register_buffer("causal_mask", mask)

        # Stack of cross-asset/time blocks
        self.blocks = nn.ModuleList([
            CrossAssetTimeBlock(d, cfg.n_heads, cfg.d_ff, cfg.dropout, cfg.drop_path_rate)
            for _ in range(cfg.n_layers)
        ])
        self.norm = nn.LayerNorm(d)

        # Masked patch pretraining
        self.mask_token = nn.Parameter(torch.zeros(1, 1, 1, d))
        nn.init.trunc_normal_(self.mask_token, std=0.02)
        self.recon_head = nn.Linear(d, cfg.patch_len * cfg.n_asset_features)

        # Multi-horizon prediction head: outputs mean and log_var per (asset, horizon)
        self.head_mean = nn.Linear(d, cfg.n_horizons)
        self.head_logvar = nn.Linear(d, cfg.n_horizons)
        nn.init.zeros_(self.head_mean.weight)
        nn.init.zeros_(self.head_mean.bias)
        nn.init.zeros_(self.head_logvar.weight)
        nn.init.constant_(self.head_logvar.bias, -2.0)  # initial std ~0.37

        n_params = sum(p.numel() for p in self.parameters())
        print(f"[TradingTransformer] {n_params:,} params")

    def encode(
        self,
        asset_seq: torch.Tensor,
        global_seq: torch.Tensor,
        patch_mask: torch.Tensor | None = None,
    ) -> torch.Tensor:
        """
        Per-patch encoded features [B, n_patches, N, d].

        patch_mask: optional [B, n_patches, N] bool — True where patch is masked
            (embedding replaced with learned mask token).
        """
        B, T, N, _ = asset_seq.shape
        T_p = self.cfg.n_patches
        P = self.cfg.patch_len

        asset_seq = self.revin(asset_seq, mode="norm")
        x = self.patch_embed(asset_seq)  # [B, T_p, N, d]

        if patch_mask is not None:
            mask_tok = self.mask_token.expand_as(x)
            x = torch.where(patch_mask.unsqueeze(-1), mask_tok, x)

        g = global_seq.reshape(B, T_p, P * self.cfg.n_global_features)
        g = self.global_proj(g).unsqueeze(2)
        x = x + g + self.pos_embed + self.asset_embed

        for block in self.blocks:
            x = block(x, self.causal_mask)
        x = self.norm(x)
        return x

    def forward(self, asset_seq: torch.Tensor, global_seq: torch.Tensor):
        """
        asset_seq:  [B, T, N, F_asset]
        global_seq: [B, T, F_global]
        Returns:
          pred_mean:   [B, N, H]
          pred_logvar: [B, N, H]
        """
        x = self.encode(asset_seq, global_seq, patch_mask=None)
        last = x[:, -1, :, :]  # [B, N, d]

        pred_mean = self.head_mean(last)
        pred_logvar = self.head_logvar(last).clamp(min=-8.0, max=2.0)

        return pred_mean, pred_logvar

    def reconstruct(
        self,
        asset_seq: torch.Tensor,
        global_seq: torch.Tensor,
        patch_mask: torch.Tensor,
    ) -> torch.Tensor:
        """Pretraining: predict patch features at all patch positions; use mask for loss."""
        x = self.encode(asset_seq, global_seq, patch_mask=patch_mask)
        return self.recon_head(x)  # [B, n_patches, N, P*F]


if __name__ == "__main__":
    cfg = ModelConfig()
    model = TradingTransformer(cfg)
    B = 4
    asset_seq = torch.randn(B, cfg.seq_len, cfg.n_assets, cfg.n_asset_features)
    global_seq = torch.randn(B, cfg.seq_len, cfg.n_global_features)
    target = torch.randn(B, cfg.n_assets, cfg.n_horizons) * 0.01
    mask = torch.ones(B, cfg.n_assets, cfg.n_horizons)
    mean, logvar = model(asset_seq, global_seq)
    print(f"mean: {mean.shape}  logvar: {logvar.shape}")
    losses = trading_loss(mean, logvar, target, mask, cfg)
    print(f"loss: {losses['loss'].item():.4f}")