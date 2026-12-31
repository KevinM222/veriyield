/**
 * Agent 1: Risk & Depeg Sentinel (read-only; it signs and sends NOTHING).
 *
 * A pure, deterministic risk engine over one snapshot of Chainlink Data Feeds and the v2 vault's on-chain state:
 *   - USDC/USD depeg against watch / warning / critical bands (bps from $1),
 *   - feed staleness against the heartbeat and the deposit hook's cutoff (BaseConstants.STALENESS),
 *   - the L2 sequencer uptime feed exactly as OracleDepositHook._sequencerOk reads it,
 *   - vault and strategy health: shutdown / paused state, deposit-cap utilization, idle floor headroom
 *     (AllocatorGuard.minIdleBps), strategy debt vs the allocator cap and max_debt, unrealised strategy loss,
 *     reporter freshness.
 *
 * Output: a risk tier (NORMAL < WATCH < WARNING < CRITICAL), structured alerts, and UNSIGNED GuardianModule
 * de-risk proposals (pauseDeposits, lowerCap, lowerMaxDebt, deallocate, shutdownStrategy) whose calldata is
 * ABI-encoded against the signatures in contracts/src/GuardianModule.sol. Every proposal carries
 * requiresHumanSignature: true and broadcast: false: a person holding GuardianModule.guardian() must review and
 * sign it. Nothing here holds a key or opens a network connection; the CRE workflow (v2.ts / main.ts) and the
 * off-chain runner (sentinelCli.ts) feed it a snapshot.
 *
 * Determinism: evaluateSentinel(snapshot, policy) depends only on its inputs (no clock, no randomness), so the
 * same snapshot always yields the same tier, alerts and calldata on every CRE node and in every test.
 */
import { type Hex, encodeFunctionData, parseAbi, toFunctionSelector } from "viem";
import { z } from "zod";

// ---------------------------------------------------------------- tiers

export const TIERS = ["NORMAL", "WATCH", "WARNING", "CRITICAL"] as const;
export type Tier = (typeof TIERS)[number];
const RANK: Record<Tier, number> = { NORMAL: 0, WATCH: 1, WARNING: 2, CRITICAL: 3 };
export const tierRank = (t: Tier) => RANK[t];
export const maxTier = (ts: Tier[]): Tier => ts.reduce<Tier>((w, t) => (RANK[t] > RANK[w] ? t : w), "NORMAL");

// ---------------------------------------------------------------- GuardianModule ABI (contracts/src/GuardianModule.sol)

/** The de-risk functions the sentinel may propose. Signatures are copied from GuardianModule.sol (drift-tested). */
export const GUARDIAN_SIGNATURES = {
  pauseDeposits: "function pauseDeposits()",
  lowerCap: "function lowerCap(uint256 newCap)",
  lowerMaxDebt: "function lowerMaxDebt(address strategy, uint256 newMax)",
  deallocate: "function deallocate(address strategy, uint256 targetDebt, uint256 maxLossBps)",
  shutdownStrategy: "function shutdownStrategy(address strategy)",
} as const;
export type GuardianAction = keyof typeof GUARDIAN_SIGNATURES;
export const GUARDIAN_ACTIONS = Object.keys(GUARDIAN_SIGNATURES) as GuardianAction[];
export const guardianModuleAbi = parseAbi(Object.values(GUARDIAN_SIGNATURES));
/** Execution order when several actions are proposed: stop inflow, freeze allocation, unwind, then shut down. */
const ACTION_ORDER: Record<GuardianAction, number> = { pauseDeposits: 0, lowerCap: 1, lowerMaxDebt: 2, deallocate: 3, shutdownStrategy: 4 };

// ---------------------------------------------------------------- policy

const bps = z.number().int().min(0).max(10_000);

/** Sentinel thresholds (the "sentinel" block of config.sepolia-v2.json). Feed timing comes from the profile itself. */
export const sentinelConfigSchema = z
  .object({
    /** Chain id the proposals are for (Base Sepolia 84532); drift-tested against the deployments manifest. */
    chainId: z.number().int().positive(),
    /** USDC/USD distance from $1.00, in bps, at which each tier starts (inclusive). */
    depeg: z.object({ watchBps: bps, warningBps: bps, criticalBps: bps }),
    /**
     * Strategy debt as bps of the on-chain allocator cap (min of capAbs and capBps of assets).
     * WARNING only when utilization is strictly above warningBps. Default 10000 means
     * 100% of the cap stays NORMAL and only an over-cap position warns.
     */
    capUtilization: z.object({ warningBps: z.number().int().min(1).max(20_000) }),
    /** Idle below this fraction of the AllocatorGuard idle floor is CRITICAL (below the floor itself is WARNING). */
    idleCriticalFractionBps: bps,
    /** Strategy debt (with assets) older than these since its last report: WATCH / WARNING. */
    reporter: z.object({ watchAgeSeconds: z.number().int().positive(), warningAgeSeconds: z.number().int().positive() }),
    /** Unrealised strategy loss ((debt - strategy assets) / debt) at which WARNING / CRITICAL start. */
    strategyLoss: z.object({ warningBps: bps, criticalBps: bps }),
    /** maxLossBps for proposed deallocate(): BaseConstants.MAX_LOSS_BPS (the module reverts above it). */
    deallocateMaxLossBps: bps,
    /** BaseConstants.PAUSE_MAX: GuardianModule.pauseDeposits() pauses for this long, from the hook's 14-day budget. */
    pauseMaxSeconds: z.number().int().positive(),
  })
  .refine((s) => s.depeg.watchBps < s.depeg.warningBps && s.depeg.warningBps < s.depeg.criticalBps, { message: "depeg bands must be watch < warning < critical" })
  .refine((s) => s.capUtilization.warningBps >= 10_000, { message: "capUtilization.warningBps must be at least 10000 so a full on-chain cap stays NORMAL" })
  .refine((s) => s.reporter.watchAgeSeconds < s.reporter.warningAgeSeconds, { message: "reporter.watchAgeSeconds must be below warningAgeSeconds" })
  .refine((s) => s.strategyLoss.warningBps < s.strategyLoss.criticalBps, { message: "strategyLoss.warningBps must be below criticalBps" });
