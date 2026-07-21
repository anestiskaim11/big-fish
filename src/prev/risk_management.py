"""
Phase 2: Advanced Risk Management & Multi-Strategy Engine
==========================================================
Builds on Phase 1 by adding:
  - Kelly Criterion position sizing
  - Correlation-aware exposure management
  - Regime detection (bull/bear/sideways)
  - Trailing stop-losses
  - Multiple strategy signals (momentum + mean reversion + breakout)
  - Performance tracking with Sharpe ratio, max drawdown, win rate
  - Trade journal with full audit trail

Setup (in addition to Phase 1 deps):
  pip install alpaca-trade-api pandas numpy ta scipy scikit-learn websocket-client schedule

Requires Phase 1 file in same directory (imports from it).
"""

import os
import json
import logging
import time
import math
from datetime import datetime, timedelta
from dataclasses import dataclass, field
from typing import Optional, Dict, List, Tuple
from collections import defaultdict

import numpy as np
import pandas as pd
from scipy import stats
from sklearn.linear_model import LinearRegression

import alpaca_trade_api as tradeapi

# ── Technical Analysis ──
from ta.momentum import RSIIndicator, StochasticOscillator
from ta.trend import MACD, EMAIndicator, SMAIndicator, ADXIndicator
from ta.volatility import BollingerBands, AverageTrueRange, KeltnerChannel
from ta.volume import OnBalanceVolumeIndicator, VolumeWeightedAveragePrice

# Import Phase 1 components
from trading_agent import (
    TradingConfig,
    SignalDirection,
    TradeSignal,
    RiskDecision,
    MomentumSignalAgent,
    ExecutionAgent,
    PortfolioMonitor,
)


# ─────────────────────────────────────────────
# 1. EXTENDED CONFIGURATION
# ─────────────────────────────────────────────

@dataclass
class Phase2Config(TradingConfig):
    """Extended configuration with Phase 2 parameters."""

    # Kelly Criterion
    kelly_fraction: float = 0.25        # Quarter-Kelly (conservative)
    min_kelly_trades: int = 20          # Minimum trades before using Kelly
    kelly_cap: float = 0.15            # Never exceed 15% per position via Kelly

    # Correlation management
    max_correlation: float = 0.70       # Max correlation between held positions
    correlation_lookback: int = 60      # Days for correlation calculation
    max_sector_exposure: float = 0.30   # Max 30% in any one sector

    # Regime detection
    regime_lookback: int = 90           # Days for regime classification
    regime_sma_short: int = 50
    regime_sma_long: int = 200
    min_adx_trend: float = 25.0         # ADX threshold for trending market

    # Trailing stop
    use_trailing_stop: bool = True
    trailing_stop_atr_mult: float = 2.5  # Trail by 2.5x ATR
    trailing_stop_activation: float = 0.03  # Activate after 3% profit

    # Strategy weights (adjusted by regime)
    base_momentum_weight: float = 0.40
    base_mean_reversion_weight: float = 0.30
    base_breakout_weight: float = 0.30

    # Mean reversion parameters
    mr_zscore_entry: float = -2.0       # Enter when z-score below -2
    mr_zscore_exit: float = 0.0         # Exit at mean
    mr_lookback: int = 30

    # Breakout parameters
    breakout_lookback: int = 20         # Donchian channel period
    breakout_volume_mult: float = 1.5   # Volume must be 1.5x average
    breakout_atr_filter: float = 1.0    # ATR expansion filter

    # Sector mappings for diversification
    sector_map: dict = field(default_factory=lambda: {
        "AAPL": "Technology", "MSFT": "Technology", "GOOGL": "Technology",
        "AMZN": "Consumer", "NVDA": "Technology", "META": "Technology",
        "TSLA": "Consumer", "JPM": "Financials", "V": "Financials",
        "SPY": "Index", "XLE": "Energy", "XLF": "Financials",
        "XLK": "Technology", "XLV": "Healthcare", "QQQ": "Index",
    })


# ─────────────────────────────────────────────
# 2. MARKET REGIME DETECTOR
# ─────────────────────────────────────────────

class MarketRegime:
    BULL = "BULL"
    BEAR = "BEAR"
    SIDEWAYS = "SIDEWAYS"
    HIGH_VOLATILITY = "HIGH_VOLATILITY"


