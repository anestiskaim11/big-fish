"""
Modal inference API for the final long-only momentum strategy (strategy.py).

Loads learned weights from `final_weights.json`, takes raw OHLCV for the 16
tickers in the strategy universe, and returns per-ticker agent scores, combiner
weights, the combined tilt, and final portfolio weights in the legacy ensemble
response shape expected by run-ai-trading and the frontend.

Deploy:
    modal deploy api.py

Local smoke test (synthesizes 320 days of OHLCV and calls the remote class):
    modal run api.py
"""

from __future__ import annotations

import modal


# ─────────────────────────────────────────────
# Image
# ─────────────────────────────────────────────

image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install("numpy", "pandas", "fastapi[standard]")
    .add_local_file("src/strategy.py", "/root/strategy.py")
    .add_local_file("final_weights.json", "/root/final_weights.json")
)

app = modal.App("bigfish-ensemble-inference", image=image)


# ─────────────────────────────────────────────
# Inference class
# ─────────────────────────────────────────────


@app.cls(scaledown_window=300)
class Ensemble:
    @modal.enter()
    def load(self) -> None:
        """Load strategy weights once per container."""
        import sys

        sys.path.insert(0, "/root")
        from strategy import load_strategy  # type: ignore

        self.strategy = load_strategy("/root/final_weights.json")
        self.symbols = self.strategy["universe"]
        self.min_bars = self.strategy["inference_spec"]["min_history_days"]
        self.max_tilt = self.strategy["inference_spec"]["max_tilt"]
        self.zscore_clip = self.strategy["inference_spec"]["cross_sectional_zscore"]["clip"]
        print(
            f"Strategy loaded: {len(self.symbols)} tickers, "
            f"min_bars={self.min_bars}, max_tilt={self.max_tilt}"
        )

    def _to_legacy_response(
        self,
        weights: dict[str, float],
        diagnostics: dict,
    ) -> dict:
        """Map strategy outputs to the legacy ensemble JSON contract."""
        blend = self.strategy["learned_parameters"]["blend"]
        w0 = abs(blend["mom_12_1"])
        w1 = abs(blend["mom_21d"])
        w2 = abs(blend["vol_20d"]) + abs(blend["trend_sma50"])
        total = w0 + w1 + w2

        as_of = str(diagnostics["as_of"])[:10]
        clip = self.zscore_clip
        max_tilt = self.max_tilt

        ticker_rows = []
        for sym in self.symbols:
            zs = diagnostics["signal_zscores"][sym]
            agent0 = max(-1.0, min(1.0, zs["mom_12_1"] / clip))
            agent1 = max(-1.0, min(1.0, zs["mom_21d"] / clip))
            agent2 = max(-1.0, min(1.0, (zs["vol_20d"] + zs["trend_sma50"]) / (2.0 * clip)))
            combined = max(-1.0, min(1.0, diagnostics["tilt"][sym] / max_tilt))
            ticker_rows.append(
                {
                    "symbol": sym,
                    "agent0_score": float(agent0),
                    "agent1_score": float(agent1),
                    "agent2_score": float(agent2),
                    "combined_score": float(combined),
                    "portfolio_weight": float(weights[sym]),
                }
            )

        return {
            "as_of": as_of,
            "combiner_weights": {
                "agent0": float(w0 / total),
                "agent1": float(w1 / total),
                "agent2": float(w2 / total),
            },
            "cash_weight": 0.0,
            "tickers": ticker_rows,
        }

    def _run_inference(self, payload: dict) -> dict:
        """Validate payload, run the strategy, and return a JSON-serializable result."""
        import pandas as pd
        from fastapi import HTTPException

        from strategy import compute_weights  # type: ignore

        if not isinstance(payload, dict) or "ohlcv" not in payload:
            raise HTTPException(
                status_code=400, detail="payload must be {'ohlcv': {symbol: [...]}}"
            )

        ohlcv = payload["ohlcv"]
        if not isinstance(ohlcv, dict):
            raise HTTPException(status_code=400, detail="'ohlcv' must be an object")

        expected = set(self.symbols)
        provided = set(ohlcv.keys())
        if provided != expected:
            missing = sorted(expected - provided)
            extra = sorted(provided - expected)
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "ohlcv keys must equal strategy universe",
                    "missing": missing,
                    "extra": extra,
                    "expected": sorted(expected),
                },
            )

        min_bars = self.min_bars
        required_cols = {"date", "open", "high", "low", "close", "volume"}
        data: dict[str, pd.DataFrame] = {}
        for sym, rows in ohlcv.items():
            if not isinstance(rows, list) or len(rows) < min_bars:
                raise HTTPException(
                    status_code=400,
                    detail=f"{sym}: need at least {min_bars} OHLCV rows, got "
                    f"{len(rows) if isinstance(rows, list) else 'non-list'}",
                )
            df = pd.DataFrame(rows)
            missing_cols = required_cols - set(df.columns)
            if missing_cols:
                raise HTTPException(
                    status_code=400,
                    detail=f"{sym}: missing columns {sorted(missing_cols)}",
                )
            df["date"] = pd.to_datetime(df["date"])
            df = df.drop_duplicates(subset=["date"]).sort_values("date").reset_index(drop=True)
            data[sym] = df

        common = set(data[self.symbols[0]]["date"])
        for sym in self.symbols[1:]:
            common &= set(data[sym]["date"])
        if len(common) < min_bars:
            raise HTTPException(
                status_code=400,
                detail=f"need >= {min_bars} dates shared by all tickers, got {len(common)}",
            )
        dates = pd.DatetimeIndex(sorted(common))

        closes = pd.DataFrame(
            {sym: data[sym].set_index("date").loc[dates, "close"].astype(float) for sym in self.symbols},
            index=dates,
        )

        try:
            weights, diagnostics = compute_weights(self.strategy, closes)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        return self._to_legacy_response(weights, diagnostics)

    @modal.method()
    def predict(self, payload: dict) -> dict:
        """Modal-callable inference (used by the local entrypoint and other Modal apps)."""
        return self._run_inference(payload)

    @modal.fastapi_endpoint(method="POST", docs=True)
    def web_predict(self, payload: dict) -> dict:
        """HTTP POST inference endpoint. Same payload + response shape as `predict`."""
        return self._run_inference(payload)


