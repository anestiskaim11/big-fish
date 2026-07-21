"""
Backtesting Engine for AI Trading Agent
=========================================
Replays historical data through your Phase 1 & Phase 2 strategies
without touching any brokerage API. Produces detailed analytics,
equity curves, and per-strategy attribution.

Setup:
  pip install pandas numpy ta scipy scikit-learn matplotlib yfinance

Usage:
  python backtester.py

  Or import and use programmatically:
    from backtester import Backtester, BacktestConfig
    bt = Backtester(BacktestConfig())
    results = bt.run()
    bt.print_report(results)
    bt.plot(results)
"""

import logging
import math
from datetime import datetime, timedelta
from dataclasses import dataclass, field
from typing import Optional, Dict, List, Tuple
from collections import defaultdict
from enum import Enum

import numpy as np
import pandas as pd
import urllib.request
import urllib.parse
import time

# Defer yfinance import to avoid ModuleNotFoundError when websockets<13
# (yfinance 1.1+ needs websockets.sync; alpaca-trade-api pins websockets<11)
def _get_yfinance():
    try:
        import yfinance as yf
        return yf
    except ModuleNotFoundError as e:
        if "websockets" in str(e) or "websockets.sync" in str(e):
            return None
        raise

import matplotlib
matplotlib.use("Agg")  # Non-interactive backend (safe for servers)
import matplotlib.pyplot as plt
import matplotlib.dates as mdates
from scipy import stats
from sklearn.linear_model import LinearRegression

from ta.momentum import RSIIndicator, StochasticOscillator
from ta.trend import MACD, EMAIndicator, SMAIndicator, ADXIndicator
from ta.volatility import BollingerBands, AverageTrueRange, KeltnerChannel
from ta.volume import OnBalanceVolumeIndicator


# ─────────────────────────────────────────────
# 1. CONFIGURATION
# ─────────────────────────────────────────────

@dataclass
class BacktestConfig:
    """All parameters for the backtest."""

    # Date range
    start_date: str = "2022-01-01"
    end_date: str = "2025-12-31"

    # Starting capital
    initial_capital: float = 100_000.0

    # Universe
    symbols: list = field(default_factory=lambda: [
        "AAPL", "MSFT", "GOOGL", "AMZN", "NVDA",
        "META", "TSLA", "JPM", "V", "SPY",
    ])

    # Transaction costs
    commission_per_share: float = 0.0     # Alpaca is commission-free
    slippage_pct: float = 0.0005          # 0.05% slippage per trade

    # Strategy parameters (same as Phase 2)
    rsi_period: int = 14
    rsi_oversold: float = 30.0
    rsi_overbought: float = 70.0
    macd_fast: int = 12
    macd_slow: int = 26
    macd_signal: int = 9
    sma_short: int = 20
    sma_long: int = 50
    bollinger_period: int = 20
    bollinger_std: float = 2.0

    # Mean reversion
    mr_zscore_entry: float = -2.0
    mr_lookback: int = 30

    # Breakout
    breakout_lookback: int = 20
    breakout_volume_mult: float = 1.5

    # Risk management
    max_position_pct: float = 0.10
    max_total_exposure: float = 0.80
    stop_loss_pct: float = 0.05
    take_profit_pct: float = 0.15
    max_correlation: float = 0.70
    trailing_stop_atr_mult: float = 2.5
    trailing_stop_activation: float = 0.03

    # Signal
    min_signal_confidence: float = 0.6

    # Kelly
    kelly_fraction: float = 0.25
    min_kelly_trades: int = 20
    kelly_cap: float = 0.15

    # Regime
    regime_sma_short: int = 50
    regime_sma_long: int = 200
    min_adx_trend: float = 25.0

    # Sector map
    sector_map: dict = field(default_factory=lambda: {
        "AAPL": "Technology", "MSFT": "Technology", "GOOGL": "Technology",
        "AMZN": "Consumer", "NVDA": "Technology", "META": "Technology",
        "TSLA": "Consumer", "JPM": "Financials", "V": "Financials",
        "SPY": "Index",
    })


# ─────────────────────────────────────────────
# 2. DATA MODELS
# ─────────────────────────────────────────────

class Direction(Enum):
    BUY = "BUY"
    SELL = "SELL"
    HOLD = "HOLD"

@dataclass
class Signal:
    symbol: str
    direction: Direction
    confidence: float
    strategy: str
    reasons: list
    indicators: dict

@dataclass
class Position:
    symbol: str
    shares: int
    entry_price: float
    entry_date: datetime
    strategy: str
    stop_loss: float
    take_profit: float
    trailing_stop: Optional[float] = None
    highest_price: float = 0.0

@dataclass
class Trade:
    symbol: str
    side: str
    shares: int
    price: float
    date: datetime
    strategy: str
    pnl: float = 0.0
    pnl_pct: float = 0.0
    hold_days: int = 0


# ─────────────────────────────────────────────
# 3. DATA LOADER
# ─────────────────────────────────────────────

