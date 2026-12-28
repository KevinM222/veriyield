/**
 * Sentinel inputs for the rebalance handler. Evaluation reuses evaluateSentinel
 * from the monitor. Extra views ride in the same Multicall3 read as the rebalancer.
 */
import { type Hex, decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { rebalancerCallCount, type RebalancerTarget } from "../peg-rate-verification/rebalancerRead";
import { type Call, type CallResult, aggregatorV3Abi, errorText } from "../peg-rate-verification/multicall";
import {
  evaluateSentinel,
  type SentinelPolicy,
  type SentinelSnapshot,
  type Tier,
} from "../peg-rate-verification/sentinel";
import type { WriterConfig } from "./config";

function targetOf(cfg: WriterConfig): RebalancerTarget {
  const e8 = (x: number) => BigInt(Math.round(x * 1e8));
  return {
    label: "v2",
    chainName: cfg.chainSelectorName,
    multicall3: cfg.multicall3,
    readBlock: "latest",
    vault: cfg.vault,
    strategy: cfg.strategy,
    guard: cfg.guard,
    asset: cfg.asset,
    usdcUsdFeed: cfg.usdcUsdFeed,
    ethUsdFeed: cfg.rebalancer.ethUsdFeed,
    receiver: cfg.rebalancerAdapter,
    tradingStrategy: null,
    usdcRules: {
      maxAgeSeconds: cfg.feedHeartbeatSeconds + cfg.stalenessMarginSeconds,
      pegMin: e8(cfg.pegMin),
      pegMax: e8(cfg.pegMax),
    },
  };
}

const hookAbi = parseAbi([
  "function cap() view returns (uint256)",
  "function launchUnpaused() view returns (bool)",
  "function pausedUntil() view returns (uint256)",
  "function pauseUsed() view returns (uint256)",
]);
const guardianAbi = parseAbi(["function guardian() view returns (address)"]);
const strategyAbi = parseAbi([
  "function totalAssets() view returns (uint256)",
  "function emergencyAdmin() view returns (address)",
]);
const seqAbi = parseAbi(["function isTestnetSequencerBypass() view returns (bool)"]);
const vaultAbi = parseAbi([
  "function strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)",
]);

const h = (a: string) => a as Hex;
const call = (target: string, abi: readonly unknown[], functionName: string, args?: readonly unknown[]): Call => ({
  target: h(target),
  callData: encodeFunctionData({ abi, functionName, args } as never),
});

/** Views the rebalancer multicall does not already return, in decode order. */
export function sentinelExtraCalls(cfg: WriterConfig): Call[] {
  return [
    call(cfg.guardianModule, guardianAbi, "guardian"),
    { target: h(cfg.usdcUsdFeed), callData: encodeFunctionData({ abi: aggregatorV3Abi, functionName: "latestRoundData" }) },
    { target: h(cfg.sequencerFeed), callData: encodeFunctionData({ abi: aggregatorV3Abi, functionName: "latestRoundData" }) },
    call(cfg.sequencerFeed, seqAbi, "isTestnetSequencerBypass"),
    call(cfg.vault, vaultAbi, "strategies", [h(cfg.strategy)]),
    call(cfg.strategy, strategyAbi, "totalAssets"),
    call(cfg.strategy, strategyAbi, "emergencyAdmin"),
    call(cfg.hook, hookAbi, "cap"),
    call(cfg.hook, hookAbi, "launchUnpaused"),
    call(cfg.hook, hookAbi, "pausedUntil"),
    call(cfg.hook, hookAbi, "pauseUsed"),
  ];
}

export function sentinelPolicy(cfg: WriterConfig): SentinelPolicy {
  return {
    ...cfg.sentinel,
    feed: {
      heartbeatSeconds: cfg.feedHeartbeatSeconds,
      stalenessMarginSeconds: cfg.stalenessMarginSeconds,
      lateGraceSeconds: cfg.feedLateGraceSeconds,
      criticalHeadroomSeconds: cfg.feedCriticalHeadroomSeconds,
      hookDepegMin: BigInt(cfg.hookDepegMin),
      hookDepegMax: BigInt(cfg.hookDepegMax),
    },
    sequencerGraceSeconds: cfg.sequencerGraceSeconds,
    expectShutdown: cfg.expectShutdown,
  };
}

type Dec<T> = { ok: true; v: T } | { ok: false; e: string };
function dec<T>(r: CallResult | undefined, abi: readonly unknown[], fn: string): Dec<T> {
  if (!r) return { ok: false, e: "missing result" };
  if (!r.success) return { ok: false, e: "reverted" };
  if (r.returnData === "0x") return { ok: false, e: "empty return data" };
  try {
    return { ok: true, v: decodeFunctionResult({ abi, functionName: fn, data: r.returnData } as never) as T };
  } catch (e) {
    return { ok: false, e: errorText(e) };
  }
}

export function sentinelSnapshotFromWrite(
  cfg: WriterConfig,
  results: CallResult[] | null,
  readError: string | undefined,
  nowSeconds: number,
): SentinelSnapshot {
  const errors: Record<string, string> = {};
  const baseCount = rebalancerCallCount(targetOf(cfg));
  const extra = results ? results.slice(baseCount) : null;
  const take = <T>(key: string, d: Dec<T>): T | null => {
    if (d.ok) return d.v;
    errors[key] = d.e;
    return null;
  };
  const ts = results ? take<bigint>("blockTimestamp", dec(results[0], parseAbi(["function getCurrentBlockTimestamp() view returns (uint256)"]), "getCurrentBlockTimestamp")) : null;
  const feedRound = extra ? take<readonly [bigint, bigint, bigint, bigint, bigint]>("feed.round", dec(extra[1], aggregatorV3Abi, "latestRoundData")) : null;
  const seqRound = extra ? take<readonly [bigint, bigint, bigint, bigint, bigint]>("sequencer.round", dec(extra[2], aggregatorV3Abi, "latestRoundData")) : null;
  const strat = extra ? take<readonly [bigint, bigint, bigint, bigint]>("strategy.params", dec(extra[4], vaultAbi, "strategies")) : null;
  const decimals = results ? take<number>("feed.decimals", dec(results[16], aggregatorV3Abi, "decimals")) : null;
  const totalAssets = results ? take<bigint>("vault.totalAssets", dec(results[2], parseAbi(["function totalAssets() view returns (uint256)"]), "totalAssets")) : null;
  const totalIdle = results ? take<bigint>("vault.totalIdle", dec(results[3], parseAbi(["function totalIdle() view returns (uint256)"]), "totalIdle")) : null;
  const vaultShut = results ? take<boolean>("vault.isShutdown", dec(results[4], parseAbi(["function isShutdown() view returns (bool)"]), "isShutdown")) : null;
  const strategyShut = results ? take<boolean>("strategy.isShutdown", dec(results[7], parseAbi(["function isShutdown() view returns (bool)"]), "isShutdown")) : null;
  const configs4 = results ? dec<readonly [boolean, bigint, bigint, bigint]>(results[8], parseAbi(["function configs(address) view returns (bool,uint256,uint256,uint256)"]), "configs") : { ok: false as const, e: "missing" };
  const configs3 = !configs4.ok && results ? dec<readonly [boolean, bigint, bigint]>(results[8], parseAbi(["function configs(address) view returns (bool,uint256,uint256)"]), "configs") : null;
  const configs = configs4.ok ? configs4 : configs3?.ok ? { ok: true as const, v: [configs3.v[0], configs3.v[1], configs3.v[2], 0n] as const } : configs4;
  const minIdle = results ? take<bigint>("allocator.minIdleBps", dec(results[11], parseAbi(["function minIdleBps() view returns (uint256)"]), "minIdleBps")) : null;
  const round = (v: readonly [bigint, bigint, bigint, bigint, bigint] | null) =>
    v ? { roundId: v[0], answer: v[1], startedAt: v[2], updatedAt: v[3], answeredInRound: v[4] } : null;

  const snap: SentinelSnapshot = {
    readAt: ts != null ? Number(ts) : nowSeconds,
    readAtSource: ts != null ? "block" : "clock",
    blockNumber: null,
    addresses: {
      guardianModule: cfg.guardianModule,
      vault: cfg.vault,
      strategy: cfg.strategy,
      hook: cfg.hook,
      feed: cfg.usdcUsdFeed,
      sequencerFeed: cfg.sequencerFeed,
    },
    guardian: extra ? take<string>("guardian", dec(extra[0], guardianAbi, "guardian")) : null,
    feed: { round: round(feedRound), decimals: decimals == null ? null : Number(decimals) },
    sequencer: {
      round: round(seqRound),
      testnetBypass: extra ? take<boolean>("sequencer.testnetBypass", dec(extra[3], seqAbi, "isTestnetSequencerBypass")) : null,
    },
    vault: { totalAssets, totalIdle, isShutdown: vaultShut },
    strategy: {
      currentDebt: strat ? strat[2] : null,
      maxDebt: strat ? strat[3] : null,
      lastReport: strat ? strat[1] : null,
      totalAssets: extra ? take<bigint>("strategy.totalAssets", dec(extra[5], strategyAbi, "totalAssets")) : null,
      isShutdown: strategyShut,
      emergencyAdmin: extra ? take<string>("strategy.emergencyAdmin", dec(extra[6], strategyAbi, "emergencyAdmin")) : null,
    },
    hook: {
      cap: extra ? take<bigint>("hook.cap", dec(extra[7], hookAbi, "cap")) : null,
      launchUnpaused: extra ? take<boolean>("hook.launchUnpaused", dec(extra[8], hookAbi, "launchUnpaused")) : null,
      pausedUntil: extra ? take<bigint>("hook.pausedUntil", dec(extra[9], hookAbi, "pausedUntil")) : null,
      pauseUsed: extra ? take<bigint>("hook.pauseUsed", dec(extra[10], hookAbi, "pauseUsed")) : null,
    },
    allocator: {
      minIdleBps: minIdle,
      capAbs: configs.ok ? configs.v[1] : null,
      capBps: configs.ok ? configs.v[2] : null,
    },
    errors,
  };
  if (!configs.ok) errors["allocator.configs"] = configs.e;
  if (readError) snap.readError = readError;
  else if (!results) snap.readError = "multicall failed";
  return snap;
}

export function sentinelTierFromWrite(
  cfg: WriterConfig,
  results: CallResult[] | null,
  readError: string | undefined,
  nowSeconds: number,
): Tier {
  return evaluateSentinel(sentinelSnapshotFromWrite(cfg, results, readError, nowSeconds), sentinelPolicy(cfg)).tier;
}
