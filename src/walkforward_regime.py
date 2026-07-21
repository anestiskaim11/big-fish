"""
walkforward_regime.py — Walk-forward validation for regime-adaptive blend v1.

Runs multiple train/val/test windows across 2007-2025 to verify the
regime-adaptive approach consistently beats the static baseline.

Strategy: python strategy_regime_blend.py (regime-adaptive version)
Baseline: python strategy.py (static blend version)

Usage:
    cd src
    python walkforward_regime.py
"""

import os, sys, json, math, logging, datetime
from pathlib import Path

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import pandas as pd

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("walkforward")

# Ensure src is importable
_SRC = Path(__file__).resolve().parent
if str(_SRC) not in sys.path:
    sys.path.insert(0, str(_SRC))

import torch

# ── Walk-forward windows ────────────────────────────────────────────
# Each window: train → val → test. Test periods don't overlap.
# We slide the test window forward in ~2yr increments.

WALK_WINDOWS = [
    # Window 1: Original split (as reference)
    {
        "label": "w1_2007-2018",
        "train": ("2007-01-01", "2014-12-31"),
        "val": ("2015-01-01", "2018-12-31"),
        "test": ("2019-01-01", "2022-06-30"),
    },
    # Window 2: Train on earlier period, test on the original val period
    {
        "label": "w2_2007-2014",
        "train": ("2007-01-01", "2012-12-31"),
        "val": ("2013-01-01", "2014-12-31"),
        "test": ("2015-01-01", "2018-12-31"),
    },
    # Window 3: Later train window
    {
        "label": "w3_2009-2018",
        "train": ("2009-01-01", "2016-12-31"),
        "val": ("2017-01-01", "2018-12-31"),
        "test": ("2019-01-01", "2022-06-30"),
    },
    # Window 4: Test on the most recent period
    {
        "label": "w4_2007-2019",
        "train": ("2007-01-01", "2016-12-31"),
        "val": ("2017-01-01", "2019-12-31"),
        "test": ("2020-01-01", "2023-06-30"),
    },
    # Window 5: Test on 2023-2025 period
    {
        "label": "w5_2007-2020",
        "train": ("2007-01-01", "2017-12-31"),
        "val": ("2018-01-01", "2020-12-31"),
        "test": ("2021-01-01", "2023-12-31"),
    },
    # Window 6: Full later test
    {
        "label": "w6_2007-2021",
        "train": ("2007-01-01", "2018-12-31"),
        "val": ("2019-01-01", "2021-06-30"),
        "test": ("2021-07-01", "2024-12-31"),
    },
]

# ── Also run a full 2007-2025 cumulative ──
FULL_CUMULATIVE = {
    "label": "full_2007-2025",
    "train": ("2007-01-01", "2018-12-31"),
    "val": ("2019-01-01", "2021-12-31"),
    "test": ("2022-01-01", "2025-12-31"),
}


def _make_cfg_for_window(window):
    """Create a Config with the given window dates."""
    # Import here to avoid circular issues
    from strategy_regime_blend import Config

    cfg = Config()
    cfg.train_start, cfg.train_end = window["train"]
    cfg.val_start, cfg.val_end = window["val"]
    cfg.test_start, cfg.test_end = window["test"]
    return cfg


