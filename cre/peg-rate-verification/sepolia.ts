/**
 * Base Sepolia vault profile: every read goes into ONE Multicall3 aggregate3 call (allowFailure),
 * so adding the strategy/backing cross-checks does not approach CRE's 15-reads-per-run limit.
 * Each sub-call decodes in isolation; a revert or empty return only fails the checks that use it.
 */
import { type Abi, type Hex, decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { SepoliaConfig } from "./config";
import { type CallResult, type Call, decimalsCall, decodeFeed, errorText, latestRoundDataCall } from "./multicall";
import type { VaultInputs } from "./vaultReport";

// Every function below exists in contracts/src/testnet (TestnetVault.sol, TestnetDirectAaveStrategy.sol)
// or the ERC20 standard (balanceOf/totalSupply).
export const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function totalAssets() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function isShutdown() view returns (bool)",
  "function strategy() view returns (address)",
  "function totalIdle() view returns (uint256)",
  "function totalDebt() view returns (uint256)",
]);
export const strategyAbi = parseAbi([
  "function totalAssets() view returns (uint256)",
  "function aToken() view returns (address)",
  "function vault() view returns (address)",
]);
export const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

/** Order matters: decodeSepolia reads results by these keys. */
export const SEPOLIA_READS = [
  "feedRound",
  "feedDecimals",
  "asset",
  "totalAssets",
  "totalSupply",
  "isShutdown",
  "strategy",
  "totalIdle",
  "totalDebt",
  "vaultCash",
  "strategyAssets",
  "strategyAToken",
  "strategyVault",
  "aTokenBalance",
] as const;
export type SepoliaRead = (typeof SEPOLIA_READS)[number];

const hex = (a: string) => a as `0x${string}`;

export function sepoliaCalls(cfg: SepoliaConfig): Call[] {
  const v = cfg.vault;
  const strategy = hex(v.strategy ?? v.vault);
  const aUsdc = hex(v.aUsdc ?? v.expectedAsset);
  const vaultCall = (fn: "asset" | "totalAssets" | "totalSupply" | "isShutdown" | "strategy" | "totalIdle" | "totalDebt"): Call => ({
    target: hex(v.vault),
    callData: encodeFunctionData({ abi: vaultAbi, functionName: fn }),
  });
  const stratCall = (fn: "totalAssets" | "aToken" | "vault"): Call => ({
    target: strategy,
    callData: encodeFunctionData({ abi: strategyAbi, functionName: fn }),
  });
  const calls: Record<SepoliaRead, Call> = {
    feedRound: latestRoundDataCall(hex(cfg.usdcUsdFeed)),
    feedDecimals: decimalsCall(hex(cfg.usdcUsdFeed)),
    asset: vaultCall("asset"),
    totalAssets: vaultCall("totalAssets"),
    totalSupply: vaultCall("totalSupply"),
    isShutdown: vaultCall("isShutdown"),
    strategy: vaultCall("strategy"),
    totalIdle: vaultCall("totalIdle"),
    totalDebt: vaultCall("totalDebt"),
    vaultCash: { target: hex(v.expectedAsset), callData: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [hex(v.vault)] }) },
    strategyAssets: stratCall("totalAssets"),
    strategyAToken: stratCall("aToken"),
    strategyVault: stratCall("vault"),
    aTokenBalance: { target: aUsdc, callData: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [strategy] }) },
  };
  return SEPOLIA_READS.map((k) => calls[k]);
}

const ABI_FOR: Record<Exclude<SepoliaRead, "feedRound" | "feedDecimals">, { abi: Abi; fn: string }> = {
  asset: { abi: vaultAbi, fn: "asset" },
  totalAssets: { abi: vaultAbi, fn: "totalAssets" },
  totalSupply: { abi: vaultAbi, fn: "totalSupply" },
  isShutdown: { abi: vaultAbi, fn: "isShutdown" },
  strategy: { abi: vaultAbi, fn: "strategy" },
  totalIdle: { abi: vaultAbi, fn: "totalIdle" },
  totalDebt: { abi: vaultAbi, fn: "totalDebt" },
  vaultCash: { abi: erc20Abi, fn: "balanceOf" },
  strategyAssets: { abi: strategyAbi, fn: "totalAssets" },
  strategyAToken: { abi: strategyAbi, fn: "aToken" },
  strategyVault: { abi: strategyAbi, fn: "vault" },
  aTokenBalance: { abi: erc20Abi, fn: "balanceOf" },
};

