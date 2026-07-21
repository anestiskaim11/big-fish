export type AgentScoreKey = "agent0_score" | "agent1_score" | "agent2_score";

export const AGENT_SERIES: readonly {
  key: AgentScoreKey;
  label: string;
  description: string;
  color: string;
}[] = [
  {
    key: "agent0_score",
    label: "Alpha Hunter",
    description:
      "Maximizes raw excess returns. Aggressive — seeks the highest-returning positions regardless of volatility.",
    color: "#ff6b6b",
  },
  {
    key: "agent1_score",
    label: "Risk Balancer",
    description: "Maximizes risk-adjusted returns (Sharpe ratio). Balances return against volatility for consistent performance.",
    color: "#448aff",
  },
  {
    key: "agent2_score",
    label: "Drawdown Guard",
    description: "Minimizes downside risk (Sortino ratio). Focuses on avoiding large losses while capturing upside.",
    color: "#00c853",
  },
] as const;

