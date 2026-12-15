/**
 * Agent 3A rebalancer: the read. ONE Multicall3 aggregate3 (allowFailure on every sub-call), no simulations.
 * Pure of the CRE SDK: rebalancerCli.ts (public RPC or fixture) uses it, and a CRE handler could use it unchanged.
 *
 * Layout (fixed; decodeRebalancer relies on it):
 *   0 Multicall3.getCurrentBlockTimestamp()  1 Multicall3.getBlockNumber()
 *   2 vault.totalAssets()   3 vault.totalIdle()   4 vault.isShutdown()   5 vault.strategies(strategy)
 *   6 strategy.estimatedAssets()   7 strategy.isShutdown()
 *   8 guard.configs(strategy)  (3 words before #133: approved, capAbs, capBps; 4 after: + maxLossBps)
 *   9 guard.epochMoveBps()  10 guard.cooldown()  11 guard.minIdleBps()  12 guard.movedThisEpoch()  13 guard.epochStart()
 *  14 guard.lastMove(strategy)  15 USDC/USD latestRoundData()  16 USDC/USD decimals()
 * then, only with a receiver configured (8):
 *  receiver.lastNonce() highestSeenNonce() maxNonceGap() paused() CHAIN_SELECTOR() STRATEGY() GUARD(), guard.allocators(receiver)
 * then, only with a trading strategy configured (5, +1 with a receiver):
 *  trading.getPositionState() limits() isShutdown(), ETH/USD latestRoundData() decimals() [, trading.isTrader(receiver)]
 * ABIs: AllocatorGuard.sol, TestnetVault.sol / IYearnVault.sol, VeriYieldCreReceiver.sol, VeriYieldBoundedTradingStrategy.sol.
 */
import { type Hex, decodeAbiParameters, decodeFunctionResult, encodeFunctionData, parseAbi, size } from "viem";
import type { SepoliaV2Config } from "./config";
import { type Call, type CallResult, aggregatorV3Abi, errorText } from "./multicall";
import { type FeedRound, type GuardState, type PositionState, type RebalancerPolicy, type RebalancerResult, type RebalancerSnapshot, type TradingLimits, evaluateRebalancer, rebalancerMarkdown } from "./rebalancer";
import type { Tier } from "./sentinel";

export type RebalancerTarget = {
  label: string;
  chainName: string;
  multicall3: string;
  readBlock: "finalized" | "latest";
  vault: string;
  strategy: string;
  guard: string;
  asset: string;
  usdcUsdFeed: string;
  ethUsdFeed: string;
  receiver: string | null;
  tradingStrategy: string | null;
  usdcRules: RebalancerSnapshot["usdcRules"];
};

export const rebalancerReadAbi = {
  multicall: parseAbi(["function getCurrentBlockTimestamp() view returns (uint256)", "function getBlockNumber() view returns (uint256)"]),
  vault: parseAbi([
    "function totalAssets() view returns (uint256)",
    "function totalIdle() view returns (uint256)",
    "function isShutdown() view returns (bool)",
    "function strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)",
  ]),
  strategy: parseAbi(["function estimatedAssets() view returns (uint256)", "function isShutdown() view returns (bool)"]),
  guard: parseAbi([
    "function configs(address) view returns (bool approved, uint256 capAbs, uint256 capBps, uint256 maxLossBps)",
    "function epochMoveBps() view returns (uint256)",
    "function cooldown() view returns (uint256)",
    "function minIdleBps() view returns (uint256)",
    "function movedThisEpoch() view returns (uint256)",
    "function epochStart() view returns (uint256)",
    "function lastMove(address) view returns (uint256)",
    "function allocators(address) view returns (bool)",
  ]),
  receiver: parseAbi([
    "function lastNonce() view returns (uint64)",
    "function highestSeenNonce() view returns (uint64)",
    "function maxNonceGap() view returns (uint64)",
    "function paused() view returns (bool)",
    "function CHAIN_SELECTOR() view returns (uint64)",
    "function STRATEGY() view returns (address)",
    "function GUARD() view returns (address)",
  ]),
  trading: parseAbi([
    "struct PositionState { uint256 idleUsdc; uint256 heldWeth; uint256 oracleNav; uint256 remainingTurnover; uint256 nextTradeTime; uint256 highWaterMark; bool breakerTripped; }",
    "function getPositionState() view returns (PositionState)",
    "function limits() view returns (uint256 maxTradeAbs, uint256 turnoverAbs, uint256 maxExposureBps, uint256 cooldown, uint256 maxSlippageBps, uint256 maxDrawdownBps, uint256 ethStaleAfter, uint256 usdcStaleAfter)",
    "function isShutdown() view returns (bool)",
    "function isTrader(address) view returns (bool)",
  ]),
};