export type SentinelConfig = z.infer<typeof sentinelConfigSchema>;

/** Everything evaluateSentinel needs besides the snapshot. */
export type SentinelPolicy = SentinelConfig & {
  feed: {
    heartbeatSeconds: number;
    /** The hook rejects a round older than heartbeat + this (BaseConstants.STALENESS_MARGIN). */
    stalenessMarginSeconds: number;
    /** WARNING once the round is this far past its heartbeat. */
    lateGraceSeconds: number;
    /** CRITICAL once the round is within this many seconds of the hook's cutoff. */
    criticalHeadroomSeconds: number;
    /** The hook's band (8 decimals): outside it the hook already returns a zero deposit limit. */
    hookDepegMin: bigint;
    hookDepegMax: bigint;
  };
  /** BaseConstants.SEQUENCER_GRACE. */
  sequencerGraceSeconds: number;
  /**
   * true: vault shutdown is the expected state of the watched deployment
   * (current v2 vault, shut 16 Dec 2026). The sentinel then records that
   * state without raising CRITICAL.
   */
  expectShutdown?: boolean;
};

// ---------------------------------------------------------------- snapshot

export type Round = { roundId: bigint; answer: bigint; startedAt: bigint; updatedAt: bigint; answeredInRound: bigint };

/** One consistent read of everything the sentinel looks at. null = unreadable (the reason is in errors). */
export type SentinelSnapshot = {
  /** Block timestamp of the read (seconds), or the wall clock when the block time was unreadable. */
  readAt: number;
  readAtSource: "block" | "clock";
  blockNumber: string | null;
  /** Set when the whole read failed: the sentinel then alerts and proposes nothing. */
  readError?: string;
  addresses: { guardianModule: string; vault: string; strategy: string; hook: string; feed: string; sequencerFeed: string };
  /** GuardianModule.guardian(): who would have to sign a proposal. */
  guardian: string | null;
  feed: { round: Round | null; decimals: number | null };
  sequencer: { round: Round | null; testnetBypass: boolean | null };
  vault: { totalAssets: bigint | null; totalIdle: bigint | null; isShutdown: boolean | null };
  strategy: {
    currentDebt: bigint | null;
    maxDebt: bigint | null;
    lastReport: bigint | null;
    /** strategy.totalAssets(): what the strategy says its debt is worth. */
    totalAssets: bigint | null;
    isShutdown: boolean | null;
    emergencyAdmin: string | null;
  };
  hook: { cap: bigint | null; launchUnpaused: boolean | null; pausedUntil: bigint | null; pauseUsed: bigint | null };
  allocator: { minIdleBps: bigint | null; capAbs: bigint | null; capBps: bigint | null };
  /** Per-field read errors, keyed by snapshot path (e.g. "feed.round"). */
  errors: Record<string, string>;
};

// ---------------------------------------------------------------- output

export type AlertCode =
  | "READ_FAILED"
  | "DATA_UNAVAILABLE"
  | "FEED_UNREADABLE"
  | "FEED_INVALID"
  | "FEED_STALE"
  | "FEED_NEAR_CUTOFF"
  | "FEED_LATE"
  | "FEED_PAST_HEARTBEAT"
  | "DEPEG"
  | "SEQUENCER_DOWN"
  | "SEQUENCER_INVALID"
  | "SEQUENCER_GRACE"
  | "VAULT_SHUTDOWN"
  | "STRATEGY_SHUTDOWN_WITH_DEBT"
  | "DEPOSITS_PAUSED"
  | "CAP_UTILIZATION"
  | "IDLE_BELOW_FLOOR"
  | "IDLE_CRITICAL"
  | "DEBT_OVER_ALLOCATOR_CAP"
  | "DEBT_OVER_MAX_DEBT"
  | "STRATEGY_LOSS"
  | "REPORT_STALE";

export type SentinelAlert = {
  code: AlertCode;
  tier: Exclude<Tier, "NORMAL">;
  message: string;
  /** The measured value and the threshold it crossed (strings so bigints survive JSON). */
  value?: string;
  threshold?: string;
};

