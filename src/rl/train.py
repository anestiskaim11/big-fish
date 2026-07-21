"""
train.py — Entry point for the v9 single-agent cross-sectional PPO trader.

Identical to ``python ai_trading_system.py``; both call ``run_training()`` in
``ai_trading_system.py``. There is no separate eval.py for this model — training
prints val/test Sharpe/excess-Sharpe/hit-rate/drawdown/turnover every
``eval_every`` episodes and saves the best-val checkpoint as
``{save_prefix}_best.pt`` in the current directory.

Usage:
  cd src/rl
  python train.py
  python train.py --save_prefix v9 --seed 42
"""

from __future__ import annotations

import os

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import argparse
import sys
from pathlib import Path

_SRC = Path(__file__).resolve().parent
if str(_SRC) not in sys.path:
    sys.path.insert(0, str(_SRC))

from ai_trading_system import run_training


def main() -> None:
    p = argparse.ArgumentParser(description="Single-agent cross-sectional PPO trader (same as ai_trading_system)")
    p.add_argument("--save_prefix", type=str, default="v9")
    p.add_argument("--seed", type=int, default=None, help="Optional RNG seed for reproducibility")
    args = p.parse_args()
    run_training(save_prefix=args.save_prefix, seed=args.seed)


if __name__ == "__main__":
    main()
