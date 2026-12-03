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

// ---------------------------------------------------------------- governance (live, 3 Dec 2026)
import { encodeFunctionResult as encResult, parseAbi } from "viem";
import { GOVERNANCE_KEYS } from "./governance";

export const GOV_LIVE = {
  cap: 1_000_000_000_000n,
  depositLimit: 999_990_000_000n, // cap - totalAssets
  capAbs: 40_000_000_000n,
  capBps: 8_000n,
  epochMoveBps: 2_500n,
  cooldown: 3_600n,
  minIdleBps: 2_000n,
  strategyLastReport: BigInt(FIXTURE_NOW - 65_000),
};

const G = sepoliaCfg.governance!;
const resultFor = (sig: string, value: unknown): CallResult => {
  const abi = parseAbi([`function ${sig}`] as never) as readonly { name: string }[];
  return { success: true, returnData: encResult({ abi, functionName: abi[0]!.name, result: value } as never) };
};

/** One encoded sub-result per governance read, in multicall order, matching live Base Sepolia. */
export const GOV_LIVE_RESULTS: Record<string, CallResult> = {
  hookVault: resultFor("VAULT() view returns (address)", V.vault),
  hookGuardianModule: resultFor("GUARDIAN_MODULE() view returns (address)", G.guardianModule),
  hookTimelock: resultFor("TIMELOCK() view returns (address)", G.timelock48),
  hookCap: resultFor("cap() view returns (uint256)", GOV_LIVE.cap),
  hookLaunchUnpaused: resultFor("launchUnpaused() view returns (bool)", true),
  hookPausedUntil: resultFor("pausedUntil() view returns (uint256)", 0n),
  hookDepositLimit: resultFor("available_deposit_limit(address) view returns (uint256)", GOV_LIVE.depositLimit),
  gmVault: resultFor("VAULT() view returns (address)", V.vault),
  gmTimelock48: resultFor("TIMELOCK_48() view returns (address)", G.timelock48),
  gmTimelock72: resultFor("TIMELOCK_72() view returns (address)", G.timelock72),
  gmGuardian: resultFor("guardian() view returns (address)", G.guardian),
  gmHook: resultFor("hook() view returns (address)", V.hook!),
  gmHookSet: resultFor("hookSet() view returns (bool)", true),
  gmClosed: resultFor("closed() view returns (bool)", true),
  gmTwoKey: resultFor("twoKeyShutdown() view returns (bool)", false),
  gmShutdownAt: resultFor("shutdownAt() view returns (uint256)", 0n),
  gmShutdownConfirmed: resultFor("shutdownConfirmed() view returns (bool)", false),
  agVault: resultFor("VAULT() view returns (address)", V.vault),
  agGuardianModule: resultFor("GUARDIAN_MODULE() view returns (address)", G.guardianModule),
  agTimelock: resultFor("TIMELOCK() view returns (address)", G.timelock72),
  agAllocator: resultFor("allocators(address) view returns (bool)", true),
  agConfig: resultFor("configs(address) view returns (bool approved, uint256 capAbs, uint256 capBps)", [true, GOV_LIVE.capAbs, GOV_LIVE.capBps]),
  agEpochMoveBps: resultFor("epochMoveBps() view returns (uint256)", GOV_LIVE.epochMoveBps),
  agCooldown: resultFor("cooldown() view returns (uint256)", GOV_LIVE.cooldown),
  agMinIdleBps: resultFor("minIdleBps() view returns (uint256)", GOV_LIVE.minIdleBps),
  reporterVault: resultFor("VAULT() view returns (address)", V.vault),
  vaultStrategy: resultFor(
    "strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)",
    [BigInt(FIXTURE_NOW - 100_000), GOV_LIVE.strategyLastReport, LIVE.debt, GOV_LIVE.capAbs],
  ),
  vaultDepositHook: resultFor("deposit_hook() view returns (address)", V.hook!),
  vaultRoleManager: resultFor("role_manager() view returns (address)", G.roleManager),
  vaultTotalAssets: resultFor("totalAssets() view returns (uint256)", LIVE.totalAssets),
  vaultTotalIdle: resultFor("totalIdle() view returns (uint256)", LIVE.idle),
};

export const govResults = (over: Record<string, CallResult> = {}) => GOVERNANCE_KEYS.map((k) => over[k] ?? GOV_LIVE_RESULTS[k]!);

// ---------------------------------------------------------------- flow reconciliation (live, 3 Dec 2026)
import { FLOW_KEYS } from "./flow";

/** Live Base Sepolia at head (block 67,026,646, 19:46:38 UTC), 3 min after the 5,000 USDC deposit + withdraw. */
export const FLOW_LIVE = {
  totalAssets: 10_000_000n,
  totalSupply: 10_000_000n,
  idle: 6_000_001n,
  pricePerShare: 1_000_000n,
  convertToAssets: 1_000_000n,
  convertToShares: 1_000_000n,
  decimals: 6,
  deadShares: 10_000_000n,
  cash: 6_000_001n,
  stratAssets: 4_000_003n,
  aaveLiquidity: 64_660_366_832_149n,
  blockNumber: 67_026_646n,
  blockTimestamp: BigInt(FIXTURE_NOW - 30),
};
/**
 * Real snapshot at block 67,023,585 (19:36:25 UTC): the block of Kevin's 5,000 USDC deposit.
 * Shares minted 1:1, all of it idle, share price unchanged.
 */
export const FLOW_POST_DEPOSIT = {
  ...FLOW_LIVE,
  totalAssets: 5_010_000_000n,
  totalSupply: 5_010_000_000n,
  idle: 5_006_000_001n,
  cash: 5_006_000_001n,
  blockNumber: 67_023_585n,
};

const flowEnc = (sig: string, value: unknown): CallResult => resultFor(sig, value);
export const flowLiveResults = (s: typeof FLOW_LIVE = FLOW_LIVE): Record<string, CallResult> => ({
  totalAssets: flowEnc("totalAssets() view returns (uint256)", s.totalAssets),
  totalSupply: flowEnc("totalSupply() view returns (uint256)", s.totalSupply),
  totalIdle: flowEnc("totalIdle() view returns (uint256)", s.idle),
  pricePerShare: flowEnc("pricePerShare() view returns (uint256)", s.pricePerShare),
  convertToAssets: flowEnc("convertToAssets(uint256) view returns (uint256)", s.convertToAssets),
  convertToShares: flowEnc("convertToShares(uint256) view returns (uint256)", s.convertToShares),
  vaultDecimals: flowEnc("decimals() view returns (uint8)", s.decimals),
  deadShares: flowEnc("balanceOf(address) view returns (uint256)", s.deadShares),
  vaultCash: flowEnc("balanceOf(address) view returns (uint256)", s.cash),
  strategyAssets: flowEnc("totalAssets() view returns (uint256)", s.stratAssets),
  aaveLiquidity: flowEnc("balanceOf(address) view returns (uint256)", s.aaveLiquidity),
  blockNumber: flowEnc("getBlockNumber() view returns (uint256)", s.blockNumber),
  blockTimestamp: flowEnc("getCurrentBlockTimestamp() view returns (uint256)", s.blockTimestamp),
});
export const flowResults = (over: Record<string, CallResult> = {}, base: typeof FLOW_LIVE = FLOW_LIVE) => {
  const live = flowLiveResults(base);
  return FLOW_KEYS.map((k) => over[k] ?? live[k]!);
};
