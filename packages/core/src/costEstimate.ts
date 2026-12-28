export interface CostEstimate {
  costEstimate: number | null;
  pricedSubtotal?: number | null;
  unpricedRequests?: number;
  unpricedTokens?: number;
  unpricedModels?: number;
  cacheWriteHourTokens?: number;
  cacheUnspecifiedTokens?: number;
  pricedRequests?: number;
  pricingDate?: string;
}

export function displayCost(usd: number | null) {
  if (usd === null) return "Unknown";
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}