export type SepoliaDecoded = {
  values: Partial<Record<SepoliaRead, unknown>>;
  errors: Partial<Record<SepoliaRead, string>>;
  feed: { answer: bigint | null; updatedAt: bigint | null; decimals: number | null; error?: string };
};

/** Decode each sub-result on its own. `results === null` means the whole multicall failed. */
export function decodeSepolia(results: CallResult[] | null, error?: string): SepoliaDecoded {
  const values: SepoliaDecoded["values"] = {};
  const errors: SepoliaDecoded["errors"] = {};
  if (!results) {
    const msg = `multicall failed: ${error ?? "unknown error"}`;
    for (const k of SEPOLIA_READS) errors[k] = msg;
    return { values, errors, feed: { answer: null, updatedAt: null, decimals: null, error: msg } };
  }
  const at = (k: SepoliaRead) => results[SEPOLIA_READS.indexOf(k)];
  const f = decodeFeed(at("feedRound"), at("feedDecimals"));
  const feed: SepoliaDecoded["feed"] = f.ok
    ? { answer: f.answer, updatedAt: f.updatedAt, decimals: f.decimals }
    : { answer: null, updatedAt: null, decimals: null, error: f.error };
  for (const [k, spec] of Object.entries(ABI_FOR) as [keyof typeof ABI_FOR, { abi: Abi; fn: string }][]) {
    const r = at(k);
    try {
      if (!r) throw new Error("missing result");
      if (!r.success) throw new Error(`${spec.fn}() reverted`);
      if (r.returnData === "0x") throw new Error(`${spec.fn}() returned no data (no contract at address?)`);
      values[k] = decodeFunctionResult({ abi: spec.abi, functionName: spec.fn, data: r.returnData as Hex } as never);
    } catch (e) {
      errors[k] = errorText(e);
    }
  }
  return { values, errors, feed };
}

export function sepoliaInputs(cfg: SepoliaConfig, d: SepoliaDecoded, nowSeconds: number): VaultInputs {
  const v = cfg.vault;
  const vaultErrs: NonNullable<VaultInputs["vault"]["errors"]> = {};
  for (const k of ["asset", "totalAssets", "totalSupply", "isShutdown"] as const) if (d.errors[k]) vaultErrs[k] = d.errors[k];
  const backingErrs: Record<string, string> = {};
  for (const k of ["strategy", "totalIdle", "totalDebt", "vaultCash", "strategyAssets", "strategyAToken", "strategyVault", "aTokenBalance", "totalAssets"] as const) {
    if (d.errors[k]) backingErrs[k] = d.errors[k]!;
  }
  const canBack = v.strategy !== undefined && v.aUsdc !== undefined;
  return {
    feed: {
      answer: d.feed.answer,
      decimals: d.feed.decimals,
      updatedAt: d.feed.updatedAt,
      maxAgeSeconds: cfg.feedHeartbeatSeconds + cfg.stalenessMarginSeconds,
      heartbeatSeconds: cfg.feedHeartbeatSeconds,
      lateGraceSeconds: cfg.feedLateGraceSeconds ?? 300,
      criticalHeadroomSeconds: cfg.feedCriticalHeadroomSeconds ?? 900,
      error: d.feed.error,
    },
    nowSeconds,
    pegMin: cfg.pegMin,
    pegMax: cfg.pegMax,
    vault: {
      asset: d.values.asset ?? null,
      expectedAsset: v.expectedAsset,
      totalAssets: d.values.totalAssets ?? null,
      totalSupply: d.values.totalSupply ?? null,
      isShutdown: d.values.isShutdown ?? null,
      errors: vaultErrs,
      sharePriceMin: v.sharePriceMin,
      sharePriceMax: v.sharePriceMax,
    },
    backing: canBack
      ? {
          vault: v.vault,
          vaultStrategy: d.values.strategy ?? null,
          expectedStrategy: v.strategy!,
          strategyVault: d.values.strategyVault ?? null,
          strategyAToken: d.values.strategyAToken ?? null,
          expectedAToken: v.aUsdc!,
          totalAssets: d.values.totalAssets ?? null,
          vaultCash: d.values.vaultCash ?? null,
          strategyAssets: d.values.strategyAssets ?? null,
          aTokenBalance: d.values.aTokenBalance ?? null,
          totalDebt: d.values.totalDebt ?? null,
          shortfallToleranceBps: cfg.backing.shortfallToleranceBps,
          maxUnreportedGainBps: cfg.backing.maxUnreportedGainBps,
          errors: backingErrs,
        }
      : undefined,
  };
}