class RegimeDetector:
    """
    Classifies the current market regime using SPY as a proxy.
    Adjusts strategy weights based on detected regime.
    """

    def __init__(self, api: tradeapi.REST, config: Phase2Config):
        self.api = api
        self.config = config
        self.logger = logging.getLogger("RegimeDetector")
        self.current_regime = MarketRegime.SIDEWAYS
        self.regime_confidence = 0.0

    def detect(self) -> Tuple[str, float, dict]:
        """Detect current market regime using SPY."""
        end = datetime.now()
        start = end - timedelta(days=self.config.regime_lookback + 50)

        bars = self.api.get_bars(
            "SPY", tradeapi.TimeFrame.Day,
            start=start.strftime("%Y-%m-%d"),
            end=end.strftime("%Y-%m-%d"),
        ).df.reset_index()
        bars.columns = [c.lower() for c in bars.columns]

        if len(bars) < self.config.regime_sma_long:
            return MarketRegime.SIDEWAYS, 0.5, self._default_weights()

        close = bars["close"]
        high = bars["high"]
        low = bars["low"]

        # SMA trend
        sma_short = SMAIndicator(close, self.config.regime_sma_short).sma_indicator()
        sma_long = SMAIndicator(close, self.config.regime_sma_long).sma_indicator()

        # ADX for trend strength
        adx = ADXIndicator(high, low, close, window=14)
        adx_val = adx.adx().iloc[-1]

        # Volatility regime (rolling 20-day realized vol)
        returns = close.pct_change().dropna()
        realized_vol = returns.rolling(20).std().iloc[-1] * np.sqrt(252)
        vol_percentile = stats.percentileofscore(
            returns.rolling(20).std().dropna() * np.sqrt(252), realized_vol
        )

        # Linear regression slope of last 60 days
        recent = close.iloc[-60:].values
        x = np.arange(len(recent)).reshape(-1, 1)
        reg = LinearRegression().fit(x, recent)
        slope = reg.coef_[0]
        slope_normalized = slope / recent.mean()  # Normalize by price level

        # ── Classify regime ──
        current_price = close.iloc[-1]
        sma_s = sma_short.iloc[-1]
        sma_l = sma_long.iloc[-1]

        regime_scores = {
            MarketRegime.BULL: 0.0,
            MarketRegime.BEAR: 0.0,
            MarketRegime.SIDEWAYS: 0.0,
            MarketRegime.HIGH_VOLATILITY: 0.0,
        }

        # Trend direction
        if current_price > sma_s > sma_l:
            regime_scores[MarketRegime.BULL] += 0.3
        elif current_price < sma_s < sma_l:
            regime_scores[MarketRegime.BEAR] += 0.3
        else:
            regime_scores[MarketRegime.SIDEWAYS] += 0.3

        # Trend strength
        if adx_val > self.config.min_adx_trend:
            if slope_normalized > 0:
                regime_scores[MarketRegime.BULL] += 0.25
            else:
                regime_scores[MarketRegime.BEAR] += 0.25
        else:
            regime_scores[MarketRegime.SIDEWAYS] += 0.25

        # Volatility
        if vol_percentile > 80:
            regime_scores[MarketRegime.HIGH_VOLATILITY] += 0.3
        elif vol_percentile < 30:
            regime_scores[MarketRegime.SIDEWAYS] += 0.15

        # Slope
        if slope_normalized > 0.001:
            regime_scores[MarketRegime.BULL] += 0.15
        elif slope_normalized < -0.001:
            regime_scores[MarketRegime.BEAR] += 0.15
        else:
            regime_scores[MarketRegime.SIDEWAYS] += 0.15

        # Pick highest score
        regime = max(regime_scores, key=regime_scores.get)
        confidence = regime_scores[regime]

        self.current_regime = regime
        self.regime_confidence = confidence

        # Adjust strategy weights based on regime
        weights = self._adjust_weights(regime, adx_val, vol_percentile)

        self.logger.info(
            f"Regime: {regime} (conf={confidence:.2f}) | "
            f"ADX={adx_val:.1f} Vol={realized_vol:.1%} "
            f"Slope={slope_normalized:.4f}"
        )

        return regime, confidence, weights

    def _adjust_weights(self, regime: str, adx: float, vol_pct: float) -> dict:
        """Adjust strategy weights based on market regime."""
        if regime == MarketRegime.BULL:
            # Favor momentum in bull markets
            return {"momentum": 0.55, "mean_reversion": 0.15, "breakout": 0.30}
        elif regime == MarketRegime.BEAR:
            # Favor mean reversion (catching bounces), reduce breakout
            return {"momentum": 0.20, "mean_reversion": 0.50, "breakout": 0.30}
        elif regime == MarketRegime.HIGH_VOLATILITY:
            # Mean reversion thrives in high vol, reduce momentum
            return {"momentum": 0.15, "mean_reversion": 0.55, "breakout": 0.30}
        else:  # SIDEWAYS
            return {"momentum": 0.30, "mean_reversion": 0.40, "breakout": 0.30}

    def _default_weights(self) -> dict:
        return {
            "momentum": self.config.base_momentum_weight,
            "mean_reversion": self.config.base_mean_reversion_weight,
            "breakout": self.config.base_breakout_weight,
        }


# ─────────────────────────────────────────────
# 3. ADDITIONAL STRATEGY AGENTS
# ─────────────────────────────────────────────