export const REBALANCER_BASE_READS = 17;
export function rebalancerCallCount(t: Pick<RebalancerTarget, "receiver" | "tradingStrategy">): number {
  return REBALANCER_BASE_READS + (t.receiver ? 8 : 0) + (t.tradingStrategy ? (t.receiver ? 6 : 5) : 0);
}

/** v2 target from the profile config and its rebalancer block (receiver / trading strategy may be overridden). */
export function rebalancerTargetV2(cfg: SepoliaV2Config, p: RebalancerPolicy, overrides: { receiver?: string | null; tradingStrategy?: string | null } = {}): RebalancerTarget {
  if (!cfg.governance || !cfg.vault.strategy) throw new Error("the v2 config needs governance.allocatorGuard and vault.strategy");
  const e8 = (x: number) => BigInt(Math.round(x * 1e8));
  return {
    label: "v2", chainName: cfg.chainName, multicall3: cfg.multicall3, readBlock: cfg.readBlock ?? "finalized",
    vault: cfg.vault.vault, strategy: cfg.vault.strategy, guard: cfg.governance.allocatorGuard, asset: cfg.vault.expectedAsset,
    usdcUsdFeed: cfg.usdcUsdFeed, ethUsdFeed: p.ethUsdFeed,
    receiver: overrides.receiver !== undefined ? overrides.receiver : p.receiver,
    tradingStrategy: overrides.tradingStrategy !== undefined ? overrides.tradingStrategy : p.tradingStrategy,
    usdcRules: { maxAgeSeconds: cfg.feedHeartbeatSeconds + cfg.stalenessMarginSeconds, pegMin: e8(cfg.pegMin), pegMax: e8(cfg.pegMax) },
  };
}

const h = (a: string) => a as Hex;
const call = (target: string, abi: readonly unknown[], functionName: string, args?: readonly unknown[]): Call => ({ target: h(target), callData: encodeFunctionData({ abi, functionName, args } as never) });

export function rebalancerCalls(t: RebalancerTarget): Call[] {
  const A = rebalancerReadAbi;
  const calls: Call[] = [
    call(t.multicall3, A.multicall, "getCurrentBlockTimestamp"),
    call(t.multicall3, A.multicall, "getBlockNumber"),
    call(t.vault, A.vault, "totalAssets"),
    call(t.vault, A.vault, "totalIdle"),
    call(t.vault, A.vault, "isShutdown"),
    call(t.vault, A.vault, "strategies", [h(t.strategy)]),
    call(t.strategy, A.strategy, "estimatedAssets"),
    call(t.strategy, A.strategy, "isShutdown"),
    call(t.guard, A.guard, "configs", [h(t.strategy)]),
    call(t.guard, A.guard, "epochMoveBps"),
    call(t.guard, A.guard, "cooldown"),
    call(t.guard, A.guard, "minIdleBps"),
    call(t.guard, A.guard, "movedThisEpoch"),
    call(t.guard, A.guard, "epochStart"),
    call(t.guard, A.guard, "lastMove", [h(t.strategy)]),
    call(t.usdcUsdFeed, aggregatorV3Abi, "latestRoundData"),
    call(t.usdcUsdFeed, aggregatorV3Abi, "decimals"),
  ];
  if (t.receiver) {
    for (const fn of ["lastNonce", "highestSeenNonce", "maxNonceGap", "paused", "CHAIN_SELECTOR", "STRATEGY", "GUARD"]) calls.push(call(t.receiver, A.receiver, fn));
    calls.push(call(t.guard, A.guard, "allocators", [h(t.receiver)]));
  }
  if (t.tradingStrategy) {
    calls.push(call(t.tradingStrategy, A.trading, "getPositionState"), call(t.tradingStrategy, A.trading, "limits"), call(t.tradingStrategy, A.trading, "isShutdown"));
    calls.push(call(t.ethUsdFeed, aggregatorV3Abi, "latestRoundData"), call(t.ethUsdFeed, aggregatorV3Abi, "decimals"));
    if (t.receiver) calls.push(call(t.tradingStrategy, A.trading, "isTrader", [h(t.receiver)]));
  }
  return calls;
}

