import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import { describe, expect, it } from "vitest";
import {
  VAULT_SHARE_SYMBOL,
  baseSepoliaPortfolioTokens,
  portfolioTokensForChain,
} from "./baseSepoliaPortfolio";

const POLYGON = [
  { symbol: "POL", address: null, decimals: 18 },
  { symbol: "USDC", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
  { symbol: "WPOL", address: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", decimals: 18 },
];

const ETHEREUM = [
  { symbol: "ETH", address: null, decimals: 18 },
  { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
];

describe("portfolio tokens", () => {
  it("returns another network's list unchanged, including POL and WPOL", () => {
    expect(portfolioTokensForChain(137, POLYGON)).toBe(POLYGON);
    expect(portfolioTokensForChain(1, ETHEREUM)).toBe(ETHEREUM);
    expect(portfolioTokensForChain(84532, POLYGON)).toBe(POLYGON);
    expect(POLYGON.map((token) => token.symbol)).toEqual(["POL", "USDC", "WPOL"]);
  });

  it("lists native ETH, manifest USDC, and vault shares on Base Sepolia", () => {
    const tokens = portfolioTokensForChain(84532, []);
    expect(tokens.map((token) => token.symbol)).toEqual(["ETH", "USDC", VAULT_SHARE_SYMBOL]);
    expect(tokens[0]).toEqual({ symbol: "ETH", address: null, decimals: 18 });
    expect(tokens[1].address).toBe(baseSepoliaManifest.usdc);
    expect(tokens[1].decimals).toBe(6);
    expect(tokens[2].address).toBe(baseSepoliaManifest.vault);
    expect(tokens[2].decimals).toBe(6);
    expect(portfolioTokensForChain(84532, [])).toBe(tokens);
  });

  it("omits USDC and vault rows when the gate has no addresses", () => {
    const tokens = baseSepoliaPortfolioTokens({ enabled: false, usdc: null, vault: null });
    expect(tokens).toEqual([{ symbol: "ETH", address: null, decimals: 18 }]);
    expect(baseSepoliaPortfolioTokens({
      enabled: false,
      usdc: baseSepoliaManifest.usdc,
      vault: baseSepoliaManifest.vault,
    }).some((token) => token.address)).toBe(false);
  });

  it("returns no tokens for an unsupported chain", () => {
    expect(portfolioTokensForChain(999, [])).toEqual([]);
    expect(portfolioTokensForChain(undefined, undefined)).toEqual([]);
  });
});
