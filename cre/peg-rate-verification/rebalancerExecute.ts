/**
 * Agent 3B: Rebalancer EXECUTE. Turns an approved Agent 3A allocation proposal into a CRE report
 * for VeriYieldCreRebalancerAdapter. Execution is gated behind executeEnabled, which is false in
 * every committed config. This module never signs, broadcasts, or calls writeReport.
 *
 * Fail-closed: a 3A hold, a stale or depegged USDC/USD feed, a flatten proposal (trading is Agent 4),
 * a missing adapter, or a guard check that would revert all produce a hold. The 3A engine already
 * mirrors AllocatorGuard; 3B re-checks the same bounds and the adapter's maxDeltaBps before encoding.
 */
import { type Hex } from "viem";
import {
  ACTION_SET_TARGET_DEBT, BASE_SEPOLIA_CHAIN_SELECTOR, CRE_REBALANCER_GAS_LIMIT, CRE_REBALANCER_REPORT_EXPIRY_SECONDS,
  encodeRebalancerPayload, encodeRebalancerReport, nextNonce, type RebalancerExecutePolicy,
} from "./creRebalancerReport";
import { type RebalancerResult, type RebalancerSnapshot, checkFeed } from "./rebalancer";

export const REBALANCER_EXECUTE_NOTICE =
  "Agent 3B encodes a CRE report for VeriYieldCreRebalancerAdapter from an approved 3A allocation proposal. " +
  "executeEnabled is false, the adapter is not deployed, sent is false, and nothing is written or broadcast.";

export type ExecuteHoldCode =
  | "EXECUTE_DISABLED" | "ADAPTER_NOT_DEPLOYED" | "NO_ALLOCATION_PROPOSAL" | "TRADING_NOT_EXECUTED"
  | "FEED_UNREADABLE" | "FEED_STALE" | "FEED_BAD_ROUND" | "FEED_DEPEG" | "GUARD_WOULD_REVERT" | "DELTA_TOO_LARGE"
  | "ADAPTER_PAUSED" | "ADAPTER_NOT_ALLOCATOR" | "READ_FAILED";

export type RebalancerExecuteResult = {
  schema: "veriyield.rebalancer-execute/v1";
  agent: "agent-3b-rebalancer";
  label: string;
  readAt: number;
  blockNumber: string | null;
  proposalCode: string | null;
  hold: { code: ExecuteHoldCode; detail: string } | null;
  report: Hex | null;
  payload: Hex | null;
  nonce: string | null;
  adapter: string | null;
  action: typeof ACTION_SET_TARGET_DEBT | null;
  gasLimit: number;
  executeEnabled: boolean;
  deployed: boolean;
  mode: "simulation";
  sent: false;
  broadcast: false;
  dryRun: true;
  notice: string;
};

export type AdapterCursor = {
  lastNonce: bigint;
  highestSeenNonce: bigint;
  paused: boolean;
  chainSelector: bigint;
  isAllocator: boolean | null;
};

const BPS = 10_000n;