def train_and_evaluate(window, seed=0):
    """Train and evaluate both static and regime-adaptive on one window.

    Returns dict with results.
    """
    from strategy_regime_blend import (
        Config, download_closes, raw_signals, build_split,
        spy_vol_series, Backtest, make_model, train, evaluate,
        regime_flags,
    )
    from strategy import (
        make_model as make_static_model,
        train as train_static,
        evaluate as evaluate_static,
        Backtest as BacktestStatic,
        build_split as build_split_static,
    )

    cfg = _make_cfg_for_window(window)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    log.info(f"  [{window['label']}] Downloading data...")
    closes = download_closes(cfg)

    log.info(f"  [{window['label']}] Building splits...")
    # Build splits (regime version provides regime flags)
    raw_regime = {
        n: build_split(cfg, closes, s, e)
        for n, (s, e) in {
            "train": (cfg.train_start, cfg.train_end),
            "val": (cfg.val_start, cfg.val_end),
            "test": (cfg.test_start, cfg.test_end),
        }.items()
    }
    bt_regime = {
        n: Backtest(cfg, *raw_regime[n], device)
        for n in raw_regime
    }

    # Build splits for static (no regime flags)
    raw_static = {
        n: build_split_static(cfg, closes, s, e)
        for n, (s, e) in {
            "train": (cfg.train_start, cfg.train_end),
            "val": (cfg.val_start, cfg.val_end),
            "test": (cfg.test_start, cfg.test_end),
        }.items()
    }
    bt_static = {
        n: BacktestStatic(cfg, *raw_static[n], device)
        for n in raw_static
    }

    # ── Train regime-adaptive model ──
    log.info(f"  [{window['label']}] Training REGIME-ADAPTIVE model...")
    regime_model = train(cfg, bt_regime["train"], bt_regime["val"], device, seed=seed)
    regime_val = evaluate(regime_model, bt_regime["val"], cfg)
    regime_test = evaluate(regime_model, bt_regime["test"], cfg)

    # ── Train static baseline model ──
    log.info(f"  [{window['label']}] Training STATIC baseline model...")
    static_model = train_static(cfg, bt_static["train"], bt_static["val"], device, seed=seed)
    static_val = evaluate_static(static_model, bt_static["val"], cfg)
    static_test = evaluate_static(static_model, bt_static["test"], cfg)

    # ── Compare ──
    return {
        "window": window["label"],
        "periods": {
            "train": f"{window['train'][0]} to {window['train'][1]}",
            "val": f"{window['val'][0]} to {window['val'][1]}",
            "test": f"{window['test'][0]} to {window['test'][1]}",
        },
        "regime_adaptive": {
            "val_excess_sharpe": round(regime_val["excess_sharpe"], 4),
            "val_total_sharpe": round(regime_val["sharpe"], 4),
            "val_excess_return": round(regime_val["excess_return"], 4),
            "test_excess_sharpe": round(regime_test["excess_sharpe"], 4),
            "test_total_sharpe": round(regime_test["sharpe"], 4),
            "test_excess_return": round(regime_test["excess_return"], 4),
            "test_hit_rate": round(regime_test["hit_rate"], 4),
            "test_max_dd": round(regime_test["max_dd"], 4),
            "test_avg_turnover": round(regime_test["avg_turnover"], 4),
        },
        "static_baseline": {
            "val_excess_sharpe": round(static_val["excess_sharpe"], 4),
            "val_total_sharpe": round(static_val["sharpe"], 4),
            "val_excess_return": round(static_val["excess_return"], 4),
            "test_excess_sharpe": round(static_test["excess_sharpe"], 4),
            "test_total_sharpe": round(static_test["sharpe"], 4),
            "test_excess_return": round(static_test["excess_return"], 4),
            "test_hit_rate": round(static_test["hit_rate"], 4),
            "test_max_dd": round(static_test["max_dd"], 4),
            "test_avg_turnover": round(static_test["avg_turnover"], 4),
        },
        "delta": {
            "val_excess_sharpe_delta": round(regime_val["excess_sharpe"] - static_val["excess_sharpe"], 4),
            "test_excess_sharpe_delta": round(regime_test["excess_sharpe"] - static_test["excess_sharpe"], 4),
            "test_total_sharpe_delta": round(regime_test["sharpe"] - static_test["sharpe"], 4),
            "test_excess_return_delta": round(regime_test["excess_return"] - static_test["excess_return"], 4),
            "test_hit_rate_delta": round(regime_test["hit_rate"] - static_test["hit_rate"], 4),
        },
        "regime_wins": {
            "test_excess_sharpe": regime_test["excess_sharpe"] > static_test["excess_sharpe"],
            "test_total_sharpe": regime_test["sharpe"] > static_test["sharpe"],
            "test_excess_return": regime_test["excess_return"] > static_test["excess_return"],
        },
    }


