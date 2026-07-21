"""
Download 1-minute OHLCV bars from Databento XNAS.ITCH for the training universe.

Universe (9 names + QQQ): AAPL, MSFT, NVDA, GOOGL, GOOG, AMZN, META, TSLA, AMD,
NFLX, and QQQ (Nasdaq-100 tracker).

Source of truth: 1m bars (saved as Parquet + raw DBN).
Derived: 15m bars (resampled, saved as Parquet) for optional downstream use.

Output Parquet can be used by optional supervised experiments under ``prev/``.
"""

import os
from pathlib import Path

import config  # loads repo-root .env.local into os.environ

import databento as db
import pandas as pd

# --- Config ---
DATASET = "XNAS.ITCH"
# 9 equity names (GOOGL + GOOG = Alphabet dual class) + QQQ
SYMBOLS = [
    "QQQ",   # Nasdaq-100
    "AAPL",
    "MSFT",
    "NVDA",
    "GOOGL",
    "AMZN",
    "META",
    "TSLA",
    "AMD",
    "NFLX",
]
START   = "2018-05-01"
END     = "2026-04-29"

OUT_DIR = Path("data/databento")
OUT_DIR.mkdir(parents=True, exist_ok=True)

RAW_DBN_PATH    = OUT_DIR / "ohlcv_1m_xnas_2018_2026.dbn.zst"
PARQUET_1M_PATH = OUT_DIR / "ohlcv_1m_xnas.parquet"
PARQUET_15M_PATH = OUT_DIR / "ohlcv_15m_xnas.parquet"


def main():
    api_key = os.environ.get("DATABENTO_API_KEY")
    if not api_key:
        raise RuntimeError(
            "DATABENTO_API_KEY is not set. Add it to .env.local at the repo root "
            "(or export it in your shell).",
        )

    client = db.Historical(api_key)

    # 1. Cost check — never pull without knowing the bill.
    cost = client.metadata.get_cost(
        dataset=DATASET,
        symbols=SYMBOLS,
        schema="ohlcv-1m",
        start=START,
        end=END,
        stype_in="raw_symbol",
    )
    print(f"Estimated cost for {len(SYMBOLS)} symbols × {START}→{END}: ${cost:.4f}")

    # Optional safety: bail if cost is unexpectedly high
    if cost > 30.0:
        raise RuntimeError(f"Cost ${cost:.2f} exceeds safety threshold. Aborting.")

    # 2. Pull 1-minute bars (includes pre/post-market by default).
    print("Downloading 1-minute bars...")
    data = client.timeseries.get_range(
        dataset=DATASET,
        symbols=SYMBOLS,
        schema="ohlcv-1m",
        start=START,
        end=END,
        stype_in="raw_symbol",
    )

    # 3. Save raw DBN (the canonical, lossless format).
    data.to_file(RAW_DBN_PATH)
    print(f"Raw DBN saved → {RAW_DBN_PATH}")

    # 4. Convert to DataFrame and save as Parquet for analysis.
    df_1m = data.to_df()
    if df_1m.index.name == "ts_event":
        df_1m = df_1m.reset_index()

    # Keep only the columns we'll use
    keep_cols = ["ts_event", "symbol", "open", "high", "low", "close", "volume"]
    df_1m = df_1m[keep_cols].sort_values(["symbol", "ts_event"]).reset_index(drop=True)

    df_1m.to_parquet(PARQUET_1M_PATH, compression="zstd", index=False)
    print(f"1m Parquet saved  → {PARQUET_1M_PATH}  ({len(df_1m):,} rows)")

    # 5. Resample 1m → 15m for training features.
    print("Resampling 1m → 15m...")
    df_15m = resample_to_15m(df_1m)
    df_15m.to_parquet(PARQUET_15M_PATH, compression="zstd", index=False)
    print(f"15m Parquet saved → {PARQUET_15M_PATH} ({len(df_15m):,} rows)")

    # 6. Quick sanity report.
    print("\n=== Coverage by symbol ===")
    print(
        df_15m.groupby("symbol")
              .agg(bars=("ts_event", "size"),
                   first=("ts_event", "min"),
                   last=("ts_event",  "max"))
    )


def resample_to_15m(df_1m: pd.DataFrame) -> pd.DataFrame:
    """
    Resample 1-minute bars to 15-minute bars per symbol.

    Wall-clock alignment: bars start at :00, :15, :30, :45 (UTC).
    Empty bars (no trades during the 15m window) are dropped.
    """
    df = df_1m.copy()
    df["ts_event"] = pd.to_datetime(df["ts_event"], utc=True)
    df = df.set_index("ts_event").sort_index()

    agg = {
        "open":   "first",
        "high":   "max",
        "low":    "min",
        "close":  "last",
        "volume": "sum",
    }

    df_15m = (
        df.groupby("symbol")
          .resample("15min", label="left", closed="left")
          .agg(agg)
          .dropna(subset=["open"])    # drop windows with no trades
          .reset_index()
    )

    # Reorder columns to match the 1m schema
    return df_15m[["ts_event", "symbol", "open", "high", "low", "close", "volume"]]


if __name__ == "__main__":
    main()