def _download_yahoo_csv(symbol: str, start: str, end: str) -> pd.DataFrame:
    """Fallback: download OHLCV from Yahoo Finance CSV when yfinance is unavailable (e.g. websockets conflict)."""
    from io import StringIO
    start_ts = int(datetime.strptime(start, "%Y-%m-%d").timestamp())
    end_ts = int(datetime.strptime(end, "%Y-%m-%d").timestamp())
    url = (
        "https://query1.finance.yahoo.com/v7/finance/download/"
        f"{urllib.parse.quote(symbol)}?period1={start_ts}&period2={end_ts}&interval=1d&events=history"
    )
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode()
    if "Date" not in raw or raw.startswith("{"):
        return pd.DataFrame()
    df = pd.read_csv(StringIO(raw))
    df.columns = [c.lower() for c in df.columns]
    if "date" not in df.columns:
        return pd.DataFrame()
    df["date"] = pd.to_datetime(df["date"])
    df = df.rename(columns={"open": "open", "high": "high", "low": "low", "close": "close", "volume": "volume"})
    for col in ("open", "high", "low", "close", "volume"):
        if col not in df.columns:
            return pd.DataFrame()
    df = df[["date", "open", "high", "low", "close", "volume"]].dropna()
    df = df.sort_values("date").reset_index(drop=True)
    time.sleep(0.2)
    return df


class DataLoader:
    """Downloads and caches historical data via yfinance or Yahoo CSV fallback."""

    def __init__(self, config: BacktestConfig):
        self.config = config
        self.data: Dict[str, pd.DataFrame] = {}
        self.logger = logging.getLogger("DataLoader")
        self._yf = _get_yfinance()

    def load_all(self) -> Dict[str, pd.DataFrame]:
        """Download data for all symbols."""
        # Add buffer for indicator warmup
        warmup_start = (
            datetime.strptime(self.config.start_date, "%Y-%m-%d")
            - timedelta(days=300)
        ).strftime("%Y-%m-%d")

        for symbol in self.config.symbols:
            self.logger.info(f"Downloading {symbol}...")
            try:
                if self._yf is not None:
                    df = self._yf.download(
                        symbol,
                        start=warmup_start,
                        end=self.config.end_date,
                        progress=False,
                        auto_adjust=True,
                    )
                    if df.empty:
                        self.logger.warning(f"No data for {symbol}")
                        continue
                    if isinstance(df.columns, pd.MultiIndex):
                        df.columns = df.columns.get_level_values(0)
                    df = df.reset_index()
                    df.columns = [c.lower() for c in df.columns]
                    df["date"] = pd.to_datetime(df["date"])
                else:
                    df = _download_yahoo_csv(symbol, warmup_start, self.config.end_date)
                    if df.empty:
                        self.logger.warning(f"No data for {symbol}")
                        continue

                df = df.sort_values("date").reset_index(drop=True)
                self.data[symbol] = df
                self.logger.info(f"  {symbol}: {len(df)} bars loaded")

            except Exception as e:
                self.logger.error(f"Failed to load {symbol}: {e}")

        return self.data


# ─────────────────────────────────────────────
# 4. STRATEGY SIGNALS (Backtester versions)
# ─────────────────────────────────────────────

