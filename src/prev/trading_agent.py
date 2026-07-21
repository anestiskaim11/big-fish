"""
Phase 1: AI Trading Agent System
=================================
A momentum-based signal agent connected to Alpaca's paper trading API.
Includes signal generation, risk checks, execution, and monitoring.

Setup:
  pip install alpaca-trade-api pandas numpy ta websocket-client schedule

You'll need an Alpaca account (free): https://alpaca.markets/
  - Sign up, go to Paper Trading, and grab your API keys.
  - Put ALPACA_API_KEY and ALPACA_API_SECRET in repo-root ``.env.local``.
"""

import os
import sys
import json
import logging
import time
from datetime import datetime, timedelta
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Optional

# Load repo-root ``.env.local`` via ``src/config.py``.
_src_dir = Path(__file__).resolve().parent.parent
if str(_src_dir) not in sys.path:
    sys.path.insert(0, str(_src_dir))
import config  # noqa: F401

import alpaca_trade_api as tradeapi
import pandas as pd
import numpy as np

# ── Technical Analysis (using 'ta' library) ──
from ta.momentum import RSIIndicator, StochasticOscillator
from ta.trend import MACD, EMAIndicator, SMAIndicator
from ta.volatility import BollingerBands, AverageTrueRange


def _require_env(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise ValueError(
            f"{name} is not set. Add it to .env.local at the repo root."
        )
    return value


# ─────────────────────────────────────────────
# 1. CONFIGURATION
# ─────────────────────────────────────────────

@dataclass
class TradingConfig:
    """Central configuration for the trading system."""

    # Alpaca API (Paper Trading) — from ``.env.local``
    api_key: str = field(default_factory=lambda: _require_env("ALPACA_API_KEY"))
    api_secret: str = field(default_factory=lambda: _require_env("ALPACA_API_SECRET"))
    base_url: str = "https://paper-api.alpaca.markets"

    # Universe of stocks to trade
    symbols: list = field(default_factory=lambda: [
        "AAPL", "MSFT", "GOOGL", "AMZN", "NVDA",
        "META", "TSLA", "JPM", "V", "SPY"
    ])

    # Strategy parameters
    lookback_days: int = 60          # Historical data window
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

    # Risk management
    max_position_pct: float = 0.10     # Max 10% of portfolio per position
    max_total_exposure: float = 0.80   # Max 80% of portfolio invested
    stop_loss_pct: float = 0.05        # 5% stop loss
    take_profit_pct: float = 0.15      # 15% take profit
    max_daily_loss_pct: float = 0.02   # 2% max daily drawdown → halt

    # Execution
    min_signal_confidence: float = 0.6  # Minimum confidence to act
    order_type: str = "limit"           # "market" or "limit"
    limit_offset_pct: float = 0.001     # Limit price offset (0.1%)


# ─────────────────────────────────────────────
# 2. DATA MODELS
# ─────────────────────────────────────────────

class SignalDirection(Enum):
    BUY = "BUY"
    SELL = "SELL"
    HOLD = "HOLD"

@dataclass
class TradeSignal:
    symbol: str
    direction: SignalDirection
    confidence: float          # 0.0 to 1.0
    reasons: list              # Human-readable explanations
    indicators: dict           # Raw indicator values
    timestamp: datetime = field(default_factory=datetime.now)

    def __repr__(self):
        return (
            f"Signal({self.symbol} {self.direction.value} "
            f"conf={self.confidence:.2f} | {', '.join(self.reasons)})"
        )

@dataclass
class RiskDecision:
    approved: bool
    position_size: int         # Number of shares
    reason: str
    stop_loss_price: Optional[float] = None
    take_profit_price: Optional[float] = None


# ─────────────────────────────────────────────
# 3. SIGNAL AGENT (Momentum Strategy)
# ─────────────────────────────────────────────

class MomentumSignalAgent:
    """
    Generates trade signals using a multi-indicator momentum strategy.
    Combines RSI, MACD, SMA crossover, Bollinger Bands, and volume
    into a weighted confidence score.
    """

    def __init__(self, api: tradeapi.REST, config: TradingConfig):
        self.api = api
        self.config = config
        self.logger = logging.getLogger("SignalAgent")

    def fetch_historical_data(self, symbol: str) -> pd.DataFrame:
        """Fetch historical bars from Alpaca."""
        end = datetime.now()
        start = end - timedelta(days=self.config.lookback_days)

        bars = self.api.get_bars(
            symbol,
            tradeapi.TimeFrame.Day,
            start=start.strftime("%Y-%m-%d"),
            end=end.strftime("%Y-%m-%d"),
            limit=self.config.lookback_days,
        ).df

        if bars.empty:
            self.logger.warning(f"No data returned for {symbol}")
            return pd.DataFrame()

        bars = bars.reset_index()
        bars.columns = [c.lower() for c in bars.columns]
        return bars

    def compute_indicators(self, df: pd.DataFrame) -> dict:
        """Compute all technical indicators on price data."""
        close = df["close"]
        high = df["high"]
        low = df["low"]
        volume = df["volume"]

        # RSI
        rsi = RSIIndicator(close, window=self.config.rsi_period)
        rsi_val = rsi.rsi().iloc[-1]

        # MACD
        macd = MACD(
            close,
            window_slow=self.config.macd_slow,
            window_fast=self.config.macd_fast,
            window_sign=self.config.macd_signal,
        )
        macd_line = macd.macd().iloc[-1]
        macd_signal_line = macd.macd_signal().iloc[-1]
        macd_hist = macd.macd_diff().iloc[-1]

        # Moving Averages
        sma_short = SMAIndicator(close, window=self.config.sma_short).sma_indicator().iloc[-1]
        sma_long = SMAIndicator(close, window=self.config.sma_long).sma_indicator().iloc[-1]
        ema_20 = EMAIndicator(close, window=20).ema_indicator().iloc[-1]

        # Bollinger Bands
        bb = BollingerBands(close, window=self.config.bollinger_period, window_dev=self.config.bollinger_std)
        bb_upper = bb.bollinger_hband().iloc[-1]
        bb_lower = bb.bollinger_lband().iloc[-1]
        bb_mid = bb.bollinger_mavg().iloc[-1]
        bb_pct = bb.bollinger_pband().iloc[-1]  # % position within bands

        # Stochastic
        stoch = StochasticOscillator(high, low, close)
        stoch_k = stoch.stoch().iloc[-1]

        # ATR (for volatility-adjusted sizing)
        atr = AverageTrueRange(high, low, close).average_true_range().iloc[-1]

        # Volume analysis
        vol_sma = volume.rolling(20).mean().iloc[-1]
        vol_ratio = volume.iloc[-1] / vol_sma if vol_sma > 0 else 1.0

        current_price = close.iloc[-1]

        return {
            "price": current_price,
            "rsi": rsi_val,
            "macd_line": macd_line,
            "macd_signal": macd_signal_line,
            "macd_histogram": macd_hist,
            "sma_short": sma_short,
            "sma_long": sma_long,
            "ema_20": ema_20,
            "bb_upper": bb_upper,
            "bb_lower": bb_lower,
            "bb_mid": bb_mid,
            "bb_pct": bb_pct,
            "stoch_k": stoch_k,
            "atr": atr,
            "volume_ratio": vol_ratio,
        }

    def generate_signal(self, symbol: str) -> Optional[TradeSignal]:
        """Generate a trade signal for a single symbol."""
        df = self.fetch_historical_data(symbol)
        if df.empty or len(df) < self.config.sma_long:
            return None

        ind = self.compute_indicators(df)
        buy_score, sell_score = 0.0, 0.0
        reasons_buy, reasons_sell = [], []

        # ── Indicator scoring ──

        # RSI
        if ind["rsi"] < self.config.rsi_oversold:
            buy_score += 0.20
            reasons_buy.append(f"RSI oversold ({ind['rsi']:.1f})")
        elif ind["rsi"] > self.config.rsi_overbought:
            sell_score += 0.20
            reasons_sell.append(f"RSI overbought ({ind['rsi']:.1f})")

        # MACD crossover
        if ind["macd_line"] > ind["macd_signal"] and ind["macd_histogram"] > 0:
            buy_score += 0.25
            reasons_buy.append("MACD bullish crossover")
        elif ind["macd_line"] < ind["macd_signal"] and ind["macd_histogram"] < 0:
            sell_score += 0.25
            reasons_sell.append("MACD bearish crossover")

        # SMA crossover (trend direction)
        if ind["sma_short"] > ind["sma_long"]:
            buy_score += 0.20
            reasons_buy.append("SMA20 > SMA50 (uptrend)")
        else:
            sell_score += 0.20
            reasons_sell.append("SMA20 < SMA50 (downtrend)")

        # Bollinger Band position
        if ind["bb_pct"] < 0.1:
            buy_score += 0.15
            reasons_buy.append("Near lower Bollinger Band")
        elif ind["bb_pct"] > 0.9:
            sell_score += 0.15
            reasons_sell.append("Near upper Bollinger Band")

        # Volume confirmation
        if ind["volume_ratio"] > 1.5:
            buy_score *= 1.15
            sell_score *= 1.15
            reasons_buy.append("High volume confirmation")

        # Stochastic
        if ind["stoch_k"] < 20:
            buy_score += 0.10
            reasons_buy.append(f"Stochastic oversold ({ind['stoch_k']:.1f})")
        elif ind["stoch_k"] > 80:
            sell_score += 0.10
            reasons_sell.append(f"Stochastic overbought ({ind['stoch_k']:.1f})")

        # Price vs EMA (momentum)
        if ind["price"] > ind["ema_20"]:
            buy_score += 0.10
            reasons_buy.append("Price above EMA20")
        else:
            sell_score += 0.10
            reasons_sell.append("Price below EMA20")

        # ── Decision ──
        if buy_score > sell_score and buy_score >= self.config.min_signal_confidence:
            return TradeSignal(
                symbol=symbol,
                direction=SignalDirection.BUY,
                confidence=min(buy_score, 1.0),
                reasons=reasons_buy,
                indicators=ind,
            )
        elif sell_score > buy_score and sell_score >= self.config.min_signal_confidence:
            return TradeSignal(
                symbol=symbol,
                direction=SignalDirection.SELL,
                confidence=min(sell_score, 1.0),
                reasons=reasons_sell,
                indicators=ind,
            )

        return TradeSignal(
            symbol=symbol,
            direction=SignalDirection.HOLD,
            confidence=max(buy_score, sell_score),
            reasons=["No strong signal"],
            indicators=ind,
        )


# ─────────────────────────────────────────────
# 4. RISK MANAGEMENT AGENT
# ─────────────────────────────────────────────

class RiskAgent:
    """
    Validates trades against portfolio-level risk constraints.
    Controls position sizing, exposure limits, and stop-loss placement.
    """

    def __init__(self, api: tradeapi.REST, config: TradingConfig):
        self.api = api
        self.config = config
        self.logger = logging.getLogger("RiskAgent")
        self.daily_pnl = 0.0

    def get_account_state(self) -> dict:
        account = self.api.get_account()
        positions = self.api.list_positions()
        return {
            "equity": float(account.equity),
            "cash": float(account.cash),
            "buying_power": float(account.buying_power),
            "positions": {p.symbol: {
                "qty": int(p.qty),
                "market_value": float(p.market_value),
                "avg_entry": float(p.avg_entry_price),
                "unrealized_pnl": float(p.unrealized_pl),
                "current_price": float(p.current_price),
            } for p in positions},
        }

    def evaluate(self, signal: TradeSignal) -> RiskDecision:
        """Decide whether to approve a trade and how to size it."""
        state = self.get_account_state()
        equity = state["equity"]
        price = signal.indicators["price"]
        atr = signal.indicators.get("atr", price * 0.02)

        # ── Check daily loss limit ──
        if self.daily_pnl < -(equity * self.config.max_daily_loss_pct):
            return RiskDecision(
                approved=False, position_size=0,
                reason=f"Daily loss limit hit (PnL: ${self.daily_pnl:.2f})"
            )

        # ── BUY checks ──
        if signal.direction == SignalDirection.BUY:
            # Already holding?
            if signal.symbol in state["positions"]:
                return RiskDecision(
                    approved=False, position_size=0,
                    reason=f"Already holding {signal.symbol}"
                )

            # Total exposure check
            total_invested = sum(
                p["market_value"] for p in state["positions"].values()
            )
            if total_invested / equity > self.config.max_total_exposure:
                return RiskDecision(
                    approved=False, position_size=0,
                    reason=f"Total exposure {total_invested/equity:.0%} exceeds limit"
                )

            # Position sizing (volatility-adjusted)
            max_dollar = equity * self.config.max_position_pct
            risk_per_share = atr * 2  # 2x ATR as risk unit
            shares_by_risk = int(max_dollar * 0.02 / risk_per_share) if risk_per_share > 0 else 0
            shares_by_cap = int(max_dollar / price)
            position_size = max(1, min(shares_by_risk, shares_by_cap))

            # Can we afford it?
            cost = position_size * price
            if cost > state["cash"] * 0.95:
                position_size = int((state["cash"] * 0.95) / price)

            if position_size < 1:
                return RiskDecision(
                    approved=False, position_size=0,
                    reason="Insufficient buying power"
                )

            stop_loss = round(price * (1 - self.config.stop_loss_pct), 2)
            take_profit = round(price * (1 + self.config.take_profit_pct), 2)

            return RiskDecision(
                approved=True,
                position_size=position_size,
                reason=f"Approved: {position_size} shares (${cost:.2f})",
                stop_loss_price=stop_loss,
                take_profit_price=take_profit,
            )

        # ── SELL checks ──
        elif signal.direction == SignalDirection.SELL:
            if signal.symbol not in state["positions"]:
                return RiskDecision(
                    approved=False, position_size=0,
                    reason=f"No position in {signal.symbol} to sell"
                )

            qty = state["positions"][signal.symbol]["qty"]
            return RiskDecision(
                approved=True,
                position_size=qty,
                reason=f"Approved: sell all {qty} shares",
            )

        return RiskDecision(approved=False, position_size=0, reason="HOLD signal")


# ─────────────────────────────────────────────
# 5. EXECUTION AGENT
# ─────────────────────────────────────────────

class ExecutionAgent:
    """
    Handles order placement, monitoring, and lifecycle management.
    Supports market and limit orders with stop-loss brackets.
    """

    def __init__(self, api: tradeapi.REST, config: TradingConfig):
        self.api = api
        self.config = config
        self.logger = logging.getLogger("ExecutionAgent")

    def execute(
        self,
        signal: TradeSignal,
        risk: RiskDecision,
    ) -> Optional[dict]:
        """Place an order based on signal and risk decision."""
        if not risk.approved:
            self.logger.info(f"Trade rejected: {risk.reason}")
            return None

        side = "buy" if signal.direction == SignalDirection.BUY else "sell"
        price = signal.indicators["price"]

        try:
            # ── Limit order with bracket (stop-loss + take-profit) ──
            if (
                self.config.order_type == "limit"
                and signal.direction == SignalDirection.BUY
                and risk.stop_loss_price
                and risk.take_profit_price
            ):
                limit_price = round(price * (1 + self.config.limit_offset_pct), 2)

                order = self.api.submit_order(
                    symbol=signal.symbol,
                    qty=risk.position_size,
                    side=side,
                    type="limit",
                    time_in_force="day",
                    limit_price=str(limit_price),
                    order_class="bracket",
                    stop_loss={"stop_price": str(risk.stop_loss_price)},
                    take_profit={"limit_price": str(risk.take_profit_price)},
                )
            else:
                # Simple market order (for sells or if configured)
                order = self.api.submit_order(
                    symbol=signal.symbol,
                    qty=risk.position_size,
                    side=side,
                    type="market",
                    time_in_force="day",
                )

            result = {
                "order_id": order.id,
                "symbol": signal.symbol,
                "side": side,
                "qty": risk.position_size,
                "type": order.type,
                "status": order.status,
                "submitted_at": str(order.submitted_at),
            }

            self.logger.info(
                f"ORDER PLACED: {side.upper()} {risk.position_size} "
                f"{signal.symbol} | Status: {order.status}"
            )
            return result

        except Exception as e:
            self.logger.error(f"Order failed for {signal.symbol}: {e}")
            return None

    def check_open_orders(self) -> list:
        """Monitor status of open orders."""
        orders = self.api.list_orders(status="open")
        return [{
            "id": o.id,
            "symbol": o.symbol,
            "side": o.side,
            "qty": o.qty,
            "filled_qty": o.filled_qty,
            "status": o.status,
        } for o in orders]


# ─────────────────────────────────────────────
# 6. PORTFOLIO MONITOR
# ─────────────────────────────────────────────

class PortfolioMonitor:
    """Tracks and reports portfolio performance."""

    def __init__(self, api: tradeapi.REST):
        self.api = api
        self.logger = logging.getLogger("Monitor")

    def report(self) -> dict:
        account = self.api.get_account()
        positions = self.api.list_positions()

        portfolio = {
            "equity": float(account.equity),
            "cash": float(account.cash),
            "buying_power": float(account.buying_power),
            "daily_pnl": float(account.equity) - float(account.last_equity),
            "daily_pnl_pct": (
                (float(account.equity) - float(account.last_equity))
                / float(account.last_equity) * 100
            ),
            "positions": [],
        }

        for p in positions:
            portfolio["positions"].append({
                "symbol": p.symbol,
                "qty": int(p.qty),
                "avg_entry": float(p.avg_entry_price),
                "current_price": float(p.current_price),
                "market_value": float(p.market_value),
                "unrealized_pnl": float(p.unrealized_pl),
                "unrealized_pnl_pct": float(p.unrealized_plpc) * 100,
            })

        return portfolio

    def print_report(self):
        r = self.report()
        print("\n" + "=" * 60)
        print(f"  PORTFOLIO REPORT — {datetime.now().strftime('%Y-%m-%d %H:%M')}")
        print("=" * 60)
        print(f"  Equity:       ${r['equity']:>12,.2f}")
        print(f"  Cash:         ${r['cash']:>12,.2f}")
        print(f"  Daily P&L:    ${r['daily_pnl']:>12,.2f} ({r['daily_pnl_pct']:+.2f}%)")
        print("-" * 60)

        if r["positions"]:
            print(f"  {'Symbol':<8} {'Qty':>5} {'Entry':>10} {'Price':>10} {'P&L':>10} {'P&L%':>8}")
            print("  " + "-" * 53)
            for p in r["positions"]:
                print(
                    f"  {p['symbol']:<8} {p['qty']:>5} "
                    f"${p['avg_entry']:>9,.2f} ${p['current_price']:>9,.2f} "
                    f"${p['unrealized_pnl']:>9,.2f} {p['unrealized_pnl_pct']:>+7.2f}%"
                )
        else:
            print("  No open positions.")

        print("=" * 60 + "\n")


# ─────────────────────────────────────────────
# 7. ORCHESTRATOR — Ties Everything Together
# ─────────────────────────────────────────────

class TradingOrchestrator:
    """
    Main loop: scan → signal → risk check → execute → report.
    """

    def __init__(self, config: TradingConfig = None):
        self.config = config or TradingConfig()
        self.api = tradeapi.REST(
            self.config.api_key,
            self.config.api_secret,
            self.config.base_url,
            api_version="v2",
        )
        self.signal_agent = MomentumSignalAgent(self.api, self.config)
        self.risk_agent = RiskAgent(self.api, self.config)
        self.execution_agent = ExecutionAgent(self.api, self.config)
        self.monitor = PortfolioMonitor(self.api)
        self.logger = logging.getLogger("Orchestrator")
        self.trade_log = []

    def run_scan(self):
        """Run a full scan across all symbols."""
        self.logger.info(f"Starting scan of {len(self.config.symbols)} symbols...")
        clock = self.api.get_clock()

        if not clock.is_open:
            self.logger.info("Market is closed. Skipping scan.")
            return

        for symbol in self.config.symbols:
            try:
                # Step 1: Generate signal
                signal = self.signal_agent.generate_signal(symbol)
                if signal is None:
                    continue

                self.logger.info(f"  {signal}")

                if signal.direction == SignalDirection.HOLD:
                    continue

                # Step 2: Risk check
                risk = self.risk_agent.evaluate(signal)
                self.logger.info(f"    Risk: {risk.reason}")

                if not risk.approved:
                    continue

                # Step 3: Execute
                result = self.execution_agent.execute(signal, risk)
                if result:
                    self.trade_log.append({
                        "signal": signal,
                        "risk": risk,
                        "order": result,
                        "timestamp": datetime.now(),
                    })

            except Exception as e:
                self.logger.error(f"Error processing {symbol}: {e}")
                continue

        # Step 4: Report
        self.monitor.print_report()

        # Show open orders
        open_orders = self.execution_agent.check_open_orders()
        if open_orders:
            self.logger.info(f"Open orders: {len(open_orders)}")
            for o in open_orders:
                self.logger.info(
                    f"  {o['side'].upper()} {o['qty']} {o['symbol']} "
                    f"— {o['status']} (filled: {o['filled_qty']})"
                )

    def run_continuous(self, interval_minutes: int = 30):
        """Run scans continuously during market hours."""
        self.logger.info(
            f"Starting continuous trading (scan every {interval_minutes} min)"
        )
        while True:
            try:
                self.run_scan()
                self.logger.info(
                    f"Next scan in {interval_minutes} minutes..."
                )
                time.sleep(interval_minutes * 60)
            except KeyboardInterrupt:
                self.logger.info("Shutting down gracefully...")
                self.monitor.print_report()
                break
            except Exception as e:
                self.logger.error(f"Scan error: {e}")
                time.sleep(60)


# ─────────────────────────────────────────────
# 8. ENTRY POINT
# ─────────────────────────────────────────────

if __name__ == "__main__":
    # Setup logging
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
        datefmt="%H:%M:%S",
    )

    # ── Option A: Single scan ──
    config = TradingConfig()
    orchestrator = TradingOrchestrator(config)
    orchestrator.run_scan()

    # ── Option B: Continuous trading (uncomment below) ──
    # orchestrator.run_continuous(interval_minutes=30)