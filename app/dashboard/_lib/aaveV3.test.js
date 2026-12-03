import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import {
  RAY,
  SECONDS_PER_YEAR,
  aaveUsdcMarket,
  formatApyPercent,
  rayToSupplyApy,
  unpackLiquidityRate,
  unpackPoolLiquidityRate,
} from "./aaveV3";

describe("rayToSupplyApy", () => {
  it("returns 0 for a zero liquidity rate", () => {
    expect(rayToSupplyApy(0n)).toBe(0);
    expect(rayToSupplyApy("0")).toBe(0);
  });

  it("compounds a 5% APR ray into a slightly higher APY", () => {
    const fivePercentApr = RAY / 20n;
    const apy = rayToSupplyApy(fivePercentApr);
    expect(apy).toBeGreaterThan(0.05);
    expect(apy).toBeCloseTo(Math.expm1(0.05), 8);
    expect(formatApyPercent(apy)).toBe("5.13%");
  });

  it("compounds a 100% APR ray toward e - 1", () => {
    expect(rayToSupplyApy(RAY)).toBeCloseTo(Math.E - 1, 6);
  });

  it("rejects unusable inputs", () => {
    expect(rayToSupplyApy(-1n)).toBeNull();
    expect(rayToSupplyApy(undefined)).toBeNull();
    expect(rayToSupplyApy("nope")).toBeNull();
  });
});

describe("formatApyPercent and unpackLiquidityRate", () => {
  it("formats ordinary and tiny percents without inventing a number", () => {
    expect(formatApyPercent(0)).toBe("0.00%");
    expect(formatApyPercent(0.0842)).toBe("8.42%");
    expect(formatApyPercent(0.00003)).toBe("0.0030%");
    expect(formatApyPercent(null)).toBeNull();
  });

  it("reads liquidityRate from the official data-provider tuple", () => {
    const tuple = [0n, 0n, 0n, 0n, 0n, 123n, 0n, 0n, 0n, 0n, 0n, 0];
    expect(unpackLiquidityRate(tuple)).toBe(123n);
    expect(unpackLiquidityRate({ liquidityRate: 456n })).toBe(456n);
    expect(unpackLiquidityRate(null)).toBeNull();
  });
});

describe("aaveUsdcMarket", () => {
  it("has official markets on the six dashboard EVM chains and not on Robinhood", () => {
    expect(aaveUsdcMarket(1).dataProvider).toBe("0x0a16f2FCC0D44FaE41cc54e079281D84A363bECD");
    expect(aaveUsdcMarket(8453).usdc).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(aaveUsdcMarket(42161).usdc).toBe("0xaf88d065e77c8cC2239327C5EDb3A432268e5831");
    expect(aaveUsdcMarket(10).usdc).toBe("0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85");
    expect(aaveUsdcMarket(137).usdc).toBe("0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359");
    expect(aaveUsdcMarket(43114).usdc).toBe("0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E");
    expect(aaveUsdcMarket(4663)).toBeNull();
    expect(SECONDS_PER_YEAR).toBe(31_536_000n);
  });

  it("reads the Base Sepolia pool and USDC from the live manifest", () => {
    const market = aaveUsdcMarket(84532);
    expect(market).not.toBeNull();
    expect(market.pool).toBe(getAddress(baseSepoliaManifest.aavePool));
    expect(market.usdc).toBe(getAddress(baseSepoliaManifest.usdc));
    expect(market.dataProvider).toBeNull();
    expect(market.source).toBe("pool");
    expect(baseSepoliaManifest.aavePool.toLowerCase()).toBe("0x8bab6d1b75f19e9ed9fce8b9bd338844ff79ae27");
    expect(baseSepoliaManifest.usdc.toLowerCase()).toBe("0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f");
  });
});

describe("unpackPoolLiquidityRate", () => {
  it("reads currentLiquidityRate from the Aave pool reserve tuple", () => {
    const tuple = [1n, 2n, 482809991872815451827095n, 4n];
    expect(unpackPoolLiquidityRate(tuple)).toBe(482809991872815451827095n);
    expect(unpackPoolLiquidityRate({ currentLiquidityRate: 9n })).toBe(9n);
    expect(unpackPoolLiquidityRate(null)).toBeNull();
    expect(rayToSupplyApy(482809991872815451827095n)).toBeGreaterThan(0);
  });
});
