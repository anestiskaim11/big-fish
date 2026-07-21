"""
eval_ensemble_v8.py — ARCHIVED, NON-FUNCTIONAL AS-IS.

Validation/test evaluator for the pre-v9 multi-reward PPO ensemble (multiple
PPOAgents — one per reward function — combined by a learned ScoreMatrixCombiner,
placed across devices by a DeviceManager). That implementation lived in
``ai_trading_system.py`` through commit ``c1236b5`` ("initial v8 model") and was
deleted when the module was rewritten for the v9 single-agent design (commit
``8d489b5``, "test v9"). The current RL trader lives in ``src/rl/ai_trading_system.py``
and does not expose the classes this file imports (``DeviceManager``,
``ScoreMatrixCombiner``, ``LogReturnReward``, ``SortinoReward``, ``evaluate_ensemble``,
``rollout_return_series``) — running this file will raise an ``ImportError``.

Kept for reference only. To resurrect it: `git show c1236b5:src/ai_trading_system.py`
to recover the matching model, and restore ``metrics_ensemble_v8.py``'s pairing (already
here). Matching checkpoints (``ensemble_v7*_agent{i}.pt`` / ``*_combiner.pt``) live in the
local, gitignored ``checkpoints/`` directory if present.

v9 does not need a separate eval script — ``rl/train.py`` prints val/test metrics inline.

Original usage (pre-v9):
  cd src
  python eval.py
  python eval.py --save_prefix ensemble_v8 --output_dir checkpoints --json ../eval_report.json
"""

from __future__ import annotations

import os

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import torch

_SRC = Path(__file__).resolve().parent
if str(_SRC) not in sys.path:
    sys.path.insert(0, str(_SRC))

from ai_trading_system import (
    Config,
    DeviceManager,
    DiffSharpeReward,
    ScoreMatrixCombiner,
    LogReturnReward,
    PPOAgent,
    SortinoReward,
    Trainer,
    evaluate_ensemble,
    rollout_return_series,
)
from metrics_ensemble_v8 import compute_performance_metrics, split_ew_spy_returns

log = logging.getLogger("eval")
BARS_PER_YEAR = 252
_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
_DEFAULT_CKPT_DIR = _REPO_ROOT / "checkpoints"


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Val/test metrics (canonical PPO stack)")
    p.add_argument("--save_prefix", type=str, default="ensemble_v8")
    p.add_argument(
        "--output_dir",
        type=str,
        default=str(_DEFAULT_CKPT_DIR),
        help="Directory with {prefix}_agent{i}.pt and {prefix}_combiner.pt (default: repo checkpoints/).",
    )
    p.add_argument(
        "--checkpoint",
        type=str,
        choices=("best", "hitrate", "both"),
        default="both",
    )
    p.add_argument("--json", type=str, default="", help="Optional path to write JSON results.")
    p.add_argument("--seed", type=int, default=None)
    return p.parse_args()


def _ckpt_path(output_dir: Path, name: str) -> Path:
    return output_dir / name


def checkpoint_exists(output_dir: Path, save_prefix: str, suffix: str) -> bool:
    return _ckpt_path(output_dir, f"{save_prefix}{suffix}_agent0.pt").is_file()


def resolve_checkpoint_dir(requested: str, save_prefix: str, suffix: str = "") -> Path:
    """
    Resolve checkpoint directory: explicit path, then cwd, then repo ``checkpoints/``.
    """
    name = f"{save_prefix}{suffix}_agent0.pt"
    candidates: List[Path] = []
    p = Path(requested)
    if p.is_absolute():
        candidates.append(p)
    else:
        candidates.append((Path.cwd() / p).resolve())
        candidates.append((_REPO_ROOT / p).resolve())
    candidates.append(_DEFAULT_CKPT_DIR.resolve())
    candidates.append((Path.cwd() / "checkpoints").resolve())

    seen: set[Path] = set()
    for cand in candidates:
        if cand in seen:
            continue
        seen.add(cand)
        if (cand / name).is_file():
            if cand != candidates[0]:
                log.info("Using checkpoints from %s", cand)
            return cand
    return candidates[0]


def build_agents(cfg: Config, dm: DeviceManager) -> tuple[List[PPOAgent], ScoreMatrixCombiner, torch.device, torch.device]:
    reward_fns = [LogReturnReward(), DiffSharpeReward(), SortinoReward()]
    names = ["LogRet", "DSharpe", "Sortino"]
    agents: List[PPOAgent] = []
    for i, (name, rfn) in enumerate(zip(names, reward_fns)):
        agents.append(PPOAgent(cfg, name, rfn, device=dm.get_agent_device(i)))
    combiner_dev = dm.get_combiner_device()
    ensemble_dev = dm.get_ensemble_device()
    combiner = ScoreMatrixCombiner(
        n_agents=len(agents),
        n_assets=cfg.n_sym,
        global_dim=cfg.global_feature_dim,
        tilt_scale_init=cfg.tilt_scale_init,
        tilt_scale_max=cfg.tilt_scale_max,
    ).to(combiner_dev)
    return agents, combiner, ensemble_dev, combiner_dev