class MeanReversionAgent:
    """
    Mean reversion strategy using z-score of price relative to
    its rolling mean. Buys when price is statistically cheap,
    sells when it reverts to the mean.
    """

    def __init__(self, api: tradeapi.REST, config: Phase2Config):
        self.api = api
        self.config = config
        self.logger = logging.getLogger("MeanReversion")

    def generate_signal(self, symbol: str, df: pd.DataFrame) -> Optional[TradeSignal]:
        if len(df) < self.config.mr_lookback + 10:
            return None

        close = df["close"]
        high = df["high"]
        low = df["low"]

        # Z-score of price relative to rolling mean
        rolling_mean = close.rolling(self.config.mr_lookback).mean()
        rolling_std = close.rolling(self.config.mr_lookback).std()
        zscore = ((close - rolling_mean) / rolling_std).iloc[-1]

        # Bollinger Band %B
        bb = BollingerBands(close, window=20, window_dev=2)
        bb_pct = bb.bollinger_pband().iloc[-1]

        # RSI for confirmation
        rsi = RSIIndicator(close, window=14).rsi().iloc[-1]

        # Keltner Channel for squeeze detection
        kc = KeltnerChannel(high, low, close)
        kc_upper = kc.keltner_channel_hband().iloc[-1]
        kc_lower = kc.keltner_channel_lband().iloc[-1]
        bb_upper = bb.bollinger_hband().iloc[-1]
        bb_lower = bb.bollinger_lband().iloc[-1]
        squeeze = bb_lower > kc_lower and bb_upper < kc_upper

        # ATR
        atr = AverageTrueRange(high, low, close).average_true_range().iloc[-1]
        price = close.iloc[-1]

        indicators = {
            "price": price, "zscore": zscore, "bb_pct": bb_pct,
            "rsi": rsi, "squeeze": squeeze, "atr": atr,
            "rolling_mean": rolling_mean.iloc[-1],
        }

        buy_score, sell_score = 0.0, 0.0
        reasons_buy, reasons_sell = [], []

        # Z-score signals
        if zscore <= self.config.mr_zscore_entry:
            buy_score += 0.35
            reasons_buy.append(f"Z-score={zscore:.2f} (oversold)")
        elif zscore >= abs(self.config.mr_zscore_entry):
            sell_score += 0.35
            reasons_sell.append(f"Z-score={zscore:.2f} (overbought)")

        # Bollinger confirmation
        if bb_pct < 0.05:
            buy_score += 0.20
            reasons_buy.append("Below lower Bollinger Band")
        elif bb_pct > 0.95:
            sell_score += 0.20
            reasons_sell.append("Above upper Bollinger Band")

        # RSI confirmation
        if rsi < 30:
            buy_score += 0.15
            reasons_buy.append(f"RSI oversold ({rsi:.1f})")
        elif rsi > 70:
            sell_score += 0.15
            reasons_sell.append(f"RSI overbought ({rsi:.1f})")

        # Squeeze bonus (volatility compression → expansion expected)
        if squeeze:
            buy_score *= 1.2
            sell_score *= 1.2
            reasons_buy.append("Bollinger squeeze detected")

        # Mean proximity (closer to mean = weaker signal)
        if abs(zscore) > 2.5:
            buy_score *= 1.15
            sell_score *= 1.15

        if buy_score > sell_score and buy_score >= 0.4:
            return TradeSignal(symbol, SignalDirection.BUY, min(buy_score, 1.0),
                               reasons_buy, indicators)
        elif sell_score > buy_score and sell_score >= 0.4:
            return TradeSignal(symbol, SignalDirection.SELL, min(sell_score, 1.0),
                               reasons_sell, indicators)

        return TradeSignal(symbol, SignalDirection.HOLD, max(buy_score, sell_score),
                           ["No mean reversion signal"], indicators)