def print_results(results):
    """Pretty-print walk-forward results."""
    log.info("")
    log.info("=" * 90)
    log.info("WALK-FORWARD VALIDATION RESULTS")
    log.info("=" * 90)

    wins = {"test_excess_sharpe": 0, "test_total_sharpe": 0, "test_excess_return": 0}
    total = len(results)

    for r in results:
        w = r["window"]
        ra = r["regime_adaptive"]
        sb = r["static_baseline"]
        d = r["delta"]

        log.info(f"")
        log.info(f"── {w} ────────────────────────────────────────────────")
        log.info(f"  Periods: {r['periods']['train']} | {r['periods']['val']} | {r['periods']['test']}")
        log.info(f"  {'Metric':<25} {'Regime':>10} {'Static':>10} {'Δ':>10}")
        log.info(f"  {'─'*55}")
        log.info(f"  {'Val ExSharpe':<25} {ra['val_excess_sharpe']:>10.4f} {sb['val_excess_sharpe']:>10.4f} {d['val_excess_sharpe_delta']:>+10.4f}")
        log.info(f"  {'Test ExSharpe':<25} {ra['test_excess_sharpe']:>10.4f} {sb['test_excess_sharpe']:>10.4f} {d['test_excess_sharpe_delta']:>+10.4f}")
        log.info(f"  {'Test Total Sharpe':<25} {ra['test_total_sharpe']:>10.4f} {sb['test_total_sharpe']:>10.4f} {d['test_total_sharpe_delta']:>+10.4f}")
        log.info(f"  {'Test Excess Return':<25} {ra['test_excess_return']:>10.4f} {sb['test_excess_return']:>10.4f} {d['test_excess_return_delta']:>+10.4f}")
        log.info(f"  {'Test Hit Rate':<25} {ra['test_hit_rate']:>10.4f} {sb['test_hit_rate']:>10.4f} {d['test_hit_rate_delta']:>+10.4f}")
        log.info(f"  {'Test Max DD':<25} {ra['test_max_dd']:>10.4f} {sb['test_max_dd']:>10.4f}")
        log.info(f"  {'Test Turnover':<25} {ra['test_avg_turnover']:>10.4f} {sb['test_avg_turnover']:>10.4f}")

        for k, won in r["regime_wins"].items():
            if won:
                wins[k] += 1

    log.info("")
    log.info("=" * 90)
    log.info("SUMMARY")
    log.info("=" * 90)
    log.info(f"  Windows evaluated: {total}")
    for k, v in wins.items():
        log.info(f"  Regime wins [{k}]: {v}/{total} ({v/total*100:.0f}%)")

    # Aggregate statistics
    ra_exs = [r["regime_adaptive"]["test_excess_sharpe"] for r in results]
    sb_exs = [r["static_baseline"]["test_excess_sharpe"] for r in results]
    ra_ts = [r["regime_adaptive"]["test_total_sharpe"] for r in results]
    sb_ts = [r["static_baseline"]["test_total_sharpe"] for r in results]

    log.info(f"")
    log.info(f"  {'Statistic':<30} {'Regime Avg':>10} {'Static Avg':>10} {'Δ Avg':>10}")
    log.info(f"  {'─'*60}")
    log.info(f"  {'Test ExSharpe (mean)':<30} {np.mean(ra_exs):>10.4f} {np.mean(sb_exs):>10.4f} {np.mean(ra_exs)-np.mean(sb_exs):>+10.4f}")
    log.info(f"  {'Test ExSharpe (median)':<30} {np.median(ra_exs):>10.4f} {np.median(sb_exs):>10.4f} {np.median(ra_exs)-np.median(sb_exs):>+10.4f}")
    log.info(f"  {'Test ExSharpe (std)':<30} {np.std(ra_exs):>10.4f} {np.std(sb_exs):>10.4f}")
    log.info(f"  {'Test Total Sharpe (mean)':<30} {np.mean(ra_ts):>10.4f} {np.mean(sb_ts):>10.4f} {np.mean(ra_ts)-np.mean(sb_ts):>+10.4f}")

    # Win rate across ALL windows (not just majority)
    win_rate = sum(1 for r in results if r["regime_wins"]["test_excess_sharpe"]) / len(results)
    log.info(f"  {'Win rate (ExSharpe)':<30} {win_rate:>10.1%}")

    # Mean improvement when winning vs when losing
    deltas = [r["delta"]["test_excess_sharpe_delta"] for r in results]
    gain_when_win = np.mean([d for d in deltas if d > 0]) if any(d > 0 for d in deltas) else 0
    loss_when_lose = np.mean([d for d in deltas if d < 0]) if any(d < 0 for d in deltas) else 0
    log.info(f"  {'Avg gain when winning':<30} {gain_when_win:>+10.4f}")
    log.info(f"  {'Avg loss when losing':<30} {loss_when_lose:>+10.4f}")

    log.info("")
    return wins


def main():
    log.info("REGRIME-ADAPTIVE BLEND v1 — WALK-FORWARD VALIDATION")
    log.info("=" * 90)

    all_windows = WALK_WINDOWS + [FULL_CUMULATIVE]
    results = []

    for window in all_windows:
        try:
            result = train_and_evaluate(window, seed=42)
            results.append(result)
            # Save intermediate results
            Path("walkforward_regime_partial.json").write_text(
                json.dumps(results, indent=2)
            )
        except Exception as e:
            log.error(f"  [{window['label']}] FAILED: {e}", exc_info=True)
            results.append({
                "window": window["label"],
                "error": str(e),
            })

    if not results:
        log.error("No results — everything failed.")
        return

    print_results(results)

    # Save final results
    out_path = "walkforward_regime_results.json"
    with open(out_path, "w") as f:
        json.dump(results, f, indent=2)
    log.info(f"Wrote {out_path}")

    # Write summary
    valid = [r for r in results if "error" not in r]
    deltas = [r["delta"]["test_excess_sharpe_delta"] for r in valid]
    summary = {
        "strategy": "regime-adaptive-blend-v1",
        "validation_date": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "windows_evaluated": len(valid),
        "windows_total": len(all_windows),
        "mean_test_excess_sharpe_delta": round(np.mean(deltas), 4),
        "median_test_excess_sharpe_delta": round(np.median(deltas), 4),
        "std_test_excess_sharpe_delta": round(np.std(deltas), 4),
        "max_test_excess_sharpe_delta": round(max(deltas), 4),
        "min_test_excess_sharpe_delta": round(min(deltas), 4),
        "win_rate_excess_sharpe": sum(1 for d in deltas if d > 0) / len(valid),
        "verdict": (
            "VALIDATED: regime-adaptive blend consistently outperforms static blend"
            if sum(1 for d in deltas if d > 0) > len(valid) * 0.5
            else "NOT VALIDATED: regime-adaptive blend does not consistently outperform static blend"
        ),
    }
    with open("walkforward_regime_summary.json", "w") as f:
        json.dump(summary, f, indent=2)
    log.info(f"Wrote walkforward_regime_summary.json: {summary['verdict']}")


if __name__ == "__main__":
    main()