def load_ensemble(
    agents: List[PPOAgent],
    combiner: ScoreMatrixCombiner,
    output_dir: Path,
    save_prefix: str,
    suffix: str,
    combiner_dev: torch.device,
) -> None:
    for i, agent in enumerate(agents):
        path = _ckpt_path(output_dir, f"{save_prefix}{suffix}_agent{i}.pt")
        agent.load(str(path))
    comb_path = _ckpt_path(output_dir, f"{save_prefix}{suffix}_combiner.pt")
    try:
        sd = torch.load(comb_path, map_location=combiner_dev, weights_only=True)
    except TypeError:
        sd = torch.load(comb_path, map_location=combiner_dev)
    combiner.load_state_dict(sd)


def metrics_for_env(
    agents: List[PPOAgent],
    combiner: ScoreMatrixCombiner,
    env,
    ensemble_dev: torch.device,
    ew_bm_for_excess: bool = True,
) -> Dict[str, float]:
    """Extended metrics; ``ew_bm_for_excess`` uses EW as benchmark for hit rate / alpha."""
    port, bm, spy = rollout_return_series(agents, combiner, env, ensemble_dev)
    bm_series = bm if ew_bm_for_excess else spy
    m = compute_performance_metrics(port, bm_series, spy, BARS_PER_YEAR)
    legacy = evaluate_ensemble(agents, combiner, env, ensemble_dev)
    m["excess_sharpe"] = legacy["excess_sharpe"]
    return m


def benchmark_metrics(env) -> Dict[str, float]:
    spy_idx = env.cfg.symbols.index("SPY") if "SPY" in env.cfg.symbols else 0
    ew, _, spy = split_ew_spy_returns(env.prices, env.warmup, spy_idx)
    return compute_performance_metrics(ew, spy, spy, BARS_PER_YEAR)


def _format_metrics(m: Dict[str, float]) -> str:
    return (
        f"ret={m.get('return', 0)*100:+.2f}%  "
        f"Sharpe={m.get('sharpe', 0):.2f}  Sortino={m.get('sortino', 0):.2f}  "
        f"Hit={m.get('hit_rate', 0)*100:.1f}%  "
        f"α={m.get('alpha', 0):.4f}  β={m.get('beta', 0):.2f}  "
        f"DD={m.get('max_dd', 0)*100:.1f}%"
    )


def print_section(title: str, splits: Dict[str, Dict[str, float]]) -> None:
    log.info("  [%s]", title)
    for split_name in ("val", "test"):
        log.info("    %-5s  %s", split_name.capitalize(), _format_metrics(splits[split_name]))


def main() -> None:
    args = parse_args()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
        datefmt="%H:%M:%S",
    )

    if args.seed is not None:
        from ai_trading_system import set_seed
        set_seed(args.seed)

    cfg = Config()
    trainer = Trainer(cfg)
    log.info("Loading market data …")
    data = trainer.load_data()
    envs = trainer.prepare_envs(data)
    va_env = envs["va_sel_env"]
    te_env = envs["te_env"]

    report: Dict[str, Any] = {
        "config": {
            "symbols": list(cfg.symbols),
            "train_start": cfg.train_start,
            "train_end": cfg.train_end,
            "val_start": cfg.val_start,
            "val_end": cfg.val_end,
            "test_start": cfg.test_start,
            "test_end": cfg.test_end,
        },
        "benchmark": {},
        "ensemble": {},
    }

    log.info("%s", "=" * 70)
    log.info("BENCHMARK (EW vs SPY for alpha/beta)")
    log.info("%s", "=" * 70)
    report["benchmark"] = {
        "val": benchmark_metrics(va_env),
        "test": benchmark_metrics(te_env),
    }
    print_section("benchmark", report["benchmark"])

    output_dir = resolve_checkpoint_dir(args.output_dir, args.save_prefix)
    suffixes: List[tuple[str, str]] = []
    if args.checkpoint in ("best", "both"):
        suffixes.append(("best", ""))
    if args.checkpoint in ("hitrate", "both"):
        suffixes.append(("hitrate", "_hitrate"))

    dm = DeviceManager()
    agents, combiner, ensemble_dev, combiner_dev = build_agents(cfg, dm)

    log.info("%s", "=" * 70)
    log.info("ENSEMBLE (saved checkpoints)")
    log.info("%s", "=" * 70)

    any_ckpt = False
    for label, suffix in suffixes:
        if not checkpoint_exists(output_dir, args.save_prefix, suffix):
            log.warning(
                "  Skipping %s — no %s (run train.py first).",
                label,
                _ckpt_path(output_dir, f"{args.save_prefix}{suffix}_agent0.pt"),
            )
            continue
        any_ckpt = True
        log.info("Loading %s …", label)
        load_ensemble(agents, combiner, output_dir, args.save_prefix, suffix, combiner_dev)
        report["ensemble"][label] = {
            "val": metrics_for_env(agents, combiner, va_env, ensemble_dev),
            "test": metrics_for_env(agents, combiner, te_env, ensemble_dev),
        }
        print_section(label, report["ensemble"][label])

    if not any_ckpt:
        log.warning("No checkpoints under %s", output_dir.resolve())

    if args.json:
        out_path = Path(args.json)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
        log.info("Wrote %s", out_path)

    log.info("%s", "=" * 70)


if __name__ == "__main__":
    main()