class BreakoutAgent:
    """
    Breakout strategy using Donchian Channels, volume confirmation,
    and ATR expansion. Catches the start of new trends.
    """

    def __init__(self, api: tradeapi.REST, config: Phase2Config):
        self.api = api
        self.config = config
        self.logger = logging.getLogger("Breakout")

    def generate_signal(self, symbol: str, df: pd.DataFrame) -> Optional[TradeSignal]:
        lookback = self.config.breakout_lookback
        if len(df) < lookback + 20:
            return None

        close = df["close"]
        high = df["high"]
        low = df["low"]
        volume = df["volume"]

        price = close.iloc[-1]

        # Donchian Channel
        donchian_high = high.rolling(lookback).max().iloc[-1]
        donchian_low = low.rolling(lookback).min().iloc[-1]
        donchian_mid = (donchian_high + donchian_low) / 2
        prev_donchian_high = high.rolling(lookback).max().iloc[-2]
        prev_donchian_low = low.rolling(lookback).min().iloc[-2]

        # Volume confirmation
        vol_sma = volume.rolling(20).mean().iloc[-1]
        vol_ratio = volume.iloc[-1] / vol_sma if vol_sma > 0 else 1.0

        # ATR expansion (current ATR vs average ATR)
        atr_indicator = AverageTrueRange(high, low, close, window=14)
        atr = atr_indicator.average_true_range().iloc[-1]
        atr_sma = atr_indicator.average_true_range().rolling(20).mean().iloc[-1]
        atr_expansion = atr / atr_sma if atr_sma > 0 else 1.0

        # ADX for trend strength
        adx = ADXIndicator(high, low, close, window=14).adx().iloc[-1]

        # OBV trend (on-balance volume)
        obv = OnBalanceVolumeIndicator(close, volume).on_balance_volume()
        obv_slope = (obv.iloc[-1] - obv.iloc[-5]) / 5  # 5-day OBV slope

        indicators = {
            "price": price, "donchian_high": donchian_high,
            "donchian_low": donchian_low, "vol_ratio": vol_ratio,
            "atr": atr, "atr_expansion": atr_expansion,
            "adx": adx, "obv_slope": obv_slope,
        }

        buy_score, sell_score = 0.0, 0.0
        reasons_buy, reasons_sell = [], []

        # Breakout above Donchian high
        if price > donchian_high and close.iloc[-2] <= prev_donchian_high:
            buy_score += 0.35
            reasons_buy.append(f"Breakout above {lookback}-day high (${donchian_high:.2f})")

        # Breakdown below Donchian low
        if price < donchian_low and close.iloc[-2] >= prev_donchian_low:
            sell_score += 0.35
            reasons_sell.append(f"Breakdown below {lookback}-day low (${donchian_low:.2f})")

        # Volume confirmation
        if vol_ratio >= self.config.breakout_volume_mult:
            buy_score *= 1.25
            sell_score *= 1.25
            reasons_buy.append(f"Volume surge ({vol_ratio:.1f}x avg)")
            reasons_sell.append(f"Volume surge ({vol_ratio:.1f}x avg)")

        # ATR expansion (volatility breakout)
        if atr_expansion > self.config.breakout_atr_filter:
            buy_score += 0.15
            sell_score += 0.15
            reasons_buy.append(f"ATR expanding ({atr_expansion:.2f}x)")

        # ADX confirmation
        if adx > 25:
            buy_score += 0.15
            sell_score += 0.15
            reasons_buy.append(f"Strong trend (ADX={adx:.1f})")

        # OBV confirmation
        if obv_slope > 0 and buy_score > 0:
            buy_score += 0.10
            reasons_buy.append("OBV confirms buying pressure")
        elif obv_slope < 0 and sell_score > 0:
            sell_score += 0.10
            reasons_sell.append("OBV confirms selling pressure")

        if buy_score > sell_score and buy_score >= 0.4:
            return TradeSignal(symbol, SignalDirection.BUY, min(buy_score, 1.0),
                               reasons_buy, indicators)
        elif sell_score > buy_score and sell_score >= 0.4:
            return TradeSignal(symbol, SignalDirection.SELL, min(sell_score, 1.0),
                               reasons_sell, indicators)

        return TradeSignal(symbol, SignalDirection.HOLD, max(buy_score, sell_score),
                           ["No breakout signal"], indicators)


# ─────────────────────────────────────────────
# 4. ENHANCED RISK AGENT (Kelly + Correlation)
# ─────────────────────────────────────────────

