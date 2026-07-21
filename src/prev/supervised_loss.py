"""Losses for supervised ``model_supervised.TradingTransformer`` (experimental)."""

from __future__ import annotations

import torch
import torch.nn.functional as F


def cross_sectional_rank_loss(pred, target, mask):
    B, _, H = pred.shape
    pred_t = pred.transpose(1, 2)
    target_t = target.transpose(1, 2)
    mask_t = mask.transpose(1, 2)
    losses = []
    for b in range(B):
        for h in range(H):
            valid = mask_t[b, h] > 0
            if int(valid.sum()) < 3:
                continue
            p = pred_t[b, h][valid]
            y = target_t[b, h][valid]
            order = torch.argsort(y, descending=True)
            p_sorted = p[order]
            cumlogsumexp = torch.logcumsumexp(p_sorted.flip(0), dim=0).flip(0)
            losses.append((cumlogsumexp - p_sorted).mean())
    if not losses:
        return (pred * 0).sum()
    return torch.stack(losses).mean()


def trading_loss(pred_mean, pred_logvar, target_returns, target_mask, cfg):
    eps = 1e-8
    mask = target_mask.float()
    n_valid = mask.sum().clamp(min=1.0)
    huber = F.huber_loss(pred_mean, target_returns, delta=0.5, reduction="none")
    loss_return = (huber * mask).sum() / n_valid
    target_sign = torch.sign(target_returns)
    loss_direction = (F.softplus(-target_sign * pred_mean) * mask).sum() / n_valid
    var = pred_logvar.exp()
    nll = 0.5 * (pred_logvar + (target_returns - pred_mean) ** 2 / (var + eps))
    loss_uncertainty = (nll * mask).sum() / n_valid
    rank_w = getattr(cfg, "rank_loss_weight", 0.2)
    loss_rank = (
        cross_sectional_rank_loss(pred_mean, target_returns, mask)
        if rank_w > 0
        else (pred_mean * 0).sum()
    )
    total = (
        cfg.w_return * loss_return
        + getattr(cfg, "w_direction", 0.5) * loss_direction
        + 0.1 * loss_uncertainty
        + rank_w * loss_rank
    )
    return {
        "loss": total,
        "loss_return": loss_return.detach(),
        "loss_direction": loss_direction.detach(),
        "loss_uncertainty": loss_uncertainty.detach(),
        "loss_rank": loss_rank.detach(),
    }
