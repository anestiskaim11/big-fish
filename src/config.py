"""
Minimal config: loads repo-root ``.env.local`` for scripts that need ``DATABASE_URL`` etc.
PPO training uses ``rl/ai_trading_system.Config`` (see src/rl/); the ``ModelConfig`` below
is for the experimental supervised model at ``prev/model_supervised.py`` only.
"""

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Tuple


def _parse_simple_env_line(line: str) -> Optional[Tuple[str, str]]:
    s = line.strip()
    if not s or s.startswith("#"):
        return None
    if s.startswith("export "):
        s = s[7:].strip()
    if "=" not in s:
        return None
    key, _, rest = s.partition("=")
    key = key.strip()
    if not key:
        return None
    val = rest.strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
        val = val[1:-1]
    return (key, val)


def _load_env_local() -> None:
    path = Path(__file__).resolve().parent.parent / ".env.local"
    if not path.is_file():
        return
    try:
        from dotenv import load_dotenv

        load_dotenv(path, override=False)
        return
    except ImportError:
        pass
    text = path.read_text(encoding="utf-8")
    if text.startswith("\ufeff"):
        text = text[1:]
    for raw in text.splitlines():
        parsed = _parse_simple_env_line(raw)
        if parsed:
            k, v = parsed
            os.environ.setdefault(k, v)


_load_env_local()


@dataclass
class ModelConfig:
    """Supervised ``prev/model_supervised.py`` only."""

    n_assets: int = 12
    n_asset_features: int = 12
    n_global_features: int = 12
    seq_len: int = 96
    patch_len: int = 4
    horizons: List[int] = field(default_factory=lambda: [4, 8, 12])
    d_model: int = 256
    n_heads: int = 8
    n_layers: int = 8
    d_ff: int = 1024
    dropout: float = 0.3
    drop_path_rate: float = 0.1
    w_return: float = 1.0
    w_direction: float = 0.5
    w_uncertainty: float = 0.1
    rank_loss_weight: float = 0.2

    @property
    def n_patches(self) -> int:
        assert self.seq_len % self.patch_len == 0
        return self.seq_len // self.patch_len

    @property
    def n_horizons(self) -> int:
        return len(self.horizons)
