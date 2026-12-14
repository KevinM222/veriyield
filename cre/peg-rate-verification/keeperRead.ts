/**
 * Agent 2 keeper: the read. ONE Multicall3 aggregate3 call per deployment (allowFailure on every sub-call) that
 * reads the Reporter, the vault and the strategy, then SIMULATES each Reporter call (eth_call; nothing is sent,
 * no state persists). Pure of the CRE SDK: main.ts (CRE), live.ts (public RPC) and keeperCli.ts all use it.
 *
 * Layout (fixed; decodeKeeper relies on it):
 *   0 Multicall3.getCurrentBlockTimestamp()   1 Multicall3.getBlockNumber()
 *   2 Reporter.VAULT()                        3 Reporter.lastReport(strategy)      4 Reporter.lastVaultReport()
 *   5 vault.strategies(strategy)              6 vault.isShutdown()                 7 vault.totalIdle()
 *   8 vault.roles(reporter)                   9 asset.balanceOf(vault)
 *  10 strategy.estimatedAssets()             11 strategy.isShutdown()             12 strategy.tendTrigger()
 *  preflight (only with policy.preflight), LAST and in this order so a successful simulation cannot change what the
 *  reads above saw, and reportStrategy (which re-books debt) cannot change what the other two simulations see:
 *  13 Reporter.tend(strategy)               14 Reporter.reportVaultIdle()         15 Reporter.reportStrategy(strategy)
 */
