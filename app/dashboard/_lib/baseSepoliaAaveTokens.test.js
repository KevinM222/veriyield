import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import {
  VAULT_SHARE_SYMBOL,
  portfolioTokensForChain,
} from "./baseSepoliaPortfolio";
import { withBaseSepoliaAaveTokens } from "./baseSepoliaAaveTokens";

const POLYGON = [
  { symbol: "POL", address: null, decimals: 18 },
  { symbol: "USDC", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
  { symbol: "WPOL", address: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", decimals: 18 },
];

describe("Base Sepolia Aave faucet tokens", () => {
  it("adds faucet reserves beside the portfolio rows without duplicating them", () => {
    const portfolio = portfolioTokensForChain(84532, []);
    const tokens = withBaseSepoliaAaveTokens(84532, portfolio);
    expect(tokens.filter((token) => token.symbol === "ETH")).toHaveLength(1);
    expect(tokens.filter((token) => token.symbol === "USDC")).toHaveLength(1);
    expect(tokens.filter((token) => token.symbol === VAULT_SHARE_SYMBOL)).toHaveLength(1);
    expect(tokens.find((token) => token.symbol === "USDC").address).toBe(baseSepoliaManifest.usdc);
    expect(tokens.find((token) => token.symbol === "USDC").decimals).toBe(6);
    expect(tokens.find((token) => token.symbol === "WBTC")).toEqual({
      symbol: "WBTC",
      address: getAddress("0x54114591963cf60ef3aa63befd6ec263d98145a4"),
      decimals: 8,
    });
    expect(tokens.find((token) => token.symbol === "LINK")).toEqual({
      symbol: "LINK",
      address: getAddress("0x810d46f9a9027e28f9b01f75e2bdde839da61115"),
      decimals: 18,
    });
    expect(tokens.map((token) => token.symbol)).toEqual([
      "ETH",
      "USDC",
      VAULT_SHARE_SYMBOL,
      "USDT",
      "WBTC",
      "WETH",
      "cbETH",
      "LINK",
    ]);
  });

  it("leaves other networks, including POL and WPOL, unchanged", () => {
    expect(withBaseSepoliaAaveTokens(137, POLYGON)).toEqual(POLYGON);
    expect(withBaseSepoliaAaveTokens(1, [])).toEqual([]);
  });

  it("does not put a Base Sepolia key in the page token map", () => {
    const source = readFileSync(new URL("../page.js", import.meta.url), "utf8");
    expect(source).toContain("portfolioTokensForChain");
    expect(source).toContain("withBaseSepoliaAaveTokens");
    expect(source).not.toMatch(/84532\s*:/);
    expect(source).not.toContain("EVM Chains");
  });
});