class BacktestStrategies:
    """
    All three strategies adapted for backtesting.
    Takes a DataFrame slice and returns signals without API calls.
    """

    def __init__(self, config: BacktestConfig):
        self.config = config

    def momentum_signal(self, symbol: str, df: pd.DataFrame) -> Optional[Signal]:
        """Phase 1 momentum strategy."""
        if len(df) < self.config.sma_long + 5:
            return None

        close = df["close"]
        high = df["high"]
        low = df["low"]
        volume = df["volume"]

        # Indicators
        rsi_val = RSIIndicator(close, self.config.rsi_period).rsi().iloc[-1]
        macd = MACD(close, self.config.macd_slow, self.config.macd_fast, self.config.macd_signal)
        macd_line = macd.macd().iloc[-1]
        macd_sig = macd.macd_signal().iloc[-1]
        macd_hist = macd.macd_diff().iloc[-1]
        sma_s = SMAIndicator(close, self.config.sma_short).sma_indicator().iloc[-1]
        sma_l = SMAIndicator(close, self.config.sma_long).sma_indicator().iloc[-1]
        ema_20 = EMAIndicator(close, 20).ema_indicator().iloc[-1]
        bb = BollingerBands(close, self.config.bollinger_period, self.config.bollinger_std)
        bb_pct = bb.bollinger_pband().iloc[-1]
        stoch_k = StochasticOscillator(high, low, close).stoch().iloc[-1]
        atr = AverageTrueRange(high, low, close).average_true_range().iloc[-1]
        vol_sma = volume.rolling(20).mean().iloc[-1]
        vol_ratio = volume.iloc[-1] / vol_sma if vol_sma > 0 else 1.0
        price = close.iloc[-1]

        indicators = {"price": price, "atr": atr, "rsi": rsi_val}

        buy_score, sell_score = 0.0, 0.0
        reasons_b, reasons_s = [], []

        if rsi_val < self.config.rsi_oversold:
            buy_score += 0.20; reasons_b.append(f"RSI={rsi_val:.0f}")
        elif rsi_val > self.config.rsi_overbought:
            sell_score += 0.20; reasons_s.append(f"RSI={rsi_val:.0f}")

        if macd_line > macd_sig and macd_hist > 0:
            buy_score += 0.25; reasons_b.append("MACD bullish")
        elif macd_line < macd_sig and macd_hist < 0:
            sell_score += 0.25; reasons_s.append("MACD bearish")

        if sma_s > sma_l:
            buy_score += 0.20; reasons_b.append("SMA uptrend")
        else:
            sell_score += 0.20; reasons_s.append("SMA downtrend")

        if bb_pct < 0.1:
            buy_score += 0.15; reasons_b.append("Low BB")
        elif bb_pct > 0.9:
            sell_score += 0.15; reasons_s.append("High BB")

        if vol_ratio > 1.5:
            buy_score *= 1.15; sell_score *= 1.15

        if stoch_k < 20:
            buy_score += 0.10
        elif stoch_k > 80:
            sell_score += 0.10

        if price > ema_20:
            buy_score += 0.10
        else:
            sell_score += 0.10

        if buy_score > sell_score and buy_score >= self.config.min_signal_confidence:
            return Signal(symbol, Direction.BUY, min(buy_score, 1.0),
                          "momentum", reasons_b, indicators)
        elif sell_score > buy_score and sell_score >= self.config.min_signal_confidence:
            return Signal(symbol, Direction.SELL, min(sell_score, 1.0),
                          "momentum", reasons_s, indicators)
        return None

    def mean_reversion_signal(self, symbol: str, df: pd.DataFrame) -> Optional[Signal]:
        """Phase 2 mean reversion strategy."""
        if len(df) < self.config.mr_lookback + 20:
            return None

        close = df["close"]
        high = df["high"]
        low = df["low"]

        rolling_mean = close.rolling(self.config.mr_lookback).mean()
        rolling_std = close.rolling(self.config.mr_lookback).std()
        zscore = ((close - rolling_mean) / rolling_std).iloc[-1]
        bb = BollingerBands(close, 20, 2)
        bb_pct = bb.bollinger_pband().iloc[-1]
        rsi_val = RSIIndicator(close, 14).rsi().iloc[-1]
        atr = AverageTrueRange(high, low, close).average_true_range().iloc[-1]
        price = close.iloc[-1]

        indicators = {"price": price, "atr": atr, "zscore": zscore}

        buy_score, sell_score = 0.0, 0.0
        reasons_b, reasons_s = [], []

        if zscore <= self.config.mr_zscore_entry:
            buy_score += 0.35; reasons_b.append(f"Z={zscore:.2f}")
        elif zscore >= abs(self.config.mr_zscore_entry):
            sell_score += 0.35; reasons_s.append(f"Z={zscore:.2f}")

        if bb_pct < 0.05:
            buy_score += 0.20; reasons_b.append("Below BB")
        elif bb_pct > 0.95:
            sell_score += 0.20; reasons_s.append("Above BB")

        if rsi_val < 30:
            buy_score += 0.15; reasons_b.append(f"RSI={rsi_val:.0f}")
        elif rsi_val > 70:
            sell_score += 0.15; reasons_s.append(f"RSI={rsi_val:.0f}")

        if buy_score > sell_score and buy_score >= 0.4:
            return Signal(symbol, Direction.BUY, min(buy_score, 1.0),
                          "mean_reversion", reasons_b, indicators)
        elif sell_score > buy_score and sell_score >= 0.4:
            return Signal(symbol, Direction.SELL, min(sell_score, 1.0),
                          "mean_reversion", reasons_s, indicators)
        return None

    def breakout_signal(self, symbol: str, df: pd.DataFrame) -> Optional[Signal]:
        """Phase 2 breakout strategy."""
        lb = self.config.breakout_lookback
        if len(df) < lb + 20:
            return None

        close = df["close"]
        high = df["high"]
        low = df["low"]
        volume = df["volume"]

        price = close.iloc[-1]
        donchian_high = high.rolling(lb).max().iloc[-1]
        donchian_low = low.rolling(lb).min().iloc[-1]
        prev_high = high.rolling(lb).max().iloc[-2]
        prev_low = low.rolling(lb).min().iloc[-2]

        vol_sma = volume.rolling(20).mean().iloc[-1]
        vol_ratio = volume.iloc[-1] / vol_sma if vol_sma > 0 else 1.0

        atr_ind = AverageTrueRange(high, low, close, window=14)
        atr = atr_ind.average_true_range().iloc[-1]
        atr_sma = atr_ind.average_true_range().rolling(20).mean().iloc[-1]
        atr_expansion = atr / atr_sma if atr_sma > 0 else 1.0

        adx = ADXIndicator(high, low, close, 14).adx().iloc[-1]

        indicators = {"price": price, "atr": atr, "vol_ratio": vol_ratio}

        buy_score, sell_score = 0.0, 0.0
        reasons_b, reasons_s = [], []

        if price > donchian_high and close.iloc[-2] <= prev_high:
            buy_score += 0.35; reasons_b.append(f"Breakout >${donchian_high:.2f}")
        if price < donchian_low and close.iloc[-2] >= prev_low:
            sell_score += 0.35; reasons_s.append(f"Breakdown <${donchian_low:.2f}")

        if vol_ratio >= self.config.breakout_volume_mult:
            buy_score *= 1.25; sell_score *= 1.25
            reasons_b.append(f"Vol {vol_ratio:.1f}x")

        if atr_expansion > 1.0:
            buy_score += 0.15; sell_score += 0.15
        if adx > 25:
            buy_score += 0.15; sell_score += 0.15

        if buy_score > sell_score and buy_score >= 0.4:
            return Signal(symbol, Direction.BUY, min(buy_score, 1.0),
                          "breakout", reasons_b, indicators)
        elif sell_score > buy_score and sell_score >= 0.4:
            return Signal(symbol, Direction.SELL, min(sell_score, 1.0),
                          "breakout", reasons_s, indicators)
        return None