class EnhancedRiskAgent:
    """
    Advanced risk management with:
      - Kelly Criterion position sizing
      - Correlation-aware exposure limits
      - Sector concentration limits
      - Trailing stop management
      - Dynamic risk scaling based on regime
    """

    def __init__(self, api: tradeapi.REST, config: Phase2Config):
        self.api = api
        self.config = config
        self.logger = logging.getLogger("EnhancedRisk")
        self.trade_history: List[dict] = []
        self.trailing_stops: Dict[str, float] = {}
        self.daily_pnl = 0.0

    # ── Kelly Criterion ──

    def calculate_kelly_size(self, symbol: str, price: float, equity: float) -> int:
        """
        Kelly Criterion: f* = (bp - q) / b
        where b = win/loss ratio, p = win probability, q = 1 - p
        We use fractional Kelly for safety.
        """
        wins = [t for t in self.trade_history if t["symbol"] == symbol and t["pnl"] > 0]
        losses = [t for t in self.trade_history if t["symbol"] == symbol and t["pnl"] <= 0]

        # Need minimum trade history
        total_trades = len(wins) + len(losses)
        if total_trades < self.config.min_kelly_trades:
            # Fall back to fixed-fraction sizing
            max_dollar = equity * self.config.max_position_pct
            return max(1, int(max_dollar / price))

        win_rate = len(wins) / total_trades
        loss_rate = 1 - win_rate

        avg_win = np.mean([t["pnl"] for t in wins]) if wins else 0
        avg_loss = abs(np.mean([t["pnl"] for t in losses])) if losses else 1

        if avg_loss == 0:
            avg_loss = 1  # Prevent division by zero

        win_loss_ratio = avg_win / avg_loss

        # Kelly formula
        kelly_pct = (win_loss_ratio * win_rate - loss_rate) / win_loss_ratio

        # Apply fractional Kelly and cap
        kelly_pct = max(0, kelly_pct * self.config.kelly_fraction)
        kelly_pct = min(kelly_pct, self.config.kelly_cap)

        dollar_amount = equity * kelly_pct
        shares = max(1, int(dollar_amount / price))

        self.logger.info(
            f"Kelly for {symbol}: f*={kelly_pct:.3f} "
            f"(WR={win_rate:.2f}, W/L={win_loss_ratio:.2f}) → {shares} shares"
        )
        return shares

    # ── Correlation Management ──

    def get_correlation_matrix(self, symbols: List[str]) -> pd.DataFrame:
        """Compute pairwise correlation of daily returns."""
        end = datetime.now()
        start = end - timedelta(days=self.config.correlation_lookback + 10)

        data = {}
        for sym in symbols:
            try:
                bars = self.api.get_bars(
                    sym, tradeapi.TimeFrame.Day,
                    start=start.strftime("%Y-%m-%d"),
                    end=end.strftime("%Y-%m-%d"),
                ).df
                if not bars.empty:
                    data[sym] = bars["close"].pct_change().dropna()
            except Exception:
                continue

        if len(data) < 2:
            return pd.DataFrame()

        df = pd.DataFrame(data).dropna()
        return df.corr()

    def check_correlation_risk(self, symbol: str, current_positions: list) -> Tuple[bool, str]:
        """Check if adding this symbol would create too-correlated a portfolio."""
        if not current_positions:
            return True, "No existing positions"

        all_symbols = current_positions + [symbol]
        corr_matrix = self.get_correlation_matrix(all_symbols)

        if corr_matrix.empty:
            return True, "Insufficient data for correlation check"

        # Check pairwise correlations with new symbol
        for held in current_positions:
            if held in corr_matrix.columns and symbol in corr_matrix.columns:
                corr = corr_matrix.loc[symbol, held]
                if abs(corr) > self.config.max_correlation:
                    return False, (
                        f"High correlation with {held} "
                        f"({corr:.2f} > {self.config.max_correlation})"
                    )

        return True, "Correlation check passed"

    # ── Sector Exposure ──

    def check_sector_exposure(self, symbol: str, positions: dict, equity: float) -> Tuple[bool, str]:
        """Ensure no single sector exceeds concentration limit."""
        sector = self.config.sector_map.get(symbol, "Unknown")
        sector_exposure = 0.0

        for sym, pos in positions.items():
            if self.config.sector_map.get(sym, "Unknown") == sector:
                sector_exposure += pos["market_value"]

        sector_pct = sector_exposure / equity if equity > 0 else 0

        if sector_pct >= self.config.max_sector_exposure:
            return False, (
                f"Sector {sector} exposure {sector_pct:.0%} "
                f"exceeds {self.config.max_sector_exposure:.0%} limit"
            )
        return True, f"Sector {sector} exposure: {sector_pct:.0%}"

    # ── Trailing Stops ──

    def update_trailing_stops(self, positions: dict):
        """Update trailing stop prices for all positions."""
        for symbol, pos in positions.items():
            current_price = pos["current_price"]
            entry_price = pos["avg_entry"]
            profit_pct = (current_price - entry_price) / entry_price

            # Only activate trailing stop after minimum profit threshold
            if profit_pct >= self.config.trailing_stop_activation:
                # Trail by ATR multiple
                try:
                    end = datetime.now()
                    start = end - timedelta(days=30)
                    bars = self.api.get_bars(
                        symbol, tradeapi.TimeFrame.Day,
                        start=start.strftime("%Y-%m-%d"),
                        end=end.strftime("%Y-%m-%d"),
                    ).df.reset_index()
                    bars.columns = [c.lower() for c in bars.columns]
                    atr = AverageTrueRange(
                        bars["high"], bars["low"], bars["close"]
                    ).average_true_range().iloc[-1]

                    trail_price = current_price - (atr * self.config.trailing_stop_atr_mult)

                    # Only ratchet up, never down
                    if symbol in self.trailing_stops:
                        trail_price = max(trail_price, self.trailing_stops[symbol])

                    self.trailing_stops[symbol] = round(trail_price, 2)
                    self.logger.info(
                        f"Trailing stop {symbol}: ${trail_price:.2f} "
                        f"(price=${current_price:.2f}, profit={profit_pct:.1%})"
                    )
                except Exception as e:
                    self.logger.warning(f"Could not update trailing stop for {symbol}: {e}")

    def check_trailing_stops(self, positions: dict) -> List[str]:
        """Return list of symbols that have hit their trailing stop."""
        triggered = []
        for symbol, stop_price in self.trailing_stops.items():
            if symbol in positions:
                if positions[symbol]["current_price"] <= stop_price:
                    triggered.append(symbol)
                    self.logger.warning(
                        f"TRAILING STOP HIT: {symbol} "
                        f"(price=${positions[symbol]['current_price']:.2f} "
                        f"<= stop=${stop_price:.2f})"
                    )
        return triggered

    # ── Main Evaluation ──

    def evaluate(
        self,
        signal: TradeSignal,
        regime: str,
        regime_confidence: float,
    ) -> RiskDecision:
        """Full risk evaluation with all Phase 2 checks."""
        account = self.api.get_account()
        positions = self.api.list_positions()
        equity = float(account.equity)
        cash = float(account.cash)

        pos_dict = {p.symbol: {
            "qty": int(p.qty),
            "market_value": float(p.market_value),
            "avg_entry": float(p.avg_entry_price),
            "current_price": float(p.current_price),
            "unrealized_pnl": float(p.unrealized_pl),
        } for p in positions}

        price = signal.indicators["price"]
        atr = signal.indicators.get("atr", price * 0.02)

        # ── Daily loss check ──
        if self.daily_pnl < -(equity * self.config.max_daily_loss_pct):
            return RiskDecision(False, 0, "Daily loss limit hit — trading halted")

        # ── Regime-based risk scaling ──
        risk_multiplier = 1.0
        if regime == MarketRegime.HIGH_VOLATILITY:
            risk_multiplier = 0.5  # Half position sizes in high vol
        elif regime == MarketRegime.BEAR:
            risk_multiplier = 0.6  # Reduce in bear markets

        # ── BUY evaluation ──
        if signal.direction == SignalDirection.BUY:
            if signal.symbol in pos_dict:
                return RiskDecision(False, 0, f"Already holding {signal.symbol}")

            # Total exposure check
            total_invested = sum(p["market_value"] for p in pos_dict.values())
            if total_invested / equity > self.config.max_total_exposure:
                return RiskDecision(False, 0, "Total exposure limit exceeded")

            # Correlation check
            corr_ok, corr_msg = self.check_correlation_risk(
                signal.symbol, list(pos_dict.keys())
            )
            if not corr_ok:
                return RiskDecision(False, 0, corr_msg)

            # Sector check
            sector_ok, sector_msg = self.check_sector_exposure(
                signal.symbol, pos_dict, equity
            )
            if not sector_ok:
                return RiskDecision(False, 0, sector_msg)

            # Kelly sizing
            kelly_shares = self.calculate_kelly_size(signal.symbol, price, equity)

            # Apply regime multiplier
            position_size = max(1, int(kelly_shares * risk_multiplier))

            # Final affordability check
            cost = position_size * price
            if cost > cash * 0.95:
                position_size = max(1, int((cash * 0.95) / price))

            stop_loss = round(price * (1 - self.config.stop_loss_pct), 2)
            take_profit = round(price * (1 + self.config.take_profit_pct), 2)

            return RiskDecision(
                approved=True,
                position_size=position_size,
                reason=(
                    f"Approved: {position_size} shares "
                    f"(Kelly, regime={regime}, mult={risk_multiplier})"
                ),
                stop_loss_price=stop_loss,
                take_profit_price=take_profit,
            )

        # ── SELL evaluation ──
        elif signal.direction == SignalDirection.SELL:
            if signal.symbol not in pos_dict:
                return RiskDecision(False, 0, f"No position in {signal.symbol}")

            qty = pos_dict[signal.symbol]["qty"]
            return RiskDecision(True, qty, f"Sell all {qty} shares")

        return RiskDecision(False, 0, "HOLD signal")


