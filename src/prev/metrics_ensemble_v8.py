"""Performance metrics (Sharpe, Sortino, hit rate, alpha, beta) used by the archived
``eval_ensemble_v8.py``. Self-contained (pure numpy) — still importable on its own even
though its pairing script is not runnable against the current v9 RL model."""

from __future__ import annotations

from typing import Any, Dict, Sequence, Union

import numpy as np

ArrayLike = Union[Sequence[float], np.ndarray]


def _sample_std(arr: np.ndarray) -> float:
    if len(arr) < 2:
        return 0.0
    return float(np.std(arr, ddof=1))


def compute_performance_metrics(
    port_rets: ArrayLike,
    bm_rets: ArrayLike,
    spy_rets: ArrayLike,
    bars_per_year: int = 252,
    initial_equity: float = 100_000.0,
) -> Dict[str, Any]:
    """Bar-level metrics; annualization uses ``bars_per_year`` (252 for daily)."""
    port = np.asarray(port_rets, dtype=np.float64)
    bm = np.asarray(bm_rets, dtype=np.float64)
    spy = np.asarray(spy_rets, dtype=np.float64)
    n = int(min(len(port), len(bm), len(spy)))
    empty: Dict[str, Any] = {
        "return": 0.0,
        "bm_return": 0.0,
        "excess_return": 0.0,
        "sharpe": 0.0,
        "excess_sharpe": 0.0,
        "sortino": 0.0,
        "hit_rate": 0.0,
        "alpha": 0.0,
        "beta": 0.0,
        "max_dd": 0.0,
        "equity": initial_equity,
    }
    if n == 0:
        return empty

    port = port[:n]
    bm = bm[:n]
    spy = spy[:n]
    excesses = port - bm

    eq = float(initial_equity)
    bm_eq = float(initial_equity)
    peak = eq
    max_dd = 0.0
    for r in port:
        eq *= 1.0 + r
        peak = max(peak, eq)
        max_dd = max(max_dd, (peak - eq) / max(peak, 1e-8))
    for r in bm:
        bm_eq *= 1.0 + r

    ann = np.sqrt(float(bars_per_year))
    p_std = _sample_std(port)
    sharpe = float(port.mean() / (p_std + 1e-12) * ann) if p_std > 1e-12 else 0.0
    ex_std = _sample_std(excesses)
    excess_sharpe = float(excesses.mean() / (ex_std + 1e-12) * ann) if ex_std > 1e-12 else 0.0
    downside = port[port < 0]
    down_std = _sample_std(downside) if len(downside) > 2 else 0.001
    sortino = float(port.mean() / (down_std + 1e-12) * ann)
    hit_rate = float((excesses > 0).mean())
    alpha = float((port.mean() - bm.mean()) * float(bars_per_year))

    if n > 1:
        port_mean = float(port.mean())
        spy_mean = float(spy.mean())
        covariance = float(
            np.sum((port - port_mean) * (spy - spy_mean)) / (n - 1)
        )
        spy_var = float(np.sum((spy - spy_mean) ** 2) / (n - 1))
        beta = float(covariance / spy_var) if spy_var > 1e-18 else 1.0
    else:
        beta = 1.0

    return {
        "return": (eq - initial_equity) / initial_equity,
        "bm_return": (bm_eq - initial_equity) / initial_equity,
        "excess_return": (eq - bm_eq) / max(bm_eq, 1e-8),
        "sharpe": sharpe,
        "excess_sharpe": excess_sharpe,
        "sortino": sortino,
        "hit_rate": hit_rate,
        "alpha": alpha,
        "beta": beta,
        "max_dd": float(max_dd),
        "equity": eq,
    }


def split_ew_spy_returns(
    prices: np.ndarray,
    warmup: int,
    spy_idx: int,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Equal-weight, EW-as-benchmark, and SPY simple returns (aligned)."""
    p = prices[warmup:]
    p1 = prices[warmup + 1 :]
    ar = np.where(p[:-1] > 0, (p1 - p[:-1]) / p[:-1], 0.0)
    ew = ar.mean(axis=1).astype(np.float64)
    spy = np.where(p[:-1, spy_idx] > 0, ar[:, spy_idx], 0.0).astype(np.float64)
    return ew, ew, spy