# ─────────────────────────────────────────────
# 5. REGIME DETECTOR (Backtest version)
# ─────────────────────────────────────────────

class BacktestRegimeDetector:
    """Classify market regime from SPY data slice."""

    def __init__(self, config: BacktestConfig):
        self.config = config

    def detect(self, spy_df: pd.DataFrame) -> Tuple[str, dict]:
        if len(spy_df) < self.config.regime_sma_long + 10:
            return "SIDEWAYS", {"momentum": 0.33, "mean_reversion": 0.34, "breakout": 0.33}

        close = spy_df["close"]
        high = spy_df["high"]
        low = spy_df["low"]

        sma_s = SMAIndicator(close, self.config.regime_sma_short).sma_indicator().iloc[-1]
        sma_l = SMAIndicator(close, self.config.regime_sma_long).sma_indicator().iloc[-1]
        adx_val = ADXIndicator(high, low, close, 14).adx().iloc[-1]

        returns = close.pct_change().dropna()
        vol = returns.rolling(20).std().iloc[-1] * np.sqrt(252)
        vol_series = returns.rolling(20).std().dropna() * np.sqrt(252)
        vol_pct = stats.percentileofscore(vol_series, vol) if len(vol_series) > 0 else 50

        price = close.iloc[-1]

        if price > sma_s > sma_l and adx_val > self.config.min_adx_trend:
            regime = "BULL"
            weights = {"momentum": 0.55, "mean_reversion": 0.15, "breakout": 0.30}
        elif price < sma_s < sma_l and adx_val > self.config.min_adx_trend:
            regime = "BEAR"
            weights = {"momentum": 0.20, "mean_reversion": 0.50, "breakout": 0.30}
        elif vol_pct > 80:
            regime = "HIGH_VOL"
            weights = {"momentum": 0.15, "mean_reversion": 0.55, "breakout": 0.30}
        else:
            regime = "SIDEWAYS"
            weights = {"momentum": 0.30, "mean_reversion": 0.40, "breakout": 0.30}

        return regime, weights


# ─────────────────────────────────────────────
# 6. BACKTESTING ENGINE
# ─────────────────────────────────────────────

