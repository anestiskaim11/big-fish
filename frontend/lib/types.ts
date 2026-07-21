export type MarketRegime = "risk_on" | "risk_off" | "transitioning" | "crisis";

export interface AiTradingRow {
  id: number;
  run_id: string | null;
  as_of: string;
  ticker: string;
  computed_at: string | null;
  agent0_score: number | null;
  agent1_score: number | null;
  agent2_score: number | null;
  combined_score: number | null;
  combiner_weight_agent0: number | null;
  combiner_weight_agent1: number | null;
  combiner_weight_agent2: number | null;
  portfolio_weight: number | null;
  cash_weight: number | null;
}

export interface TickerAnalysis {
  ticker?: string;
  symbol?: string;
  rl_weight?: number;
  rl_combined_score?: number;
  llm_adjusted_weight?: number;
  llm_risk_multiplier?: number;
  sentiment?: number;
  sentiment_score?: number;
  event_flag?: string | null;
  trade_urgency?: string;
  order_type?: string;
  analysis?: string;
  llm_reasoning?: string;
  news_summary?: string;
}

export interface AiTradingLlmRow {
  id: number;
  run_id: string | null;
  as_of: string;
  computed_at: string | null;
  ticker_analyses: TickerAnalysis[] | null;
  market_regime: MarketRegime | null;
  regime_confidence: number | null;
  overall_risk_multiplier: number | null;
  halt_trading: boolean | null;
  halt_reason: string | null;
  market_narrative: string | null;
  portfolio_narrative: string | null;
  trade_plan_narrative: string | null;
  final_weights: Record<string, number> | null;
  final_cash_weight: number | null;
}

export interface AiTradingOrderRow {
  id: number;
  run_id: string | null;
  as_of: string;
  ticker: string;
  side: "buy" | "sell" | string;
  qty: number | null;
  order_type: string | null;
  time_in_force: string | null;
  limit_price: number | null;
  alpaca_order_id: string | null;
  status: "pending" | "filled" | "rejected" | "cancelled" | string | null;
  submitted_at: string | null;
  filled_at: string | null;
  filled_price: number | null;
  filled_qty: number | null;
  error_message: string | null;
}

export interface Candle1dRow {
  id: number;
  ticker: string;
  timestamp: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

export interface TickerRow {
  id: number;
  symbol: string;
  name: string | null;
  active: boolean | null;
  sort_order: number | null;
}

export type TimeWindow = "1D" | "5D" | "1M" | "3M" | "6M" | "1Y" | "ALL";

/** One append-only Alpaca account sample (~2 min job). */
export interface AlpacaEquityTickRow {
  sampled_at: string;
  equity: number | null;
  portfolio_value: number | null;
  cash: number | null;
  raw: unknown;
}

/** Daily account snapshot from Alpaca (one row per NY calendar date). */
export interface AlpacaAccountRow {
  as_of: string;
  computed_at: string | null;
  equity: number | null;
  last_equity: number | null;
  cash: number | null;
  buying_power: number | null;
  portfolio_value: number | null;
  long_market_value: number | null;
  short_market_value: number | null;
  raw: unknown;
}

/** Per-symbol position snapshot (latest `as_of` batch). */
export interface AlpacaPositionRow {
  id: number;
  as_of: string;
  symbol: string;
  computed_at: string | null;
  qty: number | null;
  side: "long" | "short" | string | null;
  avg_entry_price: number | null;
  current_price: number | null;
  market_value: number | null;
  cost_basis: number | null;
  unrealized_pl: number | null;
  unrealized_plpc: number | null;
  change_today: number | null;
  raw: unknown;
}

/** Latest-only Alpaca holding mirror, refreshed every ~2 min by `sync-alpaca-account-tick`. */
export interface AlpacaCurrentHoldingRow {
  symbol: string;
  synced_at: string;
  asset_id: string | null;
  exchange: string | null;
  asset_class: string | null;
  qty: number | null;
  side: "long" | "short" | string | null;
  avg_entry_price: number | null;
  current_price: number | null;
  market_value: number | null;
  cost_basis: number | null;
  unrealized_pl: number | null;
  unrealized_plpc: number | null;
  unrealized_intraday_pl: number | null;
  unrealized_intraday_plpc: number | null;
  change_today: number | null;
  raw: unknown;
}

/** 15-minute Alpaca bar (bar open time UTC). */
export interface Candle15Row {
  ticker: string;
  timestamp: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}