type Dec<T> = { ok: true; v: T } | { ok: false; e: string };
function dec<T>(r: CallResult | undefined, abi: readonly unknown[], fn: string): Dec<T> {
  if (!r) return { ok: false, e: "missing result" };
  if (!r.success) return { ok: false, e: "reverted" + (r.returnData !== "0x" ? " (" + r.returnData.slice(0, 10) + ")" : "") };
  if (r.returnData === "0x") return { ok: false, e: "empty return data (no contract or no such function)" };
  try {
    return { ok: true, v: decodeFunctionResult({ abi, functionName: fn, data: r.returnData } as never) as T };
  } catch (e) {
    return { ok: false, e: errorText(e) };
  }
}

/** configs(strategy): 96 bytes on a guard deployed before #133 (no maxLossBps), 128 bytes after. */
function decConfigs(r: CallResult | undefined): Dec<{ approved: boolean; capAbs: bigint; capBps: bigint; maxLossBps: bigint | null }> {
  if (!r) return { ok: false, e: "missing result" };
  if (!r.success) return { ok: false, e: "reverted" };
  const n = r.returnData === "0x" ? 0 : size(r.returnData);
  try {
    if (n >= 128) {
      const [approved, capAbs, capBps, maxLossBps] = decodeAbiParameters([{ type: "bool" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], r.returnData);
      return { ok: true, v: { approved, capAbs, capBps, maxLossBps } };
    }
    if (n >= 96) {
      const [approved, capAbs, capBps] = decodeAbiParameters([{ type: "bool" }, { type: "uint256" }, { type: "uint256" }], r.returnData);
      return { ok: true, v: { approved, capAbs, capBps, maxLossBps: null } };
    }
  } catch (e) {
    return { ok: false, e: errorText(e) };
  }
  return { ok: false, e: "configs() returned " + n + " bytes" };
}

function feed(round: Dec<readonly [bigint, bigint, bigint, bigint, bigint]>, decimals: Dec<number>): FeedRound | null {
  if (!round.ok || !decimals.ok) return null;
  const [roundId, answer, , updatedAt, answeredInRound] = round.v;
  return { roundId, answer, updatedAt, answeredInRound, decimals: Number(decimals.v) };
}

export function decodeRebalancer(t: RebalancerTarget, results: CallResult[] | null, error: string | undefined, nowSeconds: number, sentinelTier: Tier | null): RebalancerSnapshot {
  const errors: Record<string, string> = {};
  const base: RebalancerSnapshot = {
    label: t.label, readAt: nowSeconds, readAtSource: "clock", blockNumber: null, sentinelTier,
    addresses: { vault: t.vault, strategy: t.strategy, guard: t.guard, asset: t.asset, receiver: t.receiver, tradingStrategy: t.tradingStrategy, usdcUsdFeed: t.usdcUsdFeed, ethUsdFeed: t.ethUsdFeed },
    vault: null, strategy: null, guard: null, usdcFeed: null, usdcRules: t.usdcRules, receiver: null, trading: null, errors,
  };
  if (!results) return { ...base, readError: error ?? "multicall failed" };
  const expected = rebalancerCallCount(t);
  if (results.length !== expected) return { ...base, readError: "multicall returned " + results.length + " results, expected " + expected };
  const A = rebalancerReadAbi;
  const take = <T>(key: string, d: Dec<T>): T | null => {
    if (d.ok) return d.v;
    errors[key] = d.e;
    return null;
  };
  const ts = take<bigint>("blockTimestamp", dec(results[0], A.multicall, "getCurrentBlockTimestamp"));
  const bn = take<bigint>("blockNumber", dec(results[1], A.multicall, "getBlockNumber"));
  const totalAssets = take<bigint>("totalAssets", dec(results[2], A.vault, "totalAssets"));
  const totalIdle = take<bigint>("totalIdle", dec(results[3], A.vault, "totalIdle"));
  const vShut = take<boolean>("vaultIsShutdown", dec(results[4], A.vault, "isShutdown"));
  const strat = take<readonly [bigint, bigint, bigint, bigint]>("strategies", dec(results[5], A.vault, "strategies"));
  const estD = dec<bigint>(results[6], A.strategy, "estimatedAssets");
  if (!estD.ok) errors["estimatedAssets"] = estD.e;
  const sShutD = dec<boolean>(results[7], A.strategy, "isShutdown");
  if (!sShutD.ok) errors["strategyIsShutdown"] = sShutD.e;
  const cfg = take("guardConfigs", decConfigs(results[8]));
  const gNums = (["epochMoveBps", "cooldown", "minIdleBps", "movedThisEpoch", "epochStart"] as const).map((fn, i) => take<bigint>("guard." + fn, dec(results[9 + i], A.guard, fn)));
  const lastMove = take<bigint>("guard.lastMove", dec(results[14], A.guard, "lastMove"));
  const usdcFeed = feed(dec(results[15], aggregatorV3Abi, "latestRoundData"), dec(results[16], aggregatorV3Abi, "decimals"));
  if (!usdcFeed) errors["usdcUsdFeed"] = "latestRoundData/decimals unreadable";
  const guard: GuardState | null = cfg && gNums.every((x) => x != null) && lastMove != null
    ? { ...cfg, epochMoveBps: gNums[0]!, cooldown: gNums[1]!, minIdleBps: gNums[2]!, movedThisEpoch: gNums[3]!, epochStart: gNums[4]!, lastMove }
    : null;
  let i = REBALANCER_BASE_READS;
  let receiver: RebalancerSnapshot["receiver"] = null;
  if (t.receiver) {
    const r = results.slice(i, i + 8);
    i += 8;
    const ln = take<bigint>("receiver.lastNonce", dec(r[0], A.receiver, "lastNonce"));
    const hs = take<bigint>("receiver.highestSeenNonce", dec(r[1], A.receiver, "highestSeenNonce"));
    const gap = take<bigint>("receiver.maxNonceGap", dec(r[2], A.receiver, "maxNonceGap"));
    const paused = take<boolean>("receiver.paused", dec(r[3], A.receiver, "paused"));
    const sel = take<bigint>("receiver.CHAIN_SELECTOR", dec(r[4], A.receiver, "CHAIN_SELECTOR"));
    const rs = take<string>("receiver.STRATEGY", dec(r[5], A.receiver, "STRATEGY"));
    const rg = take<string>("receiver.GUARD", dec(r[6], A.receiver, "GUARD"));
    const alloc = dec<boolean>(r[7], A.guard, "allocators");
    if (ln != null && hs != null && gap != null && paused != null && sel != null && rs != null && rg != null) {
      receiver = { lastNonce: ln, highestSeenNonce: hs, maxNonceGap: gap, paused, chainSelector: sel, strategy: rs, guard: rg, isAllocator: alloc.ok ? alloc.v : null, isTrader: null };
    }
  }
  let trading: RebalancerSnapshot["trading"] = null;
  if (t.tradingStrategy) {
    const r = results.slice(i, i + (t.receiver ? 6 : 5));
    const pos = take<PositionState>("trading.getPositionState", dec(r[0], A.trading, "getPositionState"));
    const lim = take<readonly bigint[]>("trading.limits", dec(r[1], A.trading, "limits"));
    const shut = take<boolean>("trading.isShutdown", dec(r[2], A.trading, "isShutdown"));
    const ethFeed = feed(dec(r[3], aggregatorV3Abi, "latestRoundData"), dec(r[4], aggregatorV3Abi, "decimals"));
    if (!ethFeed) errors["ethUsdFeed"] = "latestRoundData/decimals unreadable";
    if (t.receiver && receiver) {
      const tr = dec<boolean>(r[5], A.trading, "isTrader");
      receiver.isTrader = tr.ok ? tr.v : null;
    }
    if (pos && lim && shut != null) {
      const limits: TradingLimits = { maxTradeAbs: lim[0]!, turnoverAbs: lim[1]!, maxExposureBps: lim[2]!, cooldown: lim[3]!, maxSlippageBps: lim[4]!, maxDrawdownBps: lim[5]!, ethStaleAfter: lim[6]!, usdcStaleAfter: lim[7]! };
      trading = { position: pos, limits, isShutdown: shut, ethFeed };
    }
  }
  return {
    ...base,
    readAt: ts != null ? Number(ts) : nowSeconds,
    readAtSource: ts != null ? "block" : "clock",
    blockNumber: bn != null ? bn.toString() : null,
    vault: totalAssets != null && totalIdle != null && vShut != null ? { totalAssets, totalIdle, isShutdown: vShut } : null,
    strategy: strat ? { activation: strat[0], currentDebt: strat[2], estimatedAssets: estD.ok ? estD.v : null, isShutdown: sShutD.ok ? sShutD.v : null } : null,
    guard, usdcFeed, receiver, trading,
  };
}

export type RebalancerReport = RebalancerResult & { markdown: string };

export function buildRebalancerReport(t: RebalancerTarget, p: RebalancerPolicy, results: CallResult[] | null, error: string | undefined, nowSeconds: number, sentinelTier: Tier | null): RebalancerReport {
  const r = evaluateRebalancer(decodeRebalancer(t, results, error, nowSeconds, sentinelTier), p);
  return { ...r, markdown: rebalancerMarkdown(r) };
}
