/** Shared test fixtures: the live Base Sepolia state (read 3 Dec 2026) as Multicall3 sub-results. */
import { encodeFunctionResult, type Hex } from "viem";
import { configSchema } from "./config";
import sepoliaJson from "./config.sepolia.json";
import { aggregatorV3Abi, multicall3Abi, type CallResult } from "./multicall";
import { erc20Abi, SEPOLIA_READS, strategyAbi, vaultAbi, type SepoliaRead } from "./sepolia";

export const sepoliaCfg = configSchema.parse(JSON.parse(JSON.stringify(sepoliaJson))).sepolia!;
const V = sepoliaCfg.vault;
export const FIXTURE_NOW = 1_764_800_000;

// 6,000,001 idle USDC + 4,000,002 in Aave (strategy.totalAssets) vs 10,000,000 booked.
export const LIVE = { totalAssets: 10_000_000n, totalSupply: 10_000_000n, idle: 6_000_001n, debt: 3_999_999n, cash: 6_000_001n, stratAssets: 4_000_002n, aBal: 4_000_002n };

const ok = (returnData: Hex): CallResult => ({ success: true, returnData });
export const LIVE_RESULTS: Record<SepoliaRead, CallResult> = {
  feedRound: ok(encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "latestRoundData", result: [1n, 99_990_000n, BigInt(FIXTURE_NOW - 600), BigInt(FIXTURE_NOW - 600), 1n] })),
  feedDecimals: ok(encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "decimals", result: 8 })),
  asset: ok(encodeFunctionResult({ abi: vaultAbi, functionName: "asset", result: V.expectedAsset as `0x${string}` })),
  totalAssets: ok(encodeFunctionResult({ abi: vaultAbi, functionName: "totalAssets", result: LIVE.totalAssets })),
  totalSupply: ok(encodeFunctionResult({ abi: vaultAbi, functionName: "totalSupply", result: LIVE.totalSupply })),
  isShutdown: ok(encodeFunctionResult({ abi: vaultAbi, functionName: "isShutdown", result: false })),
  strategy: ok(encodeFunctionResult({ abi: vaultAbi, functionName: "strategy", result: V.strategy as `0x${string}` })),
  totalIdle: ok(encodeFunctionResult({ abi: vaultAbi, functionName: "totalIdle", result: LIVE.idle })),
  totalDebt: ok(encodeFunctionResult({ abi: vaultAbi, functionName: "totalDebt", result: LIVE.debt })),
  vaultCash: ok(encodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", result: LIVE.cash })),
  strategyAssets: ok(encodeFunctionResult({ abi: strategyAbi, functionName: "totalAssets", result: LIVE.stratAssets })),
  strategyAToken: ok(encodeFunctionResult({ abi: strategyAbi, functionName: "aToken", result: V.aUsdc as `0x${string}` })),
  strategyVault: ok(encodeFunctionResult({ abi: strategyAbi, functionName: "vault", result: V.vault as `0x${string}` })),
  aTokenBalance: ok(encodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", result: LIVE.aBal })),
};

export const liveResults = (over: Partial<Record<SepoliaRead, CallResult>> = {}) => SEPOLIA_READS.map((k) => over[k] ?? LIVE_RESULTS[k]);
export const aggregate3Reply = (results: CallResult[]): Hex => encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