# ─────────────────────────────────────────────
# 5. PERFORMANCE TRACKER & TRADE JOURNAL
# ─────────────────────────────────────────────

class PerformanceTracker:
    """
    Tracks trading performance with key metrics:
      - Sharpe ratio, Sortino ratio
      - Max drawdown
      - Win rate, profit factor
      - Per-strategy attribution
    """

    def __init__(self):
        self.trades: List[dict] = []
        self.daily_returns: List[float] = []
        self.equity_curve: List[Tuple[datetime, float]] = []
        self.peak_equity = 0.0
        self.logger = logging.getLogger("Performance")

    def record_trade(self, trade: dict):
        """Record a completed trade."""
        self.trades.append({
            **trade,
            "timestamp": datetime.now(),
        })

    def update_equity(self, equity: float):
        """Update equity curve and track drawdown."""
        self.equity_curve.append((datetime.now(), equity))
        self.peak_equity = max(self.peak_equity, equity)

        if len(self.equity_curve) >= 2:
            prev = self.equity_curve[-2][1]
            daily_ret = (equity - prev) / prev
            self.daily_returns.append(daily_ret)

    def get_metrics(self) -> dict:
        """Calculate comprehensive performance metrics."""
        if not self.trades:
            return {"status": "No trades yet"}

        pnls = [t.get("pnl", 0) for t in self.trades]
        wins = [p for p in pnls if p > 0]
        losses = [p for p in pnls if p <= 0]

        # Basic stats
        win_rate = len(wins) / len(pnls) if pnls else 0
        avg_win = np.mean(wins) if wins else 0
        avg_loss = abs(np.mean(losses)) if losses else 0
        profit_factor = (sum(wins) / abs(sum(losses))) if losses and sum(losses) != 0 else float("inf")
        expectancy = np.mean(pnls) if pnls else 0

        # Sharpe & Sortino
        sharpe, sortino = 0.0, 0.0
        if len(self.daily_returns) > 5:
            rets = np.array(self.daily_returns)
            sharpe = (rets.mean() / rets.std()) * np.sqrt(252) if rets.std() > 0 else 0
            downside = rets[rets < 0]
            sortino = (
                (rets.mean() / downside.std()) * np.sqrt(252)
                if len(downside) > 0 and downside.std() > 0 else 0
            )

        # Max drawdown
        max_dd = 0.0
        if self.equity_curve:
            equities = [e[1] for e in self.equity_curve]
            peak = equities[0]
            for eq in equities:
                peak = max(peak, eq)
                dd = (peak - eq) / peak
                max_dd = max(max_dd, dd)

        # Per-strategy breakdown
        strategy_perf = defaultdict(lambda: {"trades": 0, "pnl": 0, "wins": 0})
        for t in self.trades:
            strat = t.get("strategy", "unknown")
            strategy_perf[strat]["trades"] += 1
            strategy_perf[strat]["pnl"] += t.get("pnl", 0)
            if t.get("pnl", 0) > 0:
                strategy_perf[strat]["wins"] += 1

        return {
            "total_trades": len(pnls),
            "win_rate": win_rate,
            "avg_win": avg_win,
            "avg_loss": avg_loss,
            "profit_factor": profit_factor,
            "expectancy": expectancy,
            "sharpe_ratio": sharpe,
            "sortino_ratio": sortino,
            "max_drawdown": max_dd,
            "total_pnl": sum(pnls),
            "strategy_breakdown": dict(strategy_perf),
        }

    def print_report(self):
        m = self.get_metrics()
        if "status" in m:
            print(f"\n  {m['status']}\n")
            return

        print("\n" + "=" * 60)
        print("  PERFORMANCE REPORT")
        print("=" * 60)
        print(f"  Total Trades:    {m['total_trades']}")
        print(f"  Win Rate:        {m['win_rate']:.1%}")
        print(f"  Avg Win:         ${m['avg_win']:.2f}")
        print(f"  Avg Loss:        ${m['avg_loss']:.2f}")
        print(f"  Profit Factor:   {m['profit_factor']:.2f}")
        print(f"  Expectancy:      ${m['expectancy']:.2f}/trade")
        print(f"  Sharpe Ratio:    {m['sharpe_ratio']:.2f}")
        print(f"  Sortino Ratio:   {m['sortino_ratio']:.2f}")
        print(f"  Max Drawdown:    {m['max_drawdown']:.1%}")
        print(f"  Total P&L:       ${m['total_pnl']:.2f}")
        print("-" * 60)
        print("  Strategy Breakdown:")
        for strat, perf in m["strategy_breakdown"].items():
            wr = perf["wins"] / perf["trades"] if perf["trades"] > 0 else 0
            print(
                f"    {strat:<20} Trades={perf['trades']:>4} "
                f"WR={wr:.0%} PnL=${perf['pnl']:>10,.2f}"
            )
        print("=" * 60 + "\n")