import { type Hex, decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { SepoliaConfig, SepoliaV2Config } from "./config";
import { type KeeperPolicy, type KeeperResult, type KeeperSnapshot, type Preflight, type TendTrigger, decodeRevert, encodeReporterCall, evaluateKeeper, keeperMarkdown } from "./keeper";
import { type Call, type CallResult, errorText } from "./multicall";
import type { Tier } from "./sentinel";

export type KeeperTarget = {
  label: string;
  chainName: string;
  multicall3: string;
  readBlock: "finalized" | "latest";
  reporter: string;
  vault: string;
  strategy: string;
  asset: string;
};

/** Read ABIs. Reporter.sol, TestnetVault.sol / IYearnVault.sol, TestnetDirectAaveStrategy.sol / IStrategyControl.sol. */
export const keeperReadAbi = {
  multicall: parseAbi(["function getCurrentBlockTimestamp() view returns (uint256)", "function getBlockNumber() view returns (uint256)"]),
  reporter: parseAbi(["function VAULT() view returns (address)", "function lastReport(address) view returns (uint256)", "function lastVaultReport() view returns (uint256)"]),
  vault: parseAbi([
    "function strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)",
    "function isShutdown() view returns (bool)",
    "function totalIdle() view returns (uint256)",
    "function roles(address) view returns (uint256)",
  ]),
  erc20: parseAbi(["function balanceOf(address) view returns (uint256)"]),
  strategy: parseAbi(["function estimatedAssets() view returns (uint256)", "function isShutdown() view returns (bool)", "function tendTrigger() view returns (bool, bytes)"]),
};

export const KEEPER_READS = 13;
export const keeperCallCount = (p: Pick<KeeperPolicy, "preflight">) => KEEPER_READS + (p.preflight ? 3 : 0);

export function keeperTargetV2(cfg: SepoliaV2Config): KeeperTarget {
  if (!cfg.governance || !cfg.vault.strategy) throw new Error("the v2 config needs governance.reporter and vault.strategy");
  return { label: "v2", chainName: cfg.chainName, multicall3: cfg.multicall3, readBlock: cfg.readBlock ?? "finalized", reporter: cfg.governance.reporter, vault: cfg.vault.vault, strategy: cfg.vault.strategy, asset: cfg.vault.expectedAsset };
}

export function keeperTargetV1(cfg: SepoliaConfig): KeeperTarget {
  if (!cfg.governance || !cfg.vault.strategy) throw new Error("the v1 config needs governance.reporter and vault.strategy");
  return { label: "v1", chainName: cfg.chainName, multicall3: cfg.multicall3, readBlock: cfg.readBlock ?? "finalized", reporter: cfg.governance.reporter, vault: cfg.vault.vault, strategy: cfg.vault.strategy, asset: cfg.vault.expectedAsset };
}

const h = (a: string) => a as Hex;

export function keeperCalls(t: KeeperTarget, p: Pick<KeeperPolicy, "preflight">): Call[] {
  const A = keeperReadAbi;
  const calls: Call[] = [
    { target: h(t.multicall3), callData: encodeFunctionData({ abi: A.multicall, functionName: "getCurrentBlockTimestamp" }) },
    { target: h(t.multicall3), callData: encodeFunctionData({ abi: A.multicall, functionName: "getBlockNumber" }) },
    { target: h(t.reporter), callData: encodeFunctionData({ abi: A.reporter, functionName: "VAULT" }) },
    { target: h(t.reporter), callData: encodeFunctionData({ abi: A.reporter, functionName: "lastReport", args: [h(t.strategy)] }) },
    { target: h(t.reporter), callData: encodeFunctionData({ abi: A.reporter, functionName: "lastVaultReport" }) },
    { target: h(t.vault), callData: encodeFunctionData({ abi: A.vault, functionName: "strategies", args: [h(t.strategy)] }) },
    { target: h(t.vault), callData: encodeFunctionData({ abi: A.vault, functionName: "isShutdown" }) },
    { target: h(t.vault), callData: encodeFunctionData({ abi: A.vault, functionName: "totalIdle" }) },
    { target: h(t.vault), callData: encodeFunctionData({ abi: A.vault, functionName: "roles", args: [h(t.reporter)] }) },
    { target: h(t.asset), callData: encodeFunctionData({ abi: A.erc20, functionName: "balanceOf", args: [h(t.vault)] }) },
    { target: h(t.strategy), callData: encodeFunctionData({ abi: A.strategy, functionName: "estimatedAssets" }) },
    { target: h(t.strategy), callData: encodeFunctionData({ abi: A.strategy, functionName: "isShutdown" }) },
    { target: h(t.strategy), callData: encodeFunctionData({ abi: A.strategy, functionName: "tendTrigger" }) },
  ];
  if (p.preflight) {
    for (const a of ["tend", "reportVaultIdle", "reportStrategy"] as const) calls.push({ target: h(t.reporter), callData: encodeReporterCall(a, t.strategy) });
  }
  return calls;
}

type Dec<T> = { ok: true; v: T } | { ok: false; e: string };

function dec<T>(r: CallResult | undefined, abi: readonly unknown[], fn: string): Dec<T> {
  if (!r) return { ok: false, e: "missing result" };
  if (!r.success) return { ok: false, e: "reverted" + (r.returnData !== "0x" ? " (" + decodeRevert(r.returnData).text + ")" : "") };
  if (r.returnData === "0x") return { ok: false, e: "empty return data (no contract or no such function)" };
  try {
    return { ok: true, v: decodeFunctionResult({ abi, functionName: fn, data: r.returnData } as never) as T };
  } catch (e) {
    return { ok: false, e: errorText(e) };
  }
}

/** Build the snapshot from the reply to keeperCalls(t, p) (or null + error when the whole read failed). */
export function decodeKeeper(t: KeeperTarget, p: KeeperPolicy, results: CallResult[] | null, error: string | undefined, nowSeconds: number, sentinelTier: Tier | null): KeeperSnapshot {
  const errors: Record<string, string> = {};
  const base: KeeperSnapshot = {
    label: t.label,
    readAt: nowSeconds,
    readAtSource: "clock",
    blockNumber: null,
    addresses: { reporter: t.reporter, vault: t.vault, strategy: t.strategy },
    reporterVault: null,
    lastReport: null,
    lastVaultReport: null,
    strategy: null,
    estimatedAssets: null,
    strategyIsShutdown: null,
    vaultIsShutdown: null,
    vaultIdle: null,
    vaultCash: null,
    reporterRoles: null,
    tendTrigger: null,
    preflight: { reportStrategy: null, reportVaultIdle: null, tend: null },
    sentinelTier,
    errors,
  };
  if (!results) return { ...base, readError: error ?? "multicall failed" };
  const expected = keeperCallCount(p);
  if (results.length !== expected) return { ...base, readError: "multicall returned " + results.length + " results, expected " + expected };
  const A = keeperReadAbi;
  const take = <T>(key: string, d: Dec<T>): T | null => {
    if (d.ok) return d.v;
    errors[key] = d.e;
    return null;
  };
  const ts = take<bigint>("blockTimestamp", dec(results[0], A.multicall, "getCurrentBlockTimestamp"));
  const bn = take<bigint>("blockNumber", dec(results[1], A.multicall, "getBlockNumber"));
  const strat = take<readonly [bigint, bigint, bigint, bigint]>("strategy", dec(results[5], A.vault, "strategies"));
  // estimatedAssets failing is not an error for Reporter (it then skips the impairment test), so keep it as null.
  const estD = dec<bigint>(results[10], A.strategy, "estimatedAssets");
  if (!estD.ok) errors["estimatedAssets"] = estD.e;
  const ttD = dec<readonly [boolean, Hex]>(results[12], A.strategy, "tendTrigger");
  const tendTrigger: TendTrigger = ttD.ok ? { supported: true, ready: ttD.v[0] } : { supported: false, error: "tendTrigger() " + ttD.e };
  const pf = (i: number): Preflight | null => {
    if (!p.preflight) return null;
    const r = results[i]!;
    return r.success ? { ok: true } : { ok: false, revert: decodeRevert(r.returnData) };
  };
  return {
    ...base,
    readAt: ts != null ? Number(ts) : nowSeconds,
    readAtSource: ts != null ? "block" : "clock",
    blockNumber: bn != null ? bn.toString() : null,
    reporterVault: take<string>("reporterVault", dec(results[2], A.reporter, "VAULT")),
    lastReport: take<bigint>("lastReport", dec(results[3], A.reporter, "lastReport")),
    lastVaultReport: take<bigint>("lastVaultReport", dec(results[4], A.reporter, "lastVaultReport")),
    strategy: strat ? { activation: strat[0], lastReport: strat[1], currentDebt: strat[2], maxDebt: strat[3] } : null,
    vaultIsShutdown: take<boolean>("vaultIsShutdown", dec(results[6], A.vault, "isShutdown")),
    vaultIdle: take<bigint>("vaultIdle", dec(results[7], A.vault, "totalIdle")),
    reporterRoles: take<bigint>("reporterRoles", dec(results[8], A.vault, "roles")),
    vaultCash: take<bigint>("vaultCash", dec(results[9], A.erc20, "balanceOf")),
    estimatedAssets: estD.ok ? estD.v : null,
    strategyIsShutdown: take<boolean>("strategyIsShutdown", dec(results[11], A.strategy, "isShutdown")),
    tendTrigger,
    preflight: { tend: pf(13), reportVaultIdle: pf(14), reportStrategy: pf(15) },
  };
}

export type KeeperReport = KeeperResult & { markdown: string };

/** Snapshot -> decision -> report (what the CRE workflow attaches as report.keeper). */
export function buildKeeperReport(t: KeeperTarget, p: KeeperPolicy, results: CallResult[] | null, error: string | undefined, nowSeconds: number, sentinelTier: Tier | null): KeeperReport {
  const r = evaluateKeeper(decodeKeeper(t, p, results, error, nowSeconds, sentinelTier), p);
  return { ...r, markdown: keeperMarkdown(r) };
}