# ─────────────────────────────────────────────
# Local smoke test
# ─────────────────────────────────────────────


def _synthesize_payload(symbols: list[str], n_days: int = 320, seed: int = 7) -> dict:
    """Generate a deterministic synthetic OHLCV payload covering all tickers."""
    import numpy as np
    import pandas as pd

    rng = np.random.default_rng(seed)
    dates = pd.bdate_range(end=pd.Timestamp.today().normalize(), periods=n_days)

    ohlcv: dict[str, list[dict]] = {}
    for sym in symbols:
        start = float(rng.uniform(50, 400))
        log_rets = rng.normal(loc=0.0003, scale=0.015, size=n_days)
        close = start * np.exp(np.cumsum(log_rets))
        intraday = np.abs(rng.normal(scale=0.01, size=n_days))
        high = close * (1.0 + intraday)
        low = close * (1.0 - intraday)
        open_ = close * (1.0 + rng.normal(scale=0.005, size=n_days))
        volume = rng.integers(1_000_000, 50_000_000, size=n_days)
        ohlcv[sym] = [
            {
                "date": d.strftime("%Y-%m-%d"),
                "open": float(o),
                "high": float(h),
                "low": float(l),
                "close": float(c),
                "volume": int(v),
            }
            for d, o, h, l, c, v in zip(dates, open_, high, low, close, volume)
        ]
    return {"ohlcv": ohlcv}


@app.local_entrypoint()
def smoke_test():
    """Synthesize 320 days of OHLCV for all tickers and print the prediction."""
    import json

    with open("final_weights.json") as f:
        symbols = json.load(f)["universe"]
    payload = _synthesize_payload(symbols)
    result = Ensemble().predict.remote(payload)
    print(json.dumps(result, indent=2))