export type GuardianProposal = {
  id: string;
  action: GuardianAction;
  /** Solidity signature and 4-byte selector. */
  signature: string;
  selector: Hex;
  chainId: number;
  /** GuardianModule: the transaction's \`to\`. */
  target: string;
  value: "0";
  args: Record<string, string>;
  calldata: Hex;
  /** GuardianModule.guardian() at read time; the only account the module accepts. */
  signer: string | null;
  tier: Exclude<Tier, "NORMAL">;
  summary: string;
  /** Alert codes that led to this proposal. */
  triggers: AlertCode[];
  /** Known reason the call would revert if sent now (null when none is known). */
  expectedRevert: string | null;
  requiresHumanSignature: true;
  broadcast: false;
};

export type SentinelResult = {
  schema: "veriyield.sentinel/v1";
  agent: "risk-depeg-sentinel";
  tier: Tier;
  summary: string;
  readAt: number;
  readAtSource: "block" | "clock";
  blockNumber: string | null;
  chainId: number;
  alerts: SentinelAlert[];
  proposals: GuardianProposal[];
  /** Proposals considered and dropped, with the reason (e.g. already paused, nothing to lower). */
  skipped: { action: GuardianAction; reason: string }[];
  metrics: Record<string, number | string | boolean | null>;
  requiresHumanSignature: true;
  broadcast: false;
  notice: string;
};

export const SENTINEL_NOTICE =
  "Read-only sentinel output. Proposals are UNSIGNED GuardianModule calldata for a person holding the guardian role to review and sign; nothing was signed or sent.";

// ---------------------------------------------------------------- helpers

const BPS = 10_000n;
const lc = (a: string | null | undefined) => (a ?? "").toLowerCase();
const fmt6 = (v: bigint) => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / 1_000_000n;
  const frac = (a % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (neg ? "-" : "") + whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? "." + frac : "");
};
const usdc = (v: bigint) => fmt6(v) + " USDC";
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const pctBps = (b: bigint | number) => (Number(b) / 100).toFixed(2) + "%";

/** Distance of a feed answer from 1.00, in whole bps (floored). */
export function depegBps(answer: bigint, decimals: number): bigint {
  const one = 10n ** BigInt(decimals);
  const diff = answer >= one ? answer - one : one - answer;
  return (diff * BPS) / one;
}

/** ABI-encode one guardian call. Throws on a wrong argument count or type (never silently mis-encodes). */
export function encodeGuardianCall(action: GuardianAction, args: readonly unknown[]): Hex {
  return encodeFunctionData({ abi: guardianModuleAbi, functionName: action, args } as never);
}

export const guardianSelector = (action: GuardianAction): Hex => toFunctionSelector(GUARDIAN_SIGNATURES[action]);

// ---------------------------------------------------------------- the engine

type Candidate = { action: GuardianAction; args: bigint[]; trigger: AlertCode; tier: Exclude<Tier, "NORMAL"> };

