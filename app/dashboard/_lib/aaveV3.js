import { getAddress, isAddress } from "viem";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";

/**
 * Official Aave V3 Core market addresses from bgd-labs/aave-address-book
 * (https://github.com/bgd-labs/aave-address-book, main as of 30 Nov 2026).
 * USDC underlyings match the dashboard deposit-list tokens (native USDC
 * on Arbitrum, Optimism, and Polygon; there is no Aave V3 market on Robinhood).
 * Base Sepolia is not in that core book. Its pool and USDC come from the
 * live deployment manifest. The manifest has no protocol data provider, so
 * that market is read from the pool's getReserveData.
 */

export const RAY = 10n ** 27n;
export const SECONDS_PER_YEAR = 31_536_000n;

export const aaveProtocolDataProviderAbi = [
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "unbacked", type: "uint256" },
      { name: "accruedToTreasuryScaled", type: "uint256" },
      { name: "totalAToken", type: "uint256" },
      { name: "totalStableDebt", type: "uint256" },
      { name: "totalVariableDebt", type: "uint256" },
      { name: "liquidityRate", type: "uint256" },
      { name: "variableBorrowRate", type: "uint256" },
      { name: "stableBorrowRate", type: "uint256" },
      { name: "averageStableBorrowRate", type: "uint256" },
      { name: "liquidityIndex", type: "uint256" },
      { name: "variableBorrowIndex", type: "uint256" },
      { name: "lastUpdateTimestamp", type: "uint40" },
    ],
  },
];

/** @type {Record<number, { name: string, pool: `0x${string}`, dataProvider: `0x${string}`, usdc: `0x${string}`, market: string }>} */
export const AAVE_V3_USDC_MARKETS = {
  1: {
    name: "Ethereum",
    market: "Aave V3 Ethereum",
    pool: "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2",
    dataProvider: "0x0a16f2FCC0D44FaE41cc54e079281D84A363bECD",
    usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  },
  8453: {
    name: "Base",
    market: "Aave V3 Base",
    pool: "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5",
    dataProvider: "0x0F43731EB8d45A581f4a36DD74F5f358bc90C73A",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  },
  42161: {
    name: "Arbitrum",
    market: "Aave V3 Arbitrum",
    pool: "0x794a61358D6845594F94dc1DB02A252b5b4814aD",
    dataProvider: "0x243Aa95cAC2a25651eda86e80bEe66114413c43b",
    usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  },
  10: {
    name: "Optimism",
    market: "Aave V3 Optimism",
    pool: "0x794a61358D6845594F94dc1DB02A252b5b4814aD",
    dataProvider: "0x243Aa95cAC2a25651eda86e80bEe66114413c43b",
    usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
  },
  137: {
    name: "Polygon",
    market: "Aave V3 Polygon",
    pool: "0x794a61358D6845594F94dc1DB02A252b5b4814aD",
    dataProvider: "0x243Aa95cAC2a25651eda86e80bEe66114413c43b",
    usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
  },
  43114: {
    name: "Avalanche",
    market: "Aave V3 Avalanche",
    pool: "0x794a61358D6845594F94dc1DB02A252b5b4814aD",
    dataProvider: "0x243Aa95cAC2a25651eda86e80bEe66114413c43b",
    usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",
  },
};

/**
 * Aave V3 Pool.getReserveData. currentLiquidityRate is the same ray the
 * protocol data provider exposes as liquidityRate.
 */
export const aavePoolReserveAbi = [
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "configuration", type: "uint256" },
      { name: "liquidityIndex", type: "uint128" },
      { name: "currentLiquidityRate", type: "uint128" },
      { name: "variableBorrowIndex", type: "uint128" },
      { name: "currentVariableBorrowRate", type: "uint128" },
      { name: "currentStableBorrowRate", type: "uint128" },
      { name: "lastUpdateTimestamp", type: "uint40" },
      { name: "id", type: "uint16" },
      { name: "aTokenAddress", type: "address" },
      { name: "stableDebtTokenAddress", type: "address" },
      { name: "variableDebtTokenAddress", type: "address" },
      { name: "interestRateStrategyAddress", type: "address" },
      { name: "accruedToTreasury", type: "uint128" },
      { name: "unbacked", type: "uint128" },
      { name: "isolationModeTotalDebt", type: "uint128" },
    ],
  },
];

function baseSepoliaAaveMarket() {
  if (baseSepoliaManifest?.broadcast !== true) return null;
  if (Number(baseSepoliaManifest.chainId) !== 84532) return null;
  const pool = baseSepoliaManifest.aavePool;
  const usdc = baseSepoliaManifest.usdc;
  if (typeof pool !== "string" || typeof usdc !== "string") return null;
  if (!isAddress(pool) || !isAddress(usdc)) return null;
  return {
    name: "Base Sepolia",
    market: "Aave V3 Base Sepolia",
    pool: getAddress(pool),
    dataProvider: null,
    usdc: getAddress(usdc),
    source: "pool",
  };
}

export function aaveUsdcMarket(chainId) {
  if (chainId == null) return null;
  if (Number(chainId) === 84532) return baseSepoliaAaveMarket();
  return AAVE_V3_USDC_MARKETS[chainId] || null;
}

/**
 * Convert an Aave liquidityRate (ray, 27 decimals) to a supply APY.
 * APY = (1 + rate / RAY / SECONDS_PER_YEAR) ** SECONDS_PER_YEAR - 1
 * Matches the official Aave UI compounded-rate formula. Returns a decimal
 * (0.0513 = 5.13%), or null if the input cannot be used.
 */
export function rayToSupplyApy(liquidityRate) {
  let rate;
  try {
    rate = BigInt(liquidityRate);
  } catch {
    return null;
  }
  if (rate < 0n) return null;
  if (rate === 0n) return 0;

  const apr = Number(rate) / Number(RAY);
  if (!Number.isFinite(apr)) return null;
  const seconds = Number(SECONDS_PER_YEAR);
  const apy = (1 + apr / seconds) ** seconds - 1;
  return Number.isFinite(apy) ? apy : null;
}

export function formatApyPercent(apy, fractionDigits = 2) {
  if (apy == null || !Number.isFinite(apy)) return null;
  const pct = apy * 100;
  const digits = pct !== 0 && Math.abs(pct) < 0.01 ? 4 : fractionDigits;
  return `${pct.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}%`;
}

/** Unpack Pool.getReserveData; currentLiquidityRate is the 3rd value (index 2). */
export function unpackPoolLiquidityRate(result) {
  if (result == null) return null;
  if (Array.isArray(result)) return result[2] ?? null;
  if (typeof result === "object" && result.currentLiquidityRate != null) return result.currentLiquidityRate;
  return null;
}

/** Unpack getReserveData; liquidityRate is the 6th value (index 5). */
export function unpackLiquidityRate(result) {
  if (result == null) return null;
  if (Array.isArray(result)) return result[5] ?? null;
  if (typeof result === "object" && result.liquidityRate != null) return result.liquidityRate;
  return null;
}
