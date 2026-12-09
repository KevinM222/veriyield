/**
 * Names shown by the RainbowKit chain selector, in the same order as
 * `chains` in app/providers.js. The guardrail caption uses this list.
 * providers.js itself is not imported here.
 */
export const SELECTOR_CHAIN_NAMES = [
  "Base",
  "Ethereum",
  "Arbitrum",
  "Optimism",
  "Polygon",
  "Avalanche",
  "Robinhood Chain",
  "Base Sepolia",
];

export function selectorChainList() {
  return SELECTOR_CHAIN_NAMES.join(", ");
}