export function evaluateSentinel(s: SentinelSnapshot, p: SentinelPolicy): SentinelResult {
  const alerts: SentinelAlert[] = [];
  const cands: Candidate[] = [];
  const skipped: SentinelResult["skipped"] = [];
  const metrics: SentinelResult["metrics"] = {};
  const alert = (a: SentinelAlert) => alerts.push(a);
  const want = (action: GuardianAction, args: bigint[], trigger: AlertCode, tier: Exclude<Tier, "NORMAL">) => cands.push({ action, args, trigger, tier });
  const now = BigInt(s.readAt);

  if (s.readError) {
    alert({ code: "READ_FAILED", tier: "WARNING", message: "the on-chain read failed, so risk cannot be assessed; no action is proposed on missing data (" + s.readError + ")" });
    return finish(s, p, alerts, [], [], metrics);
  }

  const missing = Object.keys(s.errors).sort();
  if (missing.length) {
    alert({ code: "DATA_UNAVAILABLE", tier: "WATCH", message: "unreadable inputs (checks that need them are skipped): " + missing.map((k) => k + " (" + s.errors[k] + ")").join("; ") });
  }

  const debt = s.strategy.currentDebt;
  const assets = s.vault.totalAssets;
  const strategyAddr = BigInt(s.addresses.strategy);

  // 1. Chainlink USDC/USD: validity, staleness vs heartbeat and the hook cutoff, depeg bands
  const f = s.feed.round;
  if (!f || s.feed.decimals == null) {
    alert({ code: "FEED_UNREADABLE", tier: "WARNING", message: "USDC/USD feed unreadable: the peg cannot be verified (the deposit hook's try/catch already returns a zero deposit limit)" });
  } else {
    const cutoff = p.feed.heartbeatSeconds + p.feed.stalenessMarginSeconds;
    const age = now >= f.updatedAt ? Number(now - f.updatedAt) : null;
    metrics.feedAnswer = f.answer.toString();
    metrics.feedPrice = Number(f.answer) / 10 ** s.feed.decimals;
    metrics.feedAgeSeconds = age;
    metrics.feedCutoffSeconds = cutoff;
    metrics.feedSecondsToCutoff = age == null ? null : cutoff - age;
    const invalid =
      f.answer <= 0n ? "answer " + f.answer + " is not positive"
      : f.updatedAt === 0n ? "updatedAt is 0"
      : f.updatedAt > now ? "updatedAt " + f.updatedAt + " is after the read block (" + now + ")"
      : f.answeredInRound < f.roundId ? "answeredInRound " + f.answeredInRound + " is below roundId " + f.roundId
      : null;
    if (invalid) {
      alert({ code: "FEED_INVALID", tier: "CRITICAL", message: "USDC/USD round is invalid: " + invalid + "; the deposit hook rejects it" });
      want("pauseDeposits", [], "FEED_INVALID", "CRITICAL");
      if (debt != null) want("lowerMaxDebt", [strategyAddr, debt], "FEED_INVALID", "CRITICAL");
    } else if (age != null) {
      const toCutoff = cutoff - age;
      if (age > cutoff) {
        alert({ code: "FEED_STALE", tier: "CRITICAL", message: "USDC/USD round is " + age + "s old, past the hook's " + cutoff + "s cutoff: deposits are blocked by the hook and the peg is unverified", value: String(age), threshold: String(cutoff) });
      } else if (toCutoff <= p.feed.criticalHeadroomSeconds) {
        alert({ code: "FEED_NEAR_CUTOFF", tier: "CRITICAL", message: "USDC/USD round is " + age + "s old, " + toCutoff + "s before the hook's " + cutoff + "s cutoff", value: String(toCutoff), threshold: String(p.feed.criticalHeadroomSeconds) });
      } else if (age > p.feed.heartbeatSeconds + p.feed.lateGraceSeconds) {
        alert({ code: "FEED_LATE", tier: "WARNING", message: "USDC/USD round is " + (age - p.feed.heartbeatSeconds) + "s past its " + p.feed.heartbeatSeconds + "s heartbeat (" + toCutoff + "s before the hook cutoff)", value: String(age), threshold: String(p.feed.heartbeatSeconds + p.feed.lateGraceSeconds) });
      } else if (age > p.feed.heartbeatSeconds) {
        alert({ code: "FEED_PAST_HEARTBEAT", tier: "WATCH", message: "USDC/USD round is " + (age - p.feed.heartbeatSeconds) + "s past its " + p.feed.heartbeatSeconds + "s heartbeat (normal jitter is under 100s)", value: String(age), threshold: String(p.feed.heartbeatSeconds) });
      }
      if (age > cutoff || toCutoff <= p.feed.criticalHeadroomSeconds) {
        const code: AlertCode = age > cutoff ? "FEED_STALE" : "FEED_NEAR_CUTOFF";
        want("pauseDeposits", [], code, "CRITICAL");
        if (debt != null) want("lowerMaxDebt", [strategyAddr, debt], code, "CRITICAL");
      }
      // Depeg is judged on the round even when it is stale (a stale off-peg round is still a red flag).
      const dev = depegBps(f.answer, s.feed.decimals);
      metrics.depegBps = Number(dev);
      const outsideHook = s.feed.decimals === 8 && (f.answer < p.feed.hookDepegMin || f.answer > p.feed.hookDepegMax);
      const tier: Tier = outsideHook || dev >= BigInt(p.depeg.criticalBps) ? "CRITICAL" : dev >= BigInt(p.depeg.warningBps) ? "WARNING" : dev >= BigInt(p.depeg.watchBps) ? "WATCH" : "NORMAL";
      if (tier !== "NORMAL") {
        const band = tier === "CRITICAL" ? p.depeg.criticalBps : tier === "WARNING" ? p.depeg.warningBps : p.depeg.watchBps;
        alert({
          code: "DEPEG",
          tier,
          message: "USDC/USD is " + (Number(f.answer) / 10 ** s.feed.decimals).toFixed(6) + ", " + dev + " bps from $1 (" + tier + " band starts at " + band + " bps" + (outsideHook ? "; outside the hook's band, deposits are already blocked by the hook" : "") + ")",
          value: String(dev),
          threshold: String(band),
        });
        if (tier === "WARNING" || tier === "CRITICAL") want("pauseDeposits", [], "DEPEG", tier);
        if (tier === "CRITICAL" && debt != null) {
          want("lowerMaxDebt", [strategyAddr, debt], "DEPEG", "CRITICAL");
          want("deallocate", [strategyAddr, 0n, BigInt(p.deallocateMaxLossBps)], "DEPEG", "CRITICAL");
        }
      }
    }
  }

  // 2. Sequencer uptime, as OracleDepositHook._sequencerOk reads it
  const q = s.sequencer.round;
  metrics.sequencerTestnetBypass = s.sequencer.testnetBypass;
  if (q) {
    // Chainlink L2 sequencer docs: answer 0 is up, startedAt > 0, grace uses now - startedAt.
    // `now` is the pinned read-block timestamp. A startedAt up to 120s ahead of that
    // timestamp is clock skew between reads, not an invalid round.
    const skew = 120n;
    const bad =
      q.startedAt === 0n ? "startedAt is 0"
      : q.updatedAt === 0n ? "updatedAt is 0"
      : q.updatedAt > now ? "updatedAt " + q.updatedAt + " is after the read block"
      : q.startedAt > now + skew ? "startedAt is after the read block"
      : null;
    if (q.answer !== 0n) {
      alert({ code: "SEQUENCER_DOWN", tier: "CRITICAL", message: "L2 sequencer uptime feed reports DOWN (answer " + q.answer + "); the hook blocks deposits and prices may be stale" });
      want("pauseDeposits", [], "SEQUENCER_DOWN", "CRITICAL");
      if (debt != null) want("lowerMaxDebt", [strategyAddr, debt], "SEQUENCER_DOWN", "CRITICAL");
    } else if (bad) {
      alert({ code: "SEQUENCER_INVALID", tier: "CRITICAL", message: "L2 sequencer uptime round is invalid: " + bad });
      want("pauseDeposits", [], "SEQUENCER_INVALID", "CRITICAL");
      if (debt != null) want("lowerMaxDebt", [strategyAddr, debt], "SEQUENCER_INVALID", "CRITICAL");
    } else {
      const up = q.startedAt > now ? 0 : Number(now - q.startedAt);
      metrics.sequencerUpSeconds = up;
      if (up <= p.sequencerGraceSeconds) {
        alert({ code: "SEQUENCER_GRACE", tier: "WARNING", message: "L2 sequencer came back " + up + "s ago, inside the " + p.sequencerGraceSeconds + "s grace period; the hook blocks deposits until it ends", value: String(up), threshold: String(p.sequencerGraceSeconds) });
      }
    }
  } else if (!s.errors["sequencer.round"]) {
    // nothing configured to read: no sequencer check on this chain
  }

  // 3. Vault / strategy state
  if (s.vault.isShutdown === true) {
    if (p.expectShutdown) {
      alert({ code: "VAULT_SHUTDOWN", tier: "WATCH", message: "the vault is shut down, which is the expected state of this deployment until the fresh v2 cutover; deposits are closed and withdrawals stay open" });
    } else {
      alert({ code: "VAULT_SHUTDOWN", tier: "CRITICAL", message: "the vault is shut down (terminal state): deposits are closed and withdrawals stay open; no further guardian action is proposed" });
    }
  } else if (p.expectShutdown) {
    alert({ code: "VAULT_SHUTDOWN", tier: "CRITICAL", message: "shutdown is expected for this deployment, but vault isShutdown() is false" });
  }
  const pausedUntil = s.hook.pausedUntil;
  const paused = s.hook.launchUnpaused === false || (pausedUntil != null && pausedUntil !== 0n && now < pausedUntil);
  metrics.depositsPaused = s.hook.launchUnpaused == null && pausedUntil == null ? null : paused;
  if (paused) {
    alert({
      code: "DEPOSITS_PAUSED",
      tier: "WATCH",
      message: s.hook.launchUnpaused === false ? "deposits have not been opened yet (hook.launchUnpaused is false)" : "deposits are paused by the guardian until " + pausedUntil + " (" + Number(pausedUntil! - now) + "s from the read block)",
    });
  }
  if (debt != null && debt > 0n && s.strategy.isShutdown === true) {
    alert({ code: "STRATEGY_SHUTDOWN_WITH_DEBT", tier: "WARNING", message: "the strategy is shut down but still holds " + usdc(debt) + " of vault debt" });
    want("deallocate", [strategyAddr, 0n, BigInt(p.deallocateMaxLossBps)], "STRATEGY_SHUTDOWN_WITH_DEBT", "WARNING");
  }

  // 4. Strategy utilization of the on-chain allocator cap. 100% of a 100% cap is NORMAL.
  // Deposit-cap headroom stays on the monitor's deposit-capacity check.
  if (debt != null && assets != null && assets > 0n && s.allocator.capAbs != null && s.allocator.capBps != null) {
    const byBps = (assets * s.allocator.capBps) / BPS;
    const limit = s.allocator.capAbs < byBps ? s.allocator.capAbs : byBps;
    const util = limit === 0n ? (debt > 0n ? BPS * 2n : 0n) : (debt * BPS) / limit;
    metrics.capUtilizationBps = Number(util);
    if (util > BigInt(p.capUtilization.warningBps)) {
      alert({
        code: "CAP_UTILIZATION",
        tier: "WARNING",
        message: "strategy debt " + usdc(debt) + " is " + pctBps(util) + " of the on-chain allocator cap " + usdc(limit),
        value: String(util),
        threshold: String(p.capUtilization.warningBps),
      });
    }
  }

  // 5. Idle floor headroom (AllocatorGuard.minIdleBps): withdrawals are paid from idle first
  const idle = s.vault.totalIdle;
  const minIdle = s.allocator.minIdleBps;
  if (assets != null && idle != null && minIdle != null && assets > 0n) {
    const floor = ceilDiv(assets * minIdle, BPS);
    metrics.idleBps = Number((idle * BPS) / assets);
    metrics.idleFloorUnits = floor.toString();
    metrics.idleHeadroomUnits = (idle - floor).toString();
    if (idle < floor) {
      const critical = idle * BPS * BPS < assets * minIdle * BigInt(p.idleCriticalFractionBps);
      const code: AlertCode = critical ? "IDLE_CRITICAL" : "IDLE_BELOW_FLOOR";
      const tier = critical ? "CRITICAL" : "WARNING";
      alert({ code, tier, message: "idle " + usdc(idle) + " is below the " + pctBps(minIdle) + " idle floor (" + usdc(floor) + ")" + (critical ? ", under " + pctBps(p.idleCriticalFractionBps) + " of the floor" : ""), value: idle.toString(), threshold: floor.toString() });
      if (debt != null && debt > 0n) {
        const deficit = floor - idle;
        want("deallocate", [strategyAddr, debt > deficit ? debt - deficit : 0n, BigInt(p.deallocateMaxLossBps)], code, tier);
      }
    }
  }

  // 6. Strategy debt vs the allocator cap and the vault's max_debt
  if (debt != null && assets != null) {
    metrics.strategyDebtUnits = debt.toString();
    metrics.strategyDebtBps = assets > 0n ? Number((debt * BPS) / assets) : null;
    const { capAbs, capBps } = s.allocator;
    if (capAbs != null && capBps != null) {
      const byBps = (assets * capBps) / BPS;
      const limit = capAbs < byBps ? capAbs : byBps;
      metrics.allocatorDebtLimitUnits = limit.toString();
      if (debt > limit) {
        alert({ code: "DEBT_OVER_ALLOCATOR_CAP", tier: "WARNING", message: "strategy debt " + usdc(debt) + " is above the allocator cap " + usdc(limit) + " (min of " + usdc(capAbs) + " and " + pctBps(capBps) + " of assets)", value: debt.toString(), threshold: limit.toString() });
        want("deallocate", [strategyAddr, limit, BigInt(p.deallocateMaxLossBps)], "DEBT_OVER_ALLOCATOR_CAP", "WARNING");
      }
    }
    const maxDebt = s.strategy.maxDebt;
    if (maxDebt != null && debt > maxDebt) {
      alert({ code: "DEBT_OVER_MAX_DEBT", tier: "WARNING", message: "strategy debt " + usdc(debt) + " is above its max_debt " + usdc(maxDebt), value: debt.toString(), threshold: maxDebt.toString() });
      want("deallocate", [strategyAddr, maxDebt, BigInt(p.deallocateMaxLossBps)], "DEBT_OVER_MAX_DEBT", "WARNING");
    }
  }

  // 7. Unrealised strategy loss: strategy.totalAssets() below the debt the vault booked
  const sa = s.strategy.totalAssets;
  if (debt != null && debt > 0n && sa != null) {
    const loss = sa < debt ? ((debt - sa) * BPS) / debt : 0n;
    metrics.strategyLossBps = Number(loss);
    if (loss >= BigInt(p.strategyLoss.criticalBps)) {
      alert({ code: "STRATEGY_LOSS", tier: "CRITICAL", message: "strategy assets " + usdc(sa) + " are " + loss + " bps below its debt " + usdc(debt), value: String(loss), threshold: String(p.strategyLoss.criticalBps) });
      want("lowerCap", [assets ?? 0n], "STRATEGY_LOSS", "CRITICAL");
      want("lowerMaxDebt", [strategyAddr, 0n], "STRATEGY_LOSS", "CRITICAL");
      want("deallocate", [strategyAddr, 0n, BigInt(p.deallocateMaxLossBps)], "STRATEGY_LOSS", "CRITICAL");
      want("shutdownStrategy", [strategyAddr], "STRATEGY_LOSS", "CRITICAL");
    } else if (loss >= BigInt(p.strategyLoss.warningBps)) {
      alert({ code: "STRATEGY_LOSS", tier: "WARNING", message: "strategy assets " + usdc(sa) + " are " + loss + " bps below its debt " + usdc(debt), value: String(loss), threshold: String(p.strategyLoss.warningBps) });
      want("lowerMaxDebt", [strategyAddr, debt], "STRATEGY_LOSS", "WARNING");
    }
  }

  // 8. Reporter freshness: only debt earns, so only a strategy with debt has anything to report
  const last = s.strategy.lastReport;
  if (debt != null && debt > 0n && last != null) {
    const age = now >= last ? Number(now - last) : 0;
    metrics.reportAgeSeconds = age;
    const t: Tier = age > p.reporter.warningAgeSeconds ? "WARNING" : age > p.reporter.watchAgeSeconds ? "WATCH" : "NORMAL";
    if (t !== "NORMAL") {
      alert({ code: "REPORT_STALE", tier: t, message: "strategy debt " + usdc(debt) + " last reported " + age + "s ago; Reporter.reportStrategy is permissionless (keeper job, not a guardian action)", value: String(age), threshold: String(t === "WARNING" ? p.reporter.warningAgeSeconds : p.reporter.watchAgeSeconds) });
    }
  }

  // ---------------------------------------------------------------- turn candidates into proposals
  const proposals: GuardianProposal[] = [];
  if (s.vault.isShutdown === true) {
    for (const c of dedupeActions(cands)) skipped.push({ action: c, reason: "vault is shut down" });
    return finish(s, p, alerts, proposals, skipped, metrics);
  }
  const by = <A extends GuardianAction>(a: A) => cands.filter((c) => c.action === a);
  const top = (cs: Candidate[]) => maxTier(cs.map((c) => c.tier)) as Exclude<Tier, "NORMAL">;
  const trig = (cs: Candidate[]) => [...new Set(cs.map((c) => c.trigger))].sort();
  const make = (action: GuardianAction, args: bigint[], cs: Candidate[], summary: string, extra: Partial<GuardianProposal> = {}) =>
    proposal(s, p, action, args, top(cs), trig(cs), summary, extra.expectedRevert ?? null);

  // pauseDeposits: skipped while paused or never opened; falls back to lowerCap(totalAssets) if the budget is spent.
  const pause = by("pauseDeposits");
  const capWanted = [...by("lowerCap")];
  if (pause.length) {
    const pauseUsed = s.hook.pauseUsed;
    const start = pausedUntil != null && pausedUntil > now ? pausedUntil : now;
    const until = now + BigInt(p.pauseMaxSeconds);
    const extra = until > start ? until - start : 0n;
    if (s.hook.launchUnpaused === false) skipped.push({ action: "pauseDeposits", reason: "deposits were never opened (hook.launchUnpaused is false)" });
    else if (pausedUntil != null && pausedUntil >= until) skipped.push({ action: "pauseDeposits", reason: "already paused at least " + p.pauseMaxSeconds + "s ahead" });
    else if (pauseUsed != null && pauseUsed + extra > BigInt(p.pauseMaxSeconds)) {
      skipped.push({ action: "pauseDeposits", reason: "the hook's " + p.pauseMaxSeconds + "s pause budget would be exceeded (pauseUsed " + pauseUsed + "s + " + extra + "s): pauseFor reverts with PauseBudget; lowerCap(totalAssets) is proposed instead" });
      for (const c of pause) capWanted.push({ ...c, action: "lowerCap", args: [assets ?? 0n] });
    } else {
      proposals.push(make("pauseDeposits", [], pause, "Pause deposits for " + Math.round(p.pauseMaxSeconds / 86_400) + " days through the deposit hook (withdrawals stay open)." + (pauseUsed == null ? " pauseUsed was unreadable: the call reverts with PauseBudget if the 14-day budget is already spent." : "")));
    }
  }
  if (capWanted.length) {
    const cap = s.hook.cap;
    if (cap == null || assets == null) skipped.push({ action: "lowerCap", reason: "hook.cap or vault.totalAssets unreadable" });
    else if (assets >= cap) skipped.push({ action: "lowerCap", reason: "totalAssets already fills the cap: no deposit room to remove" });
    else proposals.push(make("lowerCap", [assets], capWanted, "Lower the deposit cap from " + usdc(cap) + " to current totalAssets " + usdc(assets) + " so no new deposits fit (raising it back needs TL48 and the two-key switch)."));
  }
  const lmd = by("lowerMaxDebt");
  if (lmd.length) {
    const newMax = lmd.reduce((m, c) => (c.args[1]! < m ? c.args[1]! : m), lmd[0]!.args[1]!);
    const oldMax = s.strategy.maxDebt;
    if (oldMax == null) skipped.push({ action: "lowerMaxDebt", reason: "vault.strategies(strategy).max_debt unreadable" });
    else if (newMax >= oldMax) skipped.push({ action: "lowerMaxDebt", reason: "max_debt " + usdc(oldMax) + " is already at or below " + usdc(newMax) });
    else proposals.push(make("lowerMaxDebt", [strategyAddr, newMax], lmd, "Lower the strategy's max_debt from " + usdc(oldMax) + " to " + usdc(newMax) + " so no new funds can be allocated to it."));
  }
  const dea = by("deallocate");
  if (dea.length) {
    const target = dea.reduce((m, c) => (c.args[1]! < m ? c.args[1]! : m), dea[0]!.args[1]!);
    if (debt == null) skipped.push({ action: "deallocate", reason: "strategy current_debt unreadable" });
    else if (target >= debt) skipped.push({ action: "deallocate", reason: "current debt " + usdc(debt) + " is already at or below the target " + usdc(target) });
    else
      proposals.push(
        make("deallocate", [strategyAddr, target, BigInt(p.deallocateMaxLossBps)], dea, "Move " + usdc(debt - target) + " from the strategy back to vault idle (debt " + usdc(debt) + " to " + usdc(target) + ", max loss " + p.deallocateMaxLossBps + " bps).", {
          expectedRevert: s.vault.isShutdown === false && (metrics.strategyLossBps as number | undefined) != null && (metrics.strategyLossBps as number) > p.deallocateMaxLossBps ? "the vault reverts if the realised loss exceeds maxLossBps " + p.deallocateMaxLossBps + " (unrealised loss is " + metrics.strategyLossBps + " bps)" : null,
        }),
      );
  }
  const sd = by("shutdownStrategy");
  if (sd.length) {
    if (s.strategy.isShutdown === true) skipped.push({ action: "shutdownStrategy", reason: "strategy is already shut down" });
    else if (s.strategy.emergencyAdmin == null) skipped.push({ action: "shutdownStrategy", reason: "strategy.emergencyAdmin() unreadable" });
    else if (lc(s.strategy.emergencyAdmin) !== lc(s.addresses.guardianModule)) skipped.push({ action: "shutdownStrategy", reason: "strategy.emergencyAdmin() is " + s.strategy.emergencyAdmin + ", not the guardian module: GuardianModule.shutdownStrategy reverts with BadTarget" });
    else proposals.push(make("shutdownStrategy", [strategyAddr], sd, "Shut the strategy down (no new deposits into it); withdrawals and deallocation keep working."));
  }
  proposals.sort((a, b) => ACTION_ORDER[a.action] - ACTION_ORDER[b.action]);
  return finish(s, p, alerts, proposals, skipped, metrics);
}

