import { describe, expect, it } from "vitest";
import { SELECTOR_CHAIN_NAMES, selectorChainList } from "./selectorChains";

describe("selector chain list", () => {
  it("matches the RainbowKit order and includes Base Sepolia", () => {
    expect(SELECTOR_CHAIN_NAMES).toEqual([
      "Base",
      "Ethereum",
      "Arbitrum",
      "Optimism",
      "Polygon",
      "Avalanche",
      "Robinhood Chain",
      "Base Sepolia",
    ]);
    expect(selectorChainList()).toBe(
      "Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche, Robinhood Chain, Base Sepolia",
    );
    expect(selectorChainList()).not.toMatch(/EVM Chains|MATIC/);
  });
});