class Backtester:
    """
    Core backtesting engine. Replays historical data day by day,
    generates signals, manages positions, and tracks performance.
    """

    def __init__(self, config: BacktestConfig = None):
        self.config = config or BacktestConfig()
        self.strategies = BacktestStrategies(self.config)
        self.regime_detector = BacktestRegimeDetector(self.config)
        self.logger = logging.getLogger("Backtester")

    def run(self) -> dict:
        """Run the full backtest."""
        self.logger.info(
            f"Starting backtest: {self.config.start_date} -> {self.config.end_date}"
        )
        self.logger.info(
            f"Capital: ${self.config.initial_capital:,.0f} | "
            f"Symbols: {self.config.symbols}"
        )

        # Load data
        loader = DataLoader(self.config)
        all_data = loader.load_all()

        if "SPY" not in all_data:
            self.logger.error("SPY data required for regime detection.")
            return {}

        # Get trading dates (from SPY)
        spy = all_data["SPY"]
        start_dt = pd.to_datetime(self.config.start_date)
        end_dt = pd.to_datetime(self.config.end_date)
        trading_dates = spy[
            (spy["date"] >= start_dt) & (spy["date"] <= end_dt)
        ]["date"].tolist()

        self.logger.info(f"Trading days: {len(trading_dates)}")

        # ── State ──
        cash = self.config.initial_capital
        positions: Dict[str, Position] = {}
        trades: List[Trade] = []
        equity_curve = []
        daily_regimes = []
        trade_history_for_kelly: List[dict] = []

        # ── Day-by-day simulation ──
        for i, date in enumerate(trading_dates):
            # Slice data up to current date (no lookahead)
            date_slices = {}
            for sym, df in all_data.items():
                mask = df["date"] <= date
                if mask.sum() > 0:
                    date_slices[sym] = df[mask].copy()

            if "SPY" not in date_slices:
                continue

            # Current prices
            current_prices = {}
            for sym, df in date_slices.items():
                current_prices[sym] = df["close"].iloc[-1]

            # Portfolio value
            position_value = sum(
                pos.shares * current_prices.get(pos.symbol, pos.entry_price)
                for pos in positions.values()
            )
            total_equity = cash + position_value

            equity_curve.append({
                "date": date,
                "equity": total_equity,
                "cash": cash,
                "positions_value": position_value,
                "num_positions": len(positions),
            })

            # ── Check stops ──
            closed_syms = []
            for sym, pos in positions.items():
                if sym not in current_prices:
                    continue
                price = current_prices[sym]

                # Update highest price for trailing stop
                pos.highest_price = max(pos.highest_price, price)

                # Trailing stop
                profit_pct = (price - pos.entry_price) / pos.entry_price
                if profit_pct >= self.config.trailing_stop_activation:
                    if sym in date_slices and len(date_slices[sym]) > 15:
                        atr = AverageTrueRange(
                            date_slices[sym]["high"],
                            date_slices[sym]["low"],
                            date_slices[sym]["close"],
                        ).average_true_range().iloc[-1]
                        new_trail = pos.highest_price - (atr * self.config.trailing_stop_atr_mult)
                        if pos.trailing_stop is None or new_trail > pos.trailing_stop:
                            pos.trailing_stop = new_trail

                hit_stop = price <= pos.stop_loss
                hit_tp = price >= pos.take_profit
                hit_trail = pos.trailing_stop is not None and price <= pos.trailing_stop

                if hit_stop or hit_tp or hit_trail:
                    exit_reason = "stop_loss" if hit_stop else ("take_profit" if hit_tp else "trailing_stop")
                    sell_price = price * (1 - self.config.slippage_pct)
                    pnl = (sell_price - pos.entry_price) * pos.shares
                    pnl_pct = (sell_price - pos.entry_price) / pos.entry_price
                    hold_days = (date - pos.entry_date).days

                    cash += sell_price * pos.shares
                    trades.append(Trade(
                        sym, "SELL", pos.shares, sell_price, date,
                        pos.strategy, pnl, pnl_pct, hold_days,
                    ))
                    trade_history_for_kelly.append({
                        "symbol": sym, "pnl": pnl, "strategy": pos.strategy,
                    })
                    closed_syms.append(sym)
                    self.logger.debug(
                        f"  {date.strftime('%Y-%m-%d')} EXIT {sym} "
                        f"({exit_reason}) PnL=${pnl:+.2f} ({pnl_pct:+.1%})"
                    )

            for sym in closed_syms:
                del positions[sym]

            # ── Detect regime ──
            regime, weights = self.regime_detector.detect(date_slices["SPY"])
            daily_regimes.append({"date": date, "regime": regime})

            # ── Generate & aggregate signals ──
            for sym in self.config.symbols:
                if sym not in date_slices or len(date_slices[sym]) < 60:
                    continue

                df_slice = date_slices[sym]

                signals = {
                    "momentum": self.strategies.momentum_signal(sym, df_slice),
                    "mean_reversion": self.strategies.mean_reversion_signal(sym, df_slice),
                    "breakout": self.strategies.breakout_signal(sym, df_slice),
                }

                # Weighted aggregation
                buy_score, sell_score = 0.0, 0.0
                best_strategy = "momentum"
                all_reasons = []
                price = current_prices[sym]
                atr = 0

                for strat_name, sig in signals.items():
                    if sig is None:
                        continue
                    w = weights.get(strat_name, 0.33)
                    atr = sig.indicators.get("atr", price * 0.02)
                    if sig.direction == Direction.BUY:
                        contribution = sig.confidence * w
                        buy_score += contribution
                        all_reasons.extend(sig.reasons)
                        if contribution > buy_score - contribution:
                            best_strategy = strat_name
                    elif sig.direction == Direction.SELL:
                        sell_score += sig.confidence * w
                        all_reasons.extend(sig.reasons)

                # Agreement bonus
                directions = [
                    s.direction for s in signals.values()
                    if s is not None and s.direction != Direction.HOLD
                ]
                if len(directions) >= 2 and len(set(directions)) == 1:
                    buy_score *= 1.2
                    sell_score *= 1.2

                # ── Execute BUY ──
                if (
                    buy_score > sell_score
                    and buy_score >= self.config.min_signal_confidence
                    and sym not in positions
                ):
                    # Exposure check
                    total_invested = sum(
                        p.shares * current_prices.get(p.symbol, p.entry_price)
                        for p in positions.values()
                    )
                    if total_invested / total_equity > self.config.max_total_exposure:
                        continue

                    # Sector check
                    sector = self.config.sector_map.get(sym, "Unknown")
                    sector_val = sum(
                        p.shares * current_prices.get(p.symbol, p.entry_price)
                        for p in positions.values()
                        if self.config.sector_map.get(p.symbol, "") == sector
                    )
                    if sector_val / total_equity > 0.30:
                        continue

                    # Position sizing (Kelly if enough history)
                    sym_trades = [t for t in trade_history_for_kelly if t["symbol"] == sym]
                    if len(sym_trades) >= self.config.min_kelly_trades:
                        wins = [t["pnl"] for t in sym_trades if t["pnl"] > 0]
                        losses = [t["pnl"] for t in sym_trades if t["pnl"] <= 0]
                        wr = len(wins) / len(sym_trades)
                        avg_w = np.mean(wins) if wins else 0
                        avg_l = abs(np.mean(losses)) if losses else 1
                        wl_ratio = avg_w / avg_l if avg_l > 0 else 0
                        kelly = max(0, (wl_ratio * wr - (1 - wr)) / wl_ratio) if wl_ratio > 0 else 0
                        kelly *= self.config.kelly_fraction
                        kelly = min(kelly, self.config.kelly_cap)
                        dollar_amt = total_equity * kelly
                    else:
                        dollar_amt = total_equity * self.config.max_position_pct

                    # Regime scaling
                    if regime == "HIGH_VOL":
                        dollar_amt *= 0.5
                    elif regime == "BEAR":
                        dollar_amt *= 0.6

                    shares = max(1, int(dollar_amt / price))
                    cost = shares * price * (1 + self.config.slippage_pct)

                    if cost > cash * 0.95:
                        shares = max(1, int((cash * 0.95) / (price * (1 + self.config.slippage_pct))))
                        cost = shares * price * (1 + self.config.slippage_pct)

                    if cost <= cash:
                        buy_price = price * (1 + self.config.slippage_pct)
                        cash -= cost
                        positions[sym] = Position(
                            symbol=sym,
                            shares=shares,
                            entry_price=buy_price,
                            entry_date=date,
                            strategy=best_strategy,
                            stop_loss=round(buy_price * (1 - self.config.stop_loss_pct), 2),
                            take_profit=round(buy_price * (1 + self.config.take_profit_pct), 2),
                            highest_price=buy_price,
                        )
                        trades.append(Trade(
                            sym, "BUY", shares, buy_price, date, best_strategy,
                        ))
                        self.logger.debug(
                            f"  {date.strftime('%Y-%m-%d')} BUY {shares} {sym} "
                            f"@ ${buy_price:.2f} [{best_strategy}]"
                        )

                # ── Execute SELL ──
                elif (
                    sell_score > buy_score
                    and sell_score >= self.config.min_signal_confidence
                    and sym in positions
                ):
                    pos = positions[sym]
                    sell_price = price * (1 - self.config.slippage_pct)
                    pnl = (sell_price - pos.entry_price) * pos.shares
                    pnl_pct = (sell_price - pos.entry_price) / pos.entry_price
                    hold_days = (date - pos.entry_date).days

                    cash += sell_price * pos.shares
                    trades.append(Trade(
                        sym, "SELL", pos.shares, sell_price, date,
                        pos.strategy, pnl, pnl_pct, hold_days,
                    ))
                    trade_history_for_kelly.append({
                        "symbol": sym, "pnl": pnl, "strategy": pos.strategy,
                    })
                    del positions[sym]

            # Progress logging every 60 days
            if i > 0 and i % 60 == 0:
                self.logger.info(
                    f"  Day {i}/{len(trading_dates)} | "
                    f"Equity: ${total_equity:,.0f} | "
                    f"Positions: {len(positions)} | Regime: {regime}"
                )

        # ── Close remaining positions at final prices ──
        for sym, pos in list(positions.items()):
            if sym in current_prices:
                sell_price = current_prices[sym]
                pnl = (sell_price - pos.entry_price) * pos.shares
                pnl_pct = (sell_price - pos.entry_price) / pos.entry_price
                hold_days = (trading_dates[-1] - pos.entry_date).days
                cash += sell_price * pos.shares
                trades.append(Trade(
                    sym, "SELL", pos.shares, sell_price,
                    trading_dates[-1], pos.strategy, pnl, pnl_pct, hold_days,
                ))

        return {
            "equity_curve": pd.DataFrame(equity_curve),
            "trades": trades,
            "regimes": pd.DataFrame(daily_regimes),
            "final_equity": cash,
            "config": self.config,
        }

    # ── Analytics ──

    def compute_metrics(self, results: dict) -> dict:
        """Compute comprehensive performance metrics."""
        ec = results["equity_curve"]
        trades = results["trades"]
        sells = [t for t in trades if t.side == "SELL"]

        if ec.empty:
            return {}

        # Returns
        ec["daily_return"] = ec["equity"].pct_change()
        daily_rets = ec["daily_return"].dropna()

        # Total return
        initial = self.config.initial_capital
        final = results["final_equity"]
        total_return = (final - initial) / initial

        # CAGR
        days = (ec["date"].iloc[-1] - ec["date"].iloc[0]).days
        years = days / 365.25
        cagr = (final / initial) ** (1 / years) - 1 if years > 0 else 0

        # Sharpe / Sortino
        sharpe = (daily_rets.mean() / daily_rets.std()) * np.sqrt(252) if daily_rets.std() > 0 else 0
        downside = daily_rets[daily_rets < 0]
        sortino = (
            (daily_rets.mean() / downside.std()) * np.sqrt(252)
            if len(downside) > 0 and downside.std() > 0 else 0
        )

        # Max drawdown
        peak = ec["equity"].expanding().max()
        drawdown = (ec["equity"] - peak) / peak
        max_dd = drawdown.min()
        max_dd_date = ec.loc[drawdown.idxmin(), "date"] if not drawdown.empty else None

        # Calmar ratio
        calmar = cagr / abs(max_dd) if max_dd != 0 else 0

        # Trade stats
        pnls = [t.pnl for t in sells]
        wins = [p for p in pnls if p > 0]
        losses = [p for p in pnls if p <= 0]
        win_rate = len(wins) / len(pnls) if pnls else 0
        avg_win = np.mean(wins) if wins else 0
        avg_loss = abs(np.mean(losses)) if losses else 0
        profit_factor = sum(wins) / abs(sum(losses)) if losses and sum(losses) != 0 else float("inf")
        expectancy = np.mean(pnls) if pnls else 0
        avg_hold = np.mean([t.hold_days for t in sells]) if sells else 0

        # Per-strategy
        strategy_stats = defaultdict(lambda: {"trades": 0, "pnl": 0, "wins": 0})
        for t in sells:
            strategy_stats[t.strategy]["trades"] += 1
            strategy_stats[t.strategy]["pnl"] += t.pnl
            if t.pnl > 0:
                strategy_stats[t.strategy]["wins"] += 1

        # Per-symbol
        symbol_stats = defaultdict(lambda: {"trades": 0, "pnl": 0, "wins": 0})
        for t in sells:
            symbol_stats[t.symbol]["trades"] += 1
            symbol_stats[t.symbol]["pnl"] += t.pnl
            if t.pnl > 0:
                symbol_stats[t.symbol]["wins"] += 1

        # Benchmark (buy-and-hold SPY)
        spy_start = ec["date"].iloc[0]
        spy_end = ec["date"].iloc[-1]

        return {
            "total_return": total_return,
            "cagr": cagr,
            "sharpe": sharpe,
            "sortino": sortino,
            "calmar": calmar,
            "max_drawdown": max_dd,
            "max_dd_date": max_dd_date,
            "total_trades": len(sells),
            "win_rate": win_rate,
            "avg_win": avg_win,
            "avg_loss": avg_loss,
            "profit_factor": profit_factor,
            "expectancy": expectancy,
            "avg_hold_days": avg_hold,
            "total_pnl": sum(pnls),
            "best_trade": max(pnls) if pnls else 0,
            "worst_trade": min(pnls) if pnls else 0,
            "strategy_stats": dict(strategy_stats),
            "symbol_stats": dict(symbol_stats),
            "initial_capital": initial,
            "final_equity": final,
        }

    def print_report(self, results: dict):
        """Print detailed backtest report."""
        m = self.compute_metrics(results)
        if not m:
            print("No results to report.")
            return

        print("\n" + "=" * 70)
        print("  BACKTEST RESULTS")
        print(f"  {self.config.start_date} -> {self.config.end_date}")
        print("=" * 70)

        print(f"\n  {'RETURNS':-<40}")
        print(f"  Initial Capital:     ${m['initial_capital']:>14,.2f}")
        print(f"  Final Equity:        ${m['final_equity']:>14,.2f}")
        print(f"  Total Return:        {m['total_return']:>14.2%}")
        print(f"  CAGR:                {m['cagr']:>14.2%}")
        print(f"  Total P&L:           ${m['total_pnl']:>14,.2f}")

        print(f"\n  {'RISK METRICS':-<40}")
        print(f"  Sharpe Ratio:        {m['sharpe']:>14.2f}")
        print(f"  Sortino Ratio:       {m['sortino']:>14.2f}")
        print(f"  Calmar Ratio:        {m['calmar']:>14.2f}")
        print(f"  Max Drawdown:        {m['max_drawdown']:>14.2%}")
        if m['max_dd_date']:
            print(f"  Max DD Date:         {m['max_dd_date'].strftime('%Y-%m-%d'):>14}")

        print(f"\n  {'TRADE STATISTICS':-<40}")
        print(f"  Total Trades:        {m['total_trades']:>14}")
        print(f"  Win Rate:            {m['win_rate']:>14.1%}")
        print(f"  Avg Win:             ${m['avg_win']:>14,.2f}")
        print(f"  Avg Loss:            ${m['avg_loss']:>14,.2f}")
        print(f"  Profit Factor:       {m['profit_factor']:>14.2f}")
        print(f"  Expectancy:          ${m['expectancy']:>14,.2f}/trade")
        print(f"  Avg Hold (days):     {m['avg_hold_days']:>14.1f}")
        print(f"  Best Trade:          ${m['best_trade']:>14,.2f}")
        print(f"  Worst Trade:         ${m['worst_trade']:>14,.2f}")

        print(f"\n  {'STRATEGY BREAKDOWN':-<40}")
        print(f"  {'Strategy':<20} {'Trades':>7} {'Win%':>7} {'P&L':>12}")
        print("  " + "-" * 48)
        for strat, s in m["strategy_stats"].items():
            wr = s["wins"] / s["trades"] if s["trades"] > 0 else 0
            print(f"  {strat:<20} {s['trades']:>7} {wr:>6.0%} ${s['pnl']:>11,.2f}")

        print(f"\n  {'SYMBOL BREAKDOWN':-<40}")
        print(f"  {'Symbol':<10} {'Trades':>7} {'Win%':>7} {'P&L':>12}")
        print("  " + "-" * 38)
        sorted_syms = sorted(m["symbol_stats"].items(), key=lambda x: x[1]["pnl"], reverse=True)
        for sym, s in sorted_syms:
            wr = s["wins"] / s["trades"] if s["trades"] > 0 else 0
            print(f"  {sym:<10} {s['trades']:>7} {wr:>6.0%} ${s['pnl']:>11,.2f}")

        print("\n" + "=" * 70)

    def plot(self, results: dict, save_path: str = "backtest_results.png"):
        """Generate and save performance charts."""
        ec = results["equity_curve"]
        regimes = results["regimes"]

        if ec.empty:
            return

        fig, axes = plt.subplots(4, 1, figsize=(14, 18), gridspec_kw={"height_ratios": [3, 1, 1, 1]})
        fig.suptitle(
            f"Backtest Results: {self.config.start_date} -> {self.config.end_date}",
            fontsize=14, fontweight="bold",
        )

        # 1. Equity curve
        ax1 = axes[0]
        ax1.plot(ec["date"], ec["equity"], color="#2196F3", linewidth=1.5, label="Portfolio")
        ax1.axhline(self.config.initial_capital, color="gray", linestyle="--", alpha=0.5, label="Initial Capital")
        ax1.fill_between(ec["date"], self.config.initial_capital, ec["equity"],
                         where=ec["equity"] >= self.config.initial_capital,
                         alpha=0.15, color="green")
        ax1.fill_between(ec["date"], self.config.initial_capital, ec["equity"],
                         where=ec["equity"] < self.config.initial_capital,
                         alpha=0.15, color="red")
        ax1.set_ylabel("Equity ($)")
        ax1.set_title("Equity Curve")
        ax1.legend(loc="upper left")
        ax1.grid(True, alpha=0.3)

        # 2. Drawdown
        ax2 = axes[1]
        peak = ec["equity"].expanding().max()
        dd = (ec["equity"] - peak) / peak * 100
        ax2.fill_between(ec["date"], dd, 0, color="red", alpha=0.3)
        ax2.plot(ec["date"], dd, color="red", linewidth=0.8)
        ax2.set_ylabel("Drawdown (%)")
        ax2.set_title("Drawdown")
        ax2.grid(True, alpha=0.3)

        # 3. Number of positions
        ax3 = axes[2]
        ax3.bar(ec["date"], ec["num_positions"], color="#FF9800", alpha=0.6, width=1.5)
        ax3.set_ylabel("# Positions")
        ax3.set_title("Active Positions")
        ax3.grid(True, alpha=0.3)

        # 4. Regime
        ax4 = axes[3]
        regime_colors = {"BULL": "green", "BEAR": "red", "SIDEWAYS": "gray", "HIGH_VOL": "orange"}
        if not regimes.empty:
            for _, row in regimes.iterrows():
                color = regime_colors.get(row["regime"], "gray")
                ax4.axvspan(row["date"], row["date"] + timedelta(days=1),
                            color=color, alpha=0.3)
            # Legend
            from matplotlib.patches import Patch
            legend_items = [Patch(facecolor=c, alpha=0.3, label=r) for r, c in regime_colors.items()]
            ax4.legend(handles=legend_items, loc="upper left", ncol=4, fontsize=8)
        ax4.set_ylabel("Regime")
        ax4.set_title("Market Regime")
        ax4.set_yticks([])

        for ax in axes:
            ax.xaxis.set_major_formatter(mdates.DateFormatter("%Y-%m"))
            ax.xaxis.set_major_locator(mdates.MonthLocator(interval=3))
            plt.setp(ax.xaxis.get_majorticklabels(), rotation=45)

        plt.tight_layout()
        plt.savefig(save_path, dpi=150, bbox_inches="tight")
        self.logger.info(f"Charts saved to {save_path}")
        print(f"\n  Charts saved to: {save_path}")