const dedupeActions = (cs: Candidate[]) => [...new Set(cs.map((c) => c.action))].sort((a, b) => ACTION_ORDER[a] - ACTION_ORDER[b]);

function argNames(action: GuardianAction): string[] {
  const m = /\(([^)]*)\)/.exec(GUARDIAN_SIGNATURES[action])![1]!;
  return m ? m.split(",").map((x) => x.trim().split(/\s+/)[1]!) : [];
}

function proposal(s: SentinelSnapshot, p: SentinelPolicy, action: GuardianAction, args: bigint[], tier: Exclude<Tier, "NORMAL">, triggers: AlertCode[], summary: string, expectedRevert: string | null): GuardianProposal {
  const names = argNames(action);
  const encArgs = names.map((n, i) => (n === "strategy" ? s.addresses.strategy : args[i]!));
  const shown: Record<string, string> = {};
  names.forEach((n, i) => (shown[n] = n === "strategy" ? s.addresses.strategy : args[i]!.toString()));
  const id = action + "(" + names.map((n) => shown[n]).join(",") + ")";
  return {
    id,
    action,
    signature: GUARDIAN_SIGNATURES[action].replace(/^function /, ""),
    selector: guardianSelector(action),
    chainId: p.chainId,
    target: s.addresses.guardianModule,
    value: "0",
    args: shown,
    calldata: encodeGuardianCall(action, encArgs),
    signer: s.guardian,
    tier,
    summary,
    triggers,
    expectedRevert,
    requiresHumanSignature: true,
    broadcast: false,
  };
}

