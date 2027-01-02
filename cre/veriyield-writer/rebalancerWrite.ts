/**
 * Pure gate and encode plan for handler 1. The action-5 bytes come from
 * creRebalancerReport.ts. The 3A proposal comes from evaluateRebalancer.
 * This file does not call CRE. The on-chain gate is adapter readability plus
 * AllocatorGuard.allocators(adapter); previewSetTargetDebt is applied by the handler.
 */
import { type Hex, decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import {
  ACTION_SET_TARGET_DEBT,
  encodeRebalancerReport,
  nextNonce,
} from "../peg-rate-verification/creRebalancerReport";
import { evaluateRebalancer } from "../peg-rate-verification/rebalancer";
import {
  decodeRebalancer,
  rebalancerCallCount,
  rebalancerCalls,
  type RebalancerTarget,
} from "../peg-rate-verification/rebalancerRead";
import { tierRank, type Tier } from "../peg-rate-verification/sentinel";
import type { Call, CallResult } from "../peg-rate-verification/multicall";
import type { WriterConfig } from "./config";
import { checkedGasLimit } from "./keeperWrite";
import { sentinelExtraCalls } from "./sentinelWrite";

export const previewAbi = parseAbi([
  "function previewSetTargetDebt(address strategy, uint256 targetDebt, uint256 maxLossBps) view returns (bytes4 reason)",
]);

export const SKIP_REBALANCER_NO_CODE =
  "SKIP: VeriYieldCreRebalancerAdapter has no readable state (placeholder address or no contract). writeReport is not called.";
export const SKIP_REBALANCER_NOT_ALLOCATOR =
  "SKIP: AllocatorGuard.allocators(rebalancer adapter) is not true. The handler stays inert until the allocator grant is approved and executed.";
export const SKIP_REBALANCER_PAUSED =
  "SKIP: VeriYieldCreRebalancerAdapter.paused() is true. writeReport is not called.";
export const SKIP_REBALANCER_PREVIEW =
  "SKIP: the adapter's previewSetTargetDebt would reject this report.";
export const SKIP_REBALANCER_SENTINEL =
  "SKIP: sentinel tier is at or above proposalBlockedFromTier.";

export type RebalancerWritePlan = {
  handler: "rebalancer";
  status: "SKIP" | "HOLD" | "PREVIEW" | "WRITE";
  detail: string;
  report: Hex | null;
  strategy: string | null;
  targetDebt: string | null;
  maxLossBps: string | null;
  gasLimit: string;
  sent: false;
  broadcast: false;
};

const e8 = (x: number) => BigInt(Math.round(x * 1e8));

export function rebalancerWriteTarget(cfg: WriterConfig): RebalancerTarget {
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

export function rebalancerWriteCalls(cfg: WriterConfig): Call[] {
  return [...rebalancerCalls(rebalancerWriteTarget(cfg)), ...sentinelExtraCalls(cfg)];
}

export function decodeRebalancerWrite(
  cfg: WriterConfig,
  results: CallResult[] | null,
  error: string | undefined,
  nowSeconds: number,
  sentinelTier: Tier | null,
) {
  const target = rebalancerWriteTarget(cfg);
  const baseCount = rebalancerCallCount(target);
  const slice = results ? results.slice(0, baseCount) : null;
  return decodeRebalancer(target, slice, error, nowSeconds, sentinelTier);
}

const base = (cfg: WriterConfig, status: RebalancerWritePlan["status"], detail: string, extra: Partial<RebalancerWritePlan> = {}): RebalancerWritePlan => ({
  handler: "rebalancer",
  status,
  detail,
  report: null,
  strategy: extra.strategy ?? null,
  targetDebt: extra.targetDebt ?? null,
  maxLossBps: extra.maxLossBps ?? null,
  gasLimit: checkedGasLimit(cfg.gasLimit),
  sent: false,
  broadcast: false,
});

/** On-chain gate, then the 3A proposal. PREVIEW means the handler must call previewSetTargetDebt before encoding. */
export function planRebalancerGate(cfg: WriterConfig, snapshot: ReturnType<typeof decodeRebalancerWrite>): RebalancerWritePlan {
  if (snapshot.readError || !snapshot.receiver) {
    return base(cfg, "SKIP", SKIP_REBALANCER_NO_CODE + (snapshot.readError ? " " + snapshot.readError : ""));
  }
  if (snapshot.receiver.paused) return base(cfg, "SKIP", SKIP_REBALANCER_PAUSED);
  if (snapshot.receiver.isAllocator !== true) return base(cfg, "SKIP", SKIP_REBALANCER_NOT_ALLOCATOR);
  if (snapshot.receiver.chainSelector !== BigInt(cfg.rebalancer.chainSelector)) {
    return base(cfg, "SKIP", "SKIP: adapter CHAIN_SELECTOR does not match this chain's config.");
  }
  if (snapshot.sentinelTier == null || tierRank(snapshot.sentinelTier) >= tierRank(cfg.rebalancer.proposalBlockedFromTier)) {
    return base(cfg, "SKIP", SKIP_REBALANCER_SENTINEL + " tier " + (snapshot.sentinelTier ?? "unavailable") + ".");
  }

  const proposal = evaluateRebalancer(snapshot, cfg.rebalancer);
  const allocation = proposal.lanes.find((lane) => lane.lane === "allocation");
  if (!allocation?.proposal || allocation.proposal.action !== "setTargetDebt") {
    return base(cfg, "HOLD", allocation?.hold?.detail ?? "Agent 3A made no allocation proposal");
  }
  const strategy = String(allocation.proposal.args.strategy);
  const targetDebt = String(allocation.proposal.args.targetDebt);
  const maxLossBps = String(allocation.proposal.args.maxLossBps);
  return base(cfg, "PREVIEW", "allocation proposal ready for adapter preview", { strategy, targetDebt, maxLossBps });
}

export function encodePreviewCall(strategy: string, targetDebt: string, maxLossBps: string): Hex {
  return encodeFunctionData({
    abi: previewAbi,
    functionName: "previewSetTargetDebt",
    args: [strategy as Hex, BigInt(targetDebt), BigInt(maxLossBps)],
  });
}

export function decodePreviewReason(data: Hex): Hex {
  return decodeFunctionResult({ abi: previewAbi, functionName: "previewSetTargetDebt", data }) as Hex;
}

/** After a successful preview (reason 0x00000000), encode the action-5 report with DON time. */
export function planRebalancerWrite(
  cfg: WriterConfig,
  snapshot: ReturnType<typeof decodeRebalancerWrite>,
  gated: RebalancerWritePlan,
  preview: { ok: true; reason: string } | { ok: false; error: string },
  nowSeconds: number,
): RebalancerWritePlan {
  if (gated.status !== "PREVIEW" || !gated.strategy || !gated.targetDebt || !gated.maxLossBps || !snapshot.receiver) {
    return gated;
  }
  if (!preview.ok) {
    return base(cfg, "SKIP", SKIP_REBALANCER_PREVIEW + " " + preview.error, gated);
  }
  if (preview.reason.toLowerCase() !== "0x00000000") {
    return base(cfg, "SKIP", SKIP_REBALANCER_PREVIEW + " reason " + preview.reason, gated);
  }
  const nonce = nextNonce(snapshot.receiver.lastNonce, snapshot.receiver.highestSeenNonce);
  const expiry = BigInt(nowSeconds + cfg.reportExpirySeconds);
  const report = encodeRebalancerReport({
    strategy: gated.strategy,
    targetDebt: BigInt(gated.targetDebt),
    maxLossBps: BigInt(gated.maxLossBps),
    nonce,
    expiry,
    chainSelector: BigInt(cfg.rebalancer.chainSelector),
    receiver: cfg.rebalancerAdapter,
  });
  return {
    ...base(cfg, "WRITE", "action-5 report encoded for VeriYieldCreRebalancerAdapter", gated),
    report,
  };
}

export { ACTION_SET_TARGET_DEBT };