# ─────────────────────────────────────────────
# 7. ENTRY POINT
# ─────────────────────────────────────────────

if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
        datefmt="%H:%M:%S",
    )

    # ── Default backtest ──
    config = BacktestConfig(
        start_date="2022-01-01",
        end_date="2025-12-31",
        initial_capital=100_000,
    )

    bt = Backtester(config)
    results = bt.run()

    if results:
        bt.print_report(results)
        bt.plot(results)

        # ── Optional: Parameter sensitivity test ──
        # Uncomment below to test different configurations

        # print("\n\n" + "=" * 70)
        # print("  PARAMETER SENSITIVITY ANALYSIS")
        # print("=" * 70)
        #
        # for confidence in [0.4, 0.5, 0.6, 0.7, 0.8]:
        #     cfg = BacktestConfig(
        #         start_date="2022-01-01",
        #         end_date="2025-12-31",
        #         min_signal_confidence=confidence,
        #     )
        #     bt2 = Backtester(cfg)
        #     res = bt2.run()
        #     if res:
        #         m = bt2.compute_metrics(res)
        #         print(
        #             f"  Confidence={confidence:.1f} | "
        #             f"Return={m['total_return']:.1%} | "
        #             f"Sharpe={m['sharpe']:.2f} | "
        #             f"MaxDD={m['max_drawdown']:.1%} | "
        #             f"Trades={m['total_trades']}"
        #         )