function finish(s: SentinelSnapshot, p: SentinelPolicy, alerts: SentinelAlert[], proposals: GuardianProposal[], skipped: SentinelResult["skipped"], metrics: SentinelResult["metrics"]): SentinelResult {
  alerts.sort((a, b) => RANK[b.tier] - RANK[a.tier] || a.code.localeCompare(b.code) || a.message.localeCompare(b.message));
  const tier = maxTier(alerts.map((a) => a.tier));
  const counted = alerts.filter((a) => a.tier === tier).map((a) => a.code);
  const summary =
    tier === "NORMAL"
      ? "NORMAL: peg, feed freshness, sequencer, cap, idle floor, debt and reporting are all inside policy"
      : tier + ": " + [...new Set(counted)].join(", ") + (proposals.length ? "; " + proposals.length + " unsigned guardian proposal(s): " + proposals.map((x) => x.action).join(", ") : "; no guardian action proposed");
  return {
    schema: "veriyield.sentinel/v1",
    agent: "risk-depeg-sentinel",
    tier,
    summary,
    readAt: s.readAt,
    readAtSource: s.readAtSource,
    blockNumber: s.blockNumber,
    chainId: p.chainId,
    alerts,
    proposals,
    skipped,
    metrics,
    requiresHumanSignature: true,
    broadcast: false,
    notice: SENTINEL_NOTICE,
  };
}

/** Markdown for logs, issues and the runner. */
export function sentinelMarkdown(r: SentinelResult): string {
  const lines = ["### VeriYield Risk & Depeg Sentinel: " + r.tier, "", r.summary, ""];
  if (r.alerts.length) {
    lines.push("| Tier | Alert | Detail |", "| --- | --- | --- |");
    for (const a of r.alerts) lines.push("| " + a.tier + " | " + a.code + " | " + a.message.replace(/\|/g, "\\|") + " |");
    lines.push("");
  }
  if (r.proposals.length) {
    lines.push("**Unsigned guardian proposals** (to " + (r.proposals[0]!.target) + ", signer " + (r.proposals[0]!.signer ?? "unknown") + "; NOT sent):", "");
    r.proposals.forEach((x, i) => lines.push((i + 1) + ". " + x.tier + " \`" + x.id + "\`: " + x.summary + (x.expectedRevert ? " (may revert: " + x.expectedRevert + ")" : "") + "\n   calldata \`" + x.calldata + "\`"));
    lines.push("");
  }
  for (const k of r.skipped) lines.push("- skipped " + k.action + ": " + k.reason);
  lines.push("", "_" + r.notice + "_");
  return lines.join("\n");
}
