import { encodeFunctionResult } from "viem";
import { describe, expect, it } from "vitest";
import { creKeeperReadAbi } from "../peg-rate-verification/creKeeperRead";
import { ACTION_POKE, decodeKeeperPokeReport } from "../peg-rate-verification/creKeeperReport";
import { ACTION_SET_TARGET_DEBT, decodeRebalancerReport } from "../peg-rate-verification/creRebalancerReport";
import { evaluateRebalancer, type RebalancerSnapshot } from "../peg-rate-verification/rebalancer";
import configJson from "./config.sepolia.json";
import { PLACEHOLDER_KEEPER_ADAPTER, PLACEHOLDER_REBALANCER_ADAPTER, writerConfigSchema } from "./config";
import { SKIP_KEEPER_ADAPTER, decodeKeeperWriteRead, keeperWriteCalls, planKeeperWrite } from "./keeperWrite";
import {
  SKIP_REBALANCER_NOT_ALLOCATOR,
  SKIP_REBALANCER_NO_CODE,
  SKIP_REBALANCER_PREVIEW,
  planRebalancerGate,
  planRebalancerWrite,
  rebalancerWriteCalls,
} from "./rebalancerWrite";
import { RECEIVER_EXECUTION_REVERTED, RECEIVER_EXECUTION_SUCCESS, TX_STATUS_SUCCESS, assertNonceAdvanced, assertWriteReportOk } from "./writeReportCheck";
import { sentinelExtraCalls, sentinelTierFromWrite } from "./sentinelWrite";
import { evaluateSentinel } from "../peg-rate-verification/sentinel";

const cfg = writerConfigSchema.parse(configJson);
const NOW = 1_800_000_000;
const U = 1_000_000n;
const ok = (returnData: string) => ({ success: true as const, returnData: returnData as `0x${string}` });

function previewResult(canReport: boolean) {
  return ok(
    encodeFunctionResult({
      abi: creKeeperReadAbi.keeper,
      functionName: "preview",
      result: [canReport, false, 0n, 0n, ("0x" + "00".repeat(32)) as `0x${string}`, ("0x" + "00".repeat(32)) as `0x${string}`],
    }),
  );
}

function keeperResults(canReport: boolean) {
  return [
    ok(encodeFunctionResult({ abi: creKeeperReadAbi.multicall, functionName: "getCurrentBlockTimestamp", result: BigInt(NOW) })),
    ok(encodeFunctionResult({ abi: creKeeperReadAbi.multicall, functionName: "getBlockNumber", result: 1n })),
    previewResult(canReport),
    ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "lastNonce", result: 0n })),
    ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "highestSeenNonce", result: 0n })),
    ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "maxNonceGap", result: 1000n })),
    ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "paused", result: false })),
    ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "CHAIN_SELECTOR", result: 10_344_971_235_874_465_080n })),
    ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "KEEPER", result: cfg.keeper as `0x${string}` })),
  ];
}

function snap(over: Partial<RebalancerSnapshot> = {}): RebalancerSnapshot {
  return {
    label: "v2",
    readAt: NOW,
    readAtSource: "block",
    blockNumber: "1",
    sentinelTier: "NORMAL",
    addresses: {
      vault: cfg.vault,
      strategy: cfg.strategy,
      guard: cfg.guard,
      asset: cfg.asset,
      receiver: cfg.rebalancerAdapter,
      tradingStrategy: null,
      usdcUsdFeed: cfg.usdcUsdFeed,
      ethUsdFeed: cfg.rebalancer.ethUsdFeed,
    },
    vault: { totalAssets: 50_000n * U, totalIdle: 50_000n * U, isShutdown: false },
    strategy: { activation: 1n, currentDebt: 0n, estimatedAssets: 0n, isShutdown: false },
    guard: {
      approved: true,
      capAbs: 40_000n * U,
      capBps: 8_000n,
      maxLossBps: 10n,
      epochMoveBps: 2_500n,
      cooldown: 3_600n,
      minIdleBps: 2_000n,
      movedThisEpoch: 0n,
      epochStart: BigInt(NOW - 3_600),
      lastMove: 0n,
    },
    usdcFeed: { roundId: 5n, answer: 100_000_000n, updatedAt: BigInt(NOW - 600), answeredInRound: 5n, decimals: 8 },
    usdcRules: { maxAgeSeconds: 90_000, pegMin: 98_000_000n, pegMax: 102_000_000n },
    receiver: {
      lastNonce: 0n,
      highestSeenNonce: 0n,
      maxNonceGap: 1000n,
      paused: false,
      chainSelector: 10_344_971_235_874_465_080n,
      strategy: cfg.strategy,
      guard: cfg.guard,
      isAllocator: true,
      isTrader: null,
    },
    trading: null,
    errors: {},
    ...over,
  };
}

describe("writer config", () => {
  it("is Base Sepolia, two offset six-field crons, and placeholder adapters", () => {
    expect(cfg.chainSelectorName).toBe("ethereum-testnet-sepolia-base-1");
    expect(cfg.keeperSchedule).toBe("0 0 */12 * * *");
    expect(cfg.rebalancerSchedule).toBe("0 0 6,18 * * *");
    expect(cfg.keeperSchedule).not.toBe(cfg.rebalancerSchedule);
    expect(cfg.keeperAdapter.toLowerCase()).toBe(PLACEHOLDER_KEEPER_ADAPTER);
    expect(cfg.rebalancerAdapter.toLowerCase()).toBe(PLACEHOLDER_REBALANCER_ADAPTER);
    expect(cfg.readBlock).toBe("latest");
    expect(cfg.gasLimit).toBe("950000");
  });
});

describe("handler 0 keeper", () => {
  it("reads the adapter nonce cursor", () => {
    expect(keeperWriteCalls(cfg)).toHaveLength(9);
  });

  it("SKIPs when the placeholder adapter cannot be read", () => {
    const plan = planKeeperWrite(cfg, decodeKeeperWriteRead(cfg, null, "empty return data (no contract or no such function)", NOW), NOW);
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toContain(SKIP_KEEPER_ADAPTER);
    expect(plan.report).toBeNull();
    expect(plan.broadcast).toBe(false);
  });

  it("encodes an action-4 poke when the adapter is readable and preview is due", () => {
    const plan = planKeeperWrite(cfg, decodeKeeperWriteRead(cfg, keeperResults(true), undefined, NOW), NOW + 40);
    expect(plan.status).toBe("WRITE");
    const decoded = decodeKeeperPokeReport(plan.report!);
    expect(decoded.action).toBe(ACTION_POKE);
    expect(decoded.nonce).toBe(1n);
    expect(decoded.expiry).toBe(BigInt(NOW + 40 + cfg.reportExpirySeconds));
    expect(decoded.receiver.toLowerCase()).toBe(cfg.keeperAdapter.toLowerCase());
  });

  it("HOLDs when preview says the poke is not due", () => {
    const plan = planKeeperWrite(cfg, decodeKeeperWriteRead(cfg, keeperResults(false), undefined, NOW), NOW);
    expect(plan.status).toBe("HOLD");
  });
});

describe("handler 1 rebalancer", () => {
  it("batches vault, guard, feed and adapter reads into one multicall", () => {
    expect(rebalancerWriteCalls(cfg).length).toBeGreaterThan(17);
  });

  it("SKIPs when the adapter has no readable state", () => {
    const plan = planRebalancerGate(cfg, snap({ receiver: null, readError: "multicall failed" }));
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toContain(SKIP_REBALANCER_NO_CODE);
    expect(plan.report).toBeNull();
  });

  it("SKIPs when AllocatorGuard.allocators(adapter) is false", () => {
    const plan = planRebalancerGate(cfg, snap({ receiver: { ...snap().receiver!, isAllocator: false } }));
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toBe(SKIP_REBALANCER_NOT_ALLOCATOR);
  });

  it("SKIPs at sentinel WARNING", () => {
    const plan = planRebalancerGate(cfg, snap({ sentinelTier: "WARNING" }));
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toContain("WARNING");
  });

  it("SKIPs at sentinel CRITICAL", () => {
    const plan = planRebalancerGate(cfg, snap({ sentinelTier: "CRITICAL" }));
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toContain("CRITICAL");
  });

  it("targets the on-chain cap when capBps is 10000, minIdleBps is 0 and idleBufferBps is 0", () => {
    const open = {
      ...cfg,
      rebalancer: { ...cfg.rebalancer, targetDebtBps: 10_000, idleBufferBps: 0 },
    };
    const snapshot = snap({
      guard: {
        ...snap().guard!,
        capAbs: 50_000n * U,
        capBps: 10_000n,
        minIdleBps: 0n,
        epochMoveBps: 10_000n,
      },
    });
    const proposal = evaluateRebalancer(snapshot, open.rebalancer);
    const allocation = proposal.lanes.find((lane) => lane.lane === "allocation");
    expect(allocation?.proposal?.args.targetDebt).toBe(String(50_000n * U));
    expect(planRebalancerGate(open, snapshot).status).toBe("PREVIEW");
  });

  it("asks for preview when the adapter is live and authorized", () => {
    const plan = planRebalancerGate(cfg, snap());
    expect(plan.status).toBe("PREVIEW");
    expect(plan.strategy?.toLowerCase()).toBe(cfg.strategy.toLowerCase());
    expect(plan.targetDebt).toBeTruthy();
  });

  it("SKIPs when previewSetTargetDebt rejects the report", () => {
    const gated = planRebalancerGate(cfg, snap());
    const plan = planRebalancerWrite(cfg, snap(), gated, { ok: true, reason: "0x1e4f7d8a" }, NOW);
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toContain(SKIP_REBALANCER_PREVIEW);
    expect(plan.report).toBeNull();
  });

  it("SKIPs when previewSetTargetDebt reverts", () => {
    const gated = planRebalancerGate(cfg, snap());
    const plan = planRebalancerWrite(cfg, snap(), gated, { ok: false, error: "SequencerDown" }, NOW);
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toContain("SequencerDown");
  });

  it("encodes an action-5 report after a zero preview reason", () => {
    const snapshot = snap();
    const gated = planRebalancerGate(cfg, snapshot);
    const plan = planRebalancerWrite(cfg, snapshot, gated, { ok: true, reason: "0x00000000" }, NOW);
    expect(plan.status).toBe("WRITE");
    const decoded = decodeRebalancerReport(plan.report!);
    expect(decoded.action).toBe(ACTION_SET_TARGET_DEBT);
    expect(decoded.nonce).toBe(1n);
    expect(decoded.expiry).toBe(BigInt(NOW + cfg.reportExpirySeconds));
    expect(decoded.receiver.toLowerCase()).toBe(cfg.rebalancerAdapter.toLowerCase());
    expect(plan.broadcast).toBe(false);
  });
});

describe("writeReport reply checks", () => {
  const hash = new Uint8Array(32).fill(7);
  it("accepts SUCCESS with a txHash and a successful receiver execution", () => {
    expect(assertWriteReportOk({ txStatus: TX_STATUS_SUCCESS, txHash: hash, receiverContractExecutionStatus: RECEIVER_EXECUTION_SUCCESS }).length).toBe(32);
  });
  it("throws when SUCCESS has no txHash", () => {
    expect(() => assertWriteReportOk({ txStatus: TX_STATUS_SUCCESS, receiverContractExecutionStatus: RECEIVER_EXECUTION_SUCCESS })).toThrow(/txHash/);
  });
  it("throws when the receiver execution reverted or is missing", () => {
    expect(() => assertWriteReportOk({ txStatus: TX_STATUS_SUCCESS, txHash: hash, receiverContractExecutionStatus: RECEIVER_EXECUTION_REVERTED })).toThrow(/receiver contract execution/);
    expect(() => assertWriteReportOk({ txStatus: TX_STATUS_SUCCESS, txHash: hash })).toThrow(/missing/);
  });
  it("fails when a successful write did not advance lastNonce", () => {
    expect(() => assertNonceAdvanced(0n, 1n)).toThrow(/did not advance/);
    expect(() => assertNonceAdvanced(1n, 1n)).not.toThrow();
  });
});

describe("sentinel reuse", () => {
  it("uses the monitor evaluateSentinel export", () => {
    expect(typeof evaluateSentinel).toBe("function");
    expect(sentinelExtraCalls(cfg).length).toBe(11);
    expect(rebalancerWriteCalls(cfg).length).toBeGreaterThan(17 + 11 - 1);
  });

  it("treats a failed read as a blocking sentinel tier", () => {
    const tier = sentinelTierFromWrite(cfg, null, "rpc down", NOW);
    expect(["WARNING", "CRITICAL"]).toContain(tier);
  });
});