# ─────────────────────────────────────────────
# 6. PHASE 2 ORCHESTRATOR
# ─────────────────────────────────────────────

class Phase2Orchestrator:
    """
    Enhanced orchestrator with multi-strategy signal aggregation,
    regime-aware weighting, and full risk pipeline.
    """

    def __init__(self, config: Phase2Config = None):
        self.config = config or Phase2Config()
        self.api = tradeapi.REST(
            self.config.api_key,
            self.config.api_secret,
            self.config.base_url,
            api_version="v2",
        )

        # Agents
        self.momentum_agent = MomentumSignalAgent(self.api, self.config)
        self.mean_reversion_agent = MeanReversionAgent(self.api, self.config)
        self.breakout_agent = BreakoutAgent(self.api, self.config)
        self.regime_detector = RegimeDetector(self.api, self.config)
        self.risk_agent = EnhancedRiskAgent(self.api, self.config)
        self.execution_agent = ExecutionAgent(self.api, self.config)
        self.monitor = PortfolioMonitor(self.api)
        self.performance = PerformanceTracker()

        self.logger = logging.getLogger("Phase2")

    def _fetch_data(self, symbol: str) -> pd.DataFrame:
        """Fetch historical data (shared across strategies)."""
        end = datetime.now()
        start = end - timedelta(days=max(self.config.lookback_days, 100))
        bars = self.api.get_bars(
            symbol, tradeapi.TimeFrame.Day,
            start=start.strftime("%Y-%m-%d"),
            end=end.strftime("%Y-%m-%d"),
        ).df
        if bars.empty:
            return pd.DataFrame()
        bars = bars.reset_index()
        bars.columns = [c.lower() for c in bars.columns]
        return bars

    def _aggregate_signals(
        self,
        signals: Dict[str, Optional[TradeSignal]],
        weights: dict,
    ) -> Optional[TradeSignal]:
        """
        Combine signals from multiple strategies using regime-adjusted weights.
        """
        buy_score, sell_score = 0.0, 0.0
        all_reasons = []
        best_indicators = {}

        for strategy_name, signal in signals.items():
            if signal is None or signal.direction == SignalDirection.HOLD:
                continue

            weight = weights.get(strategy_name, 0.33)

            if signal.direction == SignalDirection.BUY:
                buy_score += signal.confidence * weight
                all_reasons.extend([f"[{strategy_name}] {r}" for r in signal.reasons])
            elif signal.direction == SignalDirection.SELL:
                sell_score += signal.confidence * weight
                all_reasons.extend([f"[{strategy_name}] {r}" for r in signal.reasons])

            best_indicators.update(signal.indicators)

        symbol = next(
            (s.symbol for s in signals.values() if s is not None),
            "UNKNOWN"
        )

        # Strategy agreement bonus: if all strategies agree, boost confidence
        directions = [
            s.direction for s in signals.values()
            if s is not None and s.direction != SignalDirection.HOLD
        ]
        if len(directions) >= 2 and len(set(directions)) == 1:
            buy_score *= 1.2
            sell_score *= 1.2
            all_reasons.append("Multi-strategy agreement bonus")

        min_conf = self.config.min_signal_confidence

        if buy_score > sell_score and buy_score >= min_conf:
            return TradeSignal(symbol, SignalDirection.BUY, min(buy_score, 1.0),
                               all_reasons, best_indicators)
        elif sell_score > buy_score and sell_score >= min_conf:
            return TradeSignal(symbol, SignalDirection.SELL, min(sell_score, 1.0),
                               all_reasons, best_indicators)

        return None

    def run_scan(self):
        """Run a full Phase 2 scan."""
        clock = self.api.get_clock()
        if not clock.is_open:
            self.logger.info("Market is closed.")
            return

        # Step 1: Detect regime
        regime, regime_conf, strategy_weights = self.regime_detector.detect()

        # Step 2: Check trailing stops
        positions = self.api.list_positions()
        pos_dict = {p.symbol: {
            "current_price": float(p.current_price),
            "avg_entry": float(p.avg_entry_price),
            "qty": int(p.qty),
            "market_value": float(p.market_value),
        } for p in positions}

        self.risk_agent.update_trailing_stops(pos_dict)
        stopped_out = self.risk_agent.check_trailing_stops(pos_dict)

        for symbol in stopped_out:
            sell_signal = TradeSignal(
                symbol, SignalDirection.SELL, 1.0,
                ["Trailing stop triggered"],
                {"price": pos_dict[symbol]["current_price"], "atr": 0},
            )
            risk = RiskDecision(True, pos_dict[symbol]["qty"], "Trailing stop exit")
            self.execution_agent.execute(sell_signal, risk)

        # Step 3: Scan all symbols with all strategies
        self.logger.info(
            f"Scanning {len(self.config.symbols)} symbols | "
            f"Regime={regime} | Weights={strategy_weights}"
        )

        for symbol in self.config.symbols:
            try:
                df = self._fetch_data(symbol)
                if df.empty or len(df) < 60:
                    continue

                # Generate signals from all strategies
                signals = {
                    "momentum": self.momentum_agent.generate_signal(symbol),
                    "mean_reversion": self.mean_reversion_agent.generate_signal(symbol, df),
                    "breakout": self.breakout_agent.generate_signal(symbol, df),
                }

                # Aggregate with regime weights
                combined = self._aggregate_signals(signals, strategy_weights)

                if combined is None:
                    continue

                self.logger.info(f"  {combined}")

                # Risk check
                risk = self.risk_agent.evaluate(combined, regime, regime_conf)
                self.logger.info(f"    Risk: {risk.reason}")

                if not risk.approved:
                    continue

                # Execute
                result = self.execution_agent.execute(combined, risk)
                if result:
                    self.logger.info(f"    Executed: {result}")

            except Exception as e:
                self.logger.error(f"Error processing {symbol}: {e}")

        # Step 4: Update performance
        equity = float(self.api.get_account().equity)
        self.performance.update_equity(equity)

        # Step 5: Reports
        self.monitor.print_report()
        self.performance.print_report()

    def run_continuous(self, interval_minutes: int = 30):
        """Run continuously during market hours."""
        self.logger.info("Starting Phase 2 continuous trading...")
        while True:
            try:
                self.run_scan()
                time.sleep(interval_minutes * 60)
            except KeyboardInterrupt:
                self.logger.info("Shutting down...")
                self.performance.print_report()
                break
            except Exception as e:
                self.logger.error(f"Error: {e}")
                time.sleep(60)


# ─────────────────────────────────────────────
# 7. ENTRY POINT
# ─────────────────────────────────────────────

if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
        datefmt="%H:%M:%S",
    )

    config = Phase2Config()
    orchestrator = Phase2Orchestrator(config)

    # Single scan
    orchestrator.run_scan()

    # Continuous mode (uncomment):
    # orchestrator.run_continuous(interval_minutes=30)