export function evaluateRebalancerExecute(
  snapshot: RebalancerSnapshot,
  proposal: RebalancerResult,
  policy: RebalancerExecutePolicy,
  cursor: AdapterCursor | null,
): RebalancerExecuteResult {
  const adapter = policy.adapter;
  const base = (hold: RebalancerExecuteResult["hold"], extra: Partial<RebalancerExecuteResult> = {}): RebalancerExecuteResult => ({
    schema: "veriyield.rebalancer-execute/v1",
    agent: "agent-3b-rebalancer",
    label: proposal.label,
    readAt: proposal.readAt,
    blockNumber: proposal.blockNumber,
    proposalCode: extra.proposalCode ?? null,
    report: extra.report ?? null,
    payload: extra.payload ?? null,
    nonce: extra.nonce ?? null,
    adapter,
    action: extra.action ?? null,
    gasLimit: CRE_REBALANCER_GAS_LIMIT,
    executeEnabled: policy.executeEnabled,
    deployed: adapter != null,
    notice: REBALANCER_EXECUTE_NOTICE,
    hold,
    mode: "simulation",
    sent: false,
    broadcast: false,
    dryRun: true,
  });

  if (snapshot.readError || proposal.errors && Object.keys(proposal.errors).length && !proposal.lanes[0]) {
    return base({ code: "READ_FAILED", detail: snapshot.readError ?? "rebalancer read failed" });
  }
  const feedHold = checkFeed("USDC/USD", snapshot.usdcFeed, snapshot.readAt, BigInt(snapshot.usdcRules.maxAgeSeconds));
  if (feedHold) {
    const code = feedHold.code === "FEED_STALE" || feedHold.code === "FEED_BAD_ROUND" || feedHold.code === "FEED_UNREADABLE" ? feedHold.code : "FEED_UNREADABLE";
    return base({ code, detail: feedHold.detail });
  }
  const ans = snapshot.usdcFeed!.answer;
  if (ans < snapshot.usdcRules.pegMin || ans > snapshot.usdcRules.pegMax) {
    return base({ code: "FEED_DEPEG", detail: "USDC/USD " + ans + " is outside the peg band " + snapshot.usdcRules.pegMin + "-" + snapshot.usdcRules.pegMax });
  }

  const allocation = proposal.lanes.find((l) => l.lane === "allocation");
  const trading = proposal.lanes.find((l) => l.lane === "trading");
  if (!allocation?.proposal) {
    if (trading?.proposal) return base({ code: "TRADING_NOT_EXECUTED", detail: "3B executes allocation only; flatten stays with Agent 4 / a later approval" }, { proposalCode: trading.proposal.code });
    return base({ code: "NO_ALLOCATION_PROPOSAL", detail: allocation?.hold?.detail ?? "Agent 3A made no allocation proposal" }, { proposalCode: allocation?.hold?.code ?? null });
  }
  const p = allocation.proposal;
  if (p.action !== "setTargetDebt") return base({ code: "TRADING_NOT_EXECUTED", detail: "3B only encodes setTargetDebt" }, { proposalCode: p.code });

  const strategy = String(p.args.strategy);
  const targetDebt = BigInt(String(p.args.targetDebt));
  const maxLossBps = BigInt(Number(p.args.maxLossBps));
  const current = snapshot.strategy?.currentDebt ?? 0n;
  const assets = snapshot.vault?.totalAssets ?? 0n;
  const delta = targetDebt > current ? targetDebt - current : current - targetDebt;
  if (assets === 0n || delta > (assets * BigInt(policy.maxDeltaBps)) / BPS) {
    return base({ code: "DELTA_TOO_LARGE", detail: "delta " + delta + " exceeds maxDeltaBps " + policy.maxDeltaBps }, { proposalCode: p.code });
  }
  const guardHold = simulateGuard(snapshot, targetDebt, maxLossBps);
  if (guardHold) return base(guardHold, { proposalCode: p.code });

  const payload = encodeRebalancerPayload({ strategy, targetDebt, maxLossBps });
  if (!adapter) {
    return base({ code: "ADAPTER_NOT_DEPLOYED", detail: "VeriYieldCreRebalancerAdapter is not deployed; payload encoded, report not addressed" }, { proposalCode: p.code, payload, action: ACTION_SET_TARGET_DEBT });
  }
  if (cursor?.paused) return base({ code: "ADAPTER_PAUSED", detail: "the adapter is paused" }, { proposalCode: p.code, payload });
  if (cursor?.isAllocator === false) return base({ code: "ADAPTER_NOT_ALLOCATOR", detail: "AllocatorGuard.allocators(adapter) is false; setAllocator waits for Kevin" }, { proposalCode: p.code, payload });
  if (cursor && cursor.chainSelector !== BASE_SEPOLIA_CHAIN_SELECTOR) {
    return base({ code: "GUARD_WOULD_REVERT", detail: "adapter chain selector is not Base Sepolia" }, { proposalCode: p.code, payload });
  }
  const nonce = cursor ? nextNonce(cursor.lastNonce, cursor.highestSeenNonce) : 1n;
  const expiry = BigInt(snapshot.readAt + (policy.reportExpirySeconds ?? CRE_REBALANCER_REPORT_EXPIRY_SECONDS));
  const report = encodeRebalancerReport({
    strategy, targetDebt, maxLossBps, nonce, expiry, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, receiver: adapter,
  });
  if (!policy.executeEnabled) {
    return base(
      { code: "EXECUTE_DISABLED", detail: "executeEnabled is false; the report is encoded and not sent" },
      { proposalCode: p.code, payload, report, nonce: nonce.toString(), action: ACTION_SET_TARGET_DEBT },
    );
  }
  // Flag on still does not write: this repository never broadcasts. The hold records that a later
  // hosted CRE registration would be required before any delivery.
  return base(
    { code: "EXECUTE_DISABLED", detail: "executeEnabled is true in this run, but writeReport stays off until Kevin registers the hosted workflow" },
    { proposalCode: p.code, payload, report, nonce: nonce.toString(), action: ACTION_SET_TARGET_DEBT },
  );
}

function simulateGuard(s: RebalancerSnapshot, targetDebt: bigint, maxLossBps: bigint): { code: ExecuteHoldCode; detail: string } | null {
  const v = s.vault, st = s.strategy, g = s.guard;
  if (!v || !st || !g) return { code: "READ_FAILED", detail: "vault, strategy or guard missing" };
  if (!g.approved) return { code: "GUARD_WOULD_REVERT", detail: "strategy is not approved" };
  if (st.activation === 0n) return { code: "GUARD_WOULD_REVERT", detail: "strategy is inactive" };
  if (v.isShutdown || st.isShutdown) return { code: "GUARD_WOULD_REVERT", detail: "vault or strategy is shut down" };
  const current = st.currentDebt;
  if (targetDebt === current) return { code: "GUARD_WOULD_REVERT", detail: "NoChange" };
  if (targetDebt > g.capAbs) return { code: "GUARD_WOULD_REVERT", detail: "AboveCapAbs" };
  if (targetDebt > (v.totalAssets * g.capBps) / BPS) return { code: "GUARD_WOULD_REVERT", detail: "AboveCapBps" };
  if (targetDebt > current) {
    const increase = targetDebt - current;
    if (increase > v.totalIdle) return { code: "GUARD_WOULD_REVERT", detail: "IdleFloor" };
    if (v.totalIdle - increase < (v.totalAssets * g.minIdleBps) / BPS) return { code: "GUARD_WOULD_REVERT", detail: "IdleFloor" };
  }
  const now = BigInt(s.readAt);
  const rolled = now >= g.epochStart + 86_400n;
  const moved = rolled ? 0n : g.movedThisEpoch;
  const delta = targetDebt > current ? targetDebt - current : current - targetDebt;
  if (delta + moved > (v.totalAssets * g.epochMoveBps) / BPS) return { code: "GUARD_WOULD_REVERT", detail: "EpochMoveExceeded" };
  if (g.lastMove !== 0n && now < g.lastMove + g.cooldown) return { code: "GUARD_WOULD_REVERT", detail: "CooldownActive" };
  const lossCap = g.maxLossBps ?? 10n;
  if (maxLossBps > lossCap) return { code: "GUARD_WOULD_REVERT", detail: "LossTooHigh" };
  return null;
}

export function rebalancerExecuteMarkdown(r: RebalancerExecuteResult): string {
  const decision = r.hold ? "hold " + r.hold.code : "encoded";
  return [
    "### Agent 3B rebalancer execute (" + r.label + "): " + decision + ", sent false",
    "",
    r.hold ? r.hold.detail : "report encoded",
    "",
    "adapter: " + (r.adapter ?? "not deployed") + ", executeEnabled " + r.executeEnabled + ", mode simulation",
    "report: " + (r.report ?? "not encoded"),
    "",
    "_" + r.notice + "_",
  ].join("\n");
}
