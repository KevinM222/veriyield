/**
 * Agent 3A: Rebalancer, PROPOSE-ONLY. Pure decision engine (no CRE SDK, no network, no key).
 *
 * It looks at the v2 vault's allocation to its strategy through AllocatorGuard's own rules
 * (contracts/src/AllocatorGuard.sol setTargetDebt) and, when one is configured, at the bounded trading strategy's
 * getPositionState() (contracts/src/VeriYieldBoundedTradingStrategy.sol). Prices come from Chainlink Data Feeds only
 * (USDC/USD, and ETH/USD for the trading strategy). It then PROPOSES at most one setTargetDebt and at most one
 * flattenToUSDC as CRE reports encoded for VeriYieldCreReceiver (creReport.ts). A proposal is never sent: there is no
 * writeReport, no transaction and no signer. Agent 3B (execute) is a later, separately approved step.
 *
 * Sentinel rule (Agent 1): no proposal at keeper-style tier WARNING or above (policy.proposalBlockedFromTier); the
 * decision is still reported. With no sentinel verdict at all the agent holds too (SENTINEL_UNAVAILABLE).
 * Agent 3A never originates a directional executeTrade (that is Agent 4); the encoder supports it for 3B / Agent 4.
 */
import { type Hex } from "viem";
import { z } from "zod";
import {
  BASE_SEPOLIA_CHAIN_SELECTOR, CRE_ACTIONS, CRE_REPORT_GAS_LIMIT, type CreActionId, encodeCreReport, encodeFlattenPayload,
  encodeSetTargetDebtPayload, intentId, nextNonce,
} from "./creReport";
import { TIERS, type Tier, tierRank } from "./sentinel";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const rebalancerConfigSchema = z.object({
  _note: z.string().optional(),
  chainId: z.number().int().positive(),
  /** Chainlink chain selector the receiver checks (decimal string; uint64). */
  chainSelector: z.string().regex(/^\d+$/),
  /** VeriYieldCreReceiver address, or null while none is deployed (then no full report can be encoded). */
  receiver: address.nullable(),
  /** Bounded trading strategy, or null while none is deployed for this vault. */
  tradingStrategy: address.nullable(),
  /** Chainlink ETH/USD on Base Sepolia (TestnetConstants.ETH_USD_FEED); only read for the trading strategy. */
  ethUsdFeed: address,
  /** WETH (TestnetConstants.WETH): the only tokenIn flattenToUSDC accepts. Drift-tested against the Solidity. */
  weth: address,
  /** Debt target for the vault's strategy, as bps of totalAssets (before the guard's caps and the idle floor). */
  targetDebtBps: z.number().int().min(0).max(10_000),
  /** Extra idle kept above AllocatorGuard.minIdleBps, in bps of totalAssets. */
  idleBufferBps: z.number().int().min(0).max(10_000),
  /** A move smaller than max(minMoveUnits, minMoveBps of totalAssets) is not proposed (WITHIN_BAND). */
  minMoveBps: z.number().int().min(0).max(10_000),
  minMoveUnits: z.number().int().min(0),
  /** maxLossBps passed with a debt increase / decrease (a decrease is also capped by the guard's own maxLossBps). */
  increaseMaxLossBps: z.number().int().min(0).max(10_000),
  decreaseMaxLossBps: z.number().int().min(0).max(10_000),
  /** BaseConstants.MAX_LOSS_BPS: the loss cap of a guard deployed before #133, whose configs() has no maxLossBps. */
  legacyGuardMaxLossBps: z.number().int().min(0).max(10_000),
  /** BaseConstants.EPOCH (AllocatorGuard's movement window). */
  epochSeconds: z.number().int().positive(),
  /** Reporter._impaired dust: debt more than this above estimatedAssets is an unbooked loss. */
  impairedDustUnits: z.number().int().min(0),
  proposalBlockedFromTier: z.enum(TIERS),
  /** Report expiry and trade deadline, seconds after the read. */
  reportExpirySeconds: z.number().int().positive().max(86_400),
  flatten: z.object({ slippageBps: z.number().int().min(0).max(10_000), poolFee: z.number().int().min(1).max(16_777_215) }),
});
export type RebalancerPolicy = z.infer<typeof rebalancerConfigSchema>;

const BPS = 10_000n;

export type FeedRound = { roundId: bigint; answer: bigint; updatedAt: bigint; answeredInRound: bigint; decimals: number };
export type GuardState = { approved: boolean; capAbs: bigint; capBps: bigint; maxLossBps: bigint | null; epochMoveBps: bigint; cooldown: bigint; minIdleBps: bigint; movedThisEpoch: bigint; epochStart: bigint; lastMove: bigint };
export type ReceiverState = { lastNonce: bigint; highestSeenNonce: bigint; maxNonceGap: bigint; paused: boolean; chainSelector: bigint; strategy: string; guard: string };
export type PositionState = { idleUsdc: bigint; heldWeth: bigint; oracleNav: bigint; remainingTurnover: bigint; nextTradeTime: bigint; highWaterMark: bigint; breakerTripped: boolean };
export type TradingLimits = { maxTradeAbs: bigint; turnoverAbs: bigint; maxExposureBps: bigint; cooldown: bigint; maxSlippageBps: bigint; maxDrawdownBps: bigint; ethStaleAfter: bigint; usdcStaleAfter: bigint };

export type RebalancerSnapshot = {
  label: string;
  readAt: number;
  readAtSource: "block" | "clock";
  blockNumber: string | null;
  sentinelTier: Tier | null;
  addresses: { vault: string; strategy: string; guard: string; asset: string; receiver: string | null; tradingStrategy: string | null; usdcUsdFeed: string; ethUsdFeed: string };
  vault: { totalAssets: bigint; totalIdle: bigint; isShutdown: boolean } | null;
  strategy: { activation: bigint; currentDebt: bigint; estimatedAssets: bigint | null; isShutdown: boolean | null } | null;
  guard: GuardState | null;
  usdcFeed: FeedRound | null;
  /** USDC/USD acceptance, from the profile config: max age = feedHeartbeatSeconds + stalenessMarginSeconds, peg band. */
  usdcRules: { maxAgeSeconds: number; pegMin: bigint; pegMax: bigint };
  receiver: (ReceiverState & { isAllocator: boolean | null; isTrader: boolean | null }) | null;
  trading: { position: PositionState; limits: TradingLimits; isShutdown: boolean; ethFeed: FeedRound | null } | null;
  errors: Record<string, string>;
  readError?: string;
};

export type HoldCode =
  | "READ_FAILED" | "SENTINEL_HOLD" | "SENTINEL_UNAVAILABLE" | "VAULT_SHUTDOWN" | "STRATEGY_SHUTDOWN" | "STRATEGY_INACTIVE"
  | "STRATEGY_NOT_APPROVED" | "STRATEGY_IMPAIRED" | "FEED_UNREADABLE" | "FEED_STALE" | "FEED_BAD_ROUND" | "FEED_DEPEG" | "COOLDOWN"
  | "EPOCH_BUDGET_EXHAUSTED" | "NO_ROOM" | "WITHIN_BAND" | "TRADING_NOT_CONFIGURED" | "NOTHING_TO_FLATTEN" | "WITHIN_LIMITS";
export type ProposeCode = "INCREASE_TO_TARGET" | "DECREASE_TO_TARGET" | "OVER_CAP" | "BREAKER_FLATTEN" | "EXPOSURE_OVER_CAP";
export type ClampCode = "TARGET_POLICY" | "CAP_ABS" | "CAP_BPS" | "IDLE_FLOOR" | "EPOCH_BUDGET";
export type UndeliverableCode = "RECEIVER_NOT_CONFIGURED" | "RECEIVER_UNREADABLE" | "RECEIVER_PAUSED" | "RECEIVER_WRONG_CHAIN" | "RECEIVER_NOT_ALLOCATOR" | "RECEIVER_NOT_TRADER" | "RECEIVER_TARGET_MISMATCH";

export type Proposal = {
  action: "setTargetDebt" | "flattenToUSDC";
  actionId: CreActionId;
  code: ProposeCode;
  detail: string;
  clampedBy: ClampCode[];
  args: Record<string, string | number>;
  payload: Hex;
  payloadBytes: number;
  /** Full report for onReport, or null when no receiver could be read (then nonceSource is "preview"). */
  report: Hex | null;
  nonce: string;
  nonceSource: "receiver" | "preview";
  expiry: string;
  chainSelector: string;
  receiver: string | null;
  gasLimit: number;
  deliverable: boolean;
  undeliverable: { code: UndeliverableCode; detail: string }[];
  sent: false;
};
export type Hold = { code: HoldCode; detail: string; nextAt?: number };
export type Lane = { lane: "allocation" | "trading"; proposal: Proposal | null; hold: Hold | null };

export type RebalancerResult = {
  schema: "veriyield.rebalancer/v1";
  agent: "agent-3a-rebalancer";
  label: string;
  readAt: number;
  readAtSource: "block" | "clock";
  blockNumber: string | null;
  sentinelTier: Tier | null;
  lanes: Lane[];
  proposals: Proposal[];
  facts: Record<string, string | number | boolean | null>;
  errors: Record<string, string>;
  dryRun: true;
  broadcast: false;
  notice: string;
};

export const REBALANCER_NOTICE =
  "Agent 3A is propose-only. Each proposal is a CRE report ENCODED for VeriYieldCreReceiver and logged; nothing is written, signed or sent, " +
  "and no workflow delivers it. Executing a proposal is Agent 3B, which needs Kevin's approval, a deployed receiver and a CRE deploy.";

const usdc = (v: bigint) => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return (neg ? "-" : "") + (a / 1_000_000n).toString() + "." + (a % 1_000_000n).toString().padStart(6, "0");
};
export const usdcText = usdc;
const minB = (...xs: bigint[]) => xs.reduce((m, x) => (x < m ? x : m));
const maxB = (...xs: bigint[]) => xs.reduce((m, x) => (x > m ? x : m));
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** Chainlink round acceptance the same way the strategy's _price does (and the hook's cutoff for USDC). */
export function checkFeed(name: string, f: FeedRound | null, now: number, maxAge: bigint): Hold | null {
  if (!f) return { code: "FEED_UNREADABLE", detail: name + " latestRoundData could not be read" };
  if (f.answer <= 0n || f.updatedAt === 0n || f.updatedAt > BigInt(now) || f.answeredInRound < f.roundId) return { code: "FEED_BAD_ROUND", detail: name + " round is invalid (answer " + f.answer + ", updatedAt " + f.updatedAt + ", answeredInRound < roundId: " + (f.answeredInRound < f.roundId) + ")" };
  const age = BigInt(now) - f.updatedAt;
  if (age > maxAge) return { code: "FEED_STALE", detail: name + " updated " + age + "s ago (max " + maxAge + "s)" };
  return null;
}

type NonceAlloc = { next: () => { nonce: bigint; source: "receiver" | "preview" } };

function nonceAllocator(s: RebalancerSnapshot): NonceAlloc {
  let n: bigint | null = s.receiver ? nextNonce(s.receiver.lastNonce, s.receiver.highestSeenNonce) : null;
  let preview = 1n;
  return {
    next: () => {
      if (n != null) {
        const v = n;
        n += 1n;
        return { nonce: v, source: "receiver" };
      }
      const v = preview;
      preview += 1n;
      return { nonce: v, source: "preview" };
    },
  };
}

function buildProposal(s: RebalancerSnapshot, p: RebalancerPolicy, alloc: NonceAlloc, action: "setTargetDebt" | "flattenToUSDC", code: ProposeCode, detail: string, clampedBy: ClampCode[], args: Record<string, string | number>, payloadFor: (nonce: bigint) => Hex): Proposal {
  const { nonce, source } = alloc.next();
  const actionId = CRE_ACTIONS[action];
  const payload = payloadFor(nonce);
  const expiry = BigInt(s.readAt + p.reportExpirySeconds);
  const selector = BigInt(p.chainSelector);
  const undeliverable: Proposal["undeliverable"] = [];
  const r = s.receiver;
  if (!s.addresses.receiver) undeliverable.push({ code: "RECEIVER_NOT_CONFIGURED", detail: "no VeriYieldCreReceiver is configured for this vault (none is deployed); only the payload is encoded" });
  else if (!r) undeliverable.push({ code: "RECEIVER_UNREADABLE", detail: "the receiver's nonce state could not be read; only the payload is encoded" });
  else {
    if (r.paused) undeliverable.push({ code: "RECEIVER_PAUSED", detail: "the receiver is paused: it would discard the report (ReportPaused)" });
    if (r.chainSelector !== selector) undeliverable.push({ code: "RECEIVER_WRONG_CHAIN", detail: "the receiver's CHAIN_SELECTOR is " + r.chainSelector + ", the policy's is " + selector });
    const target = action === "setTargetDebt" ? s.addresses.guard : s.addresses.tradingStrategy;
    const wired = action === "setTargetDebt" ? r.guard : r.strategy;
    if (target && wired.toLowerCase() !== target.toLowerCase()) undeliverable.push({ code: "RECEIVER_TARGET_MISMATCH", detail: "the receiver's " + (action === "setTargetDebt" ? "GUARD" : "STRATEGY") + " is " + wired + ", not " + target });
    if (action === "setTargetDebt" && r.isAllocator === false) undeliverable.push({ code: "RECEIVER_NOT_ALLOCATOR", detail: "AllocatorGuard.allocators(receiver) is false: the guard would revert NotAllocator and the receiver would discard (CallFailed)" });
    if (action === "flattenToUSDC" && r.isTrader === false) undeliverable.push({ code: "RECEIVER_NOT_TRADER", detail: "isTrader(receiver) is false on the trading strategy: flattenToUSDC would revert NotTrader" });
  }
  const report = s.addresses.receiver && r ? encodeCreReport({ action: actionId, nonce, expiry, chainSelector: selector, receiver: s.addresses.receiver, payload }) : null;
  return {
    action, actionId, code, detail, clampedBy, args, payload, payloadBytes: (payload.length - 2) / 2, report,
    nonce: nonce.toString(), nonceSource: source, expiry: expiry.toString(), chainSelector: selector.toString(), receiver: s.addresses.receiver,
    gasLimit: CRE_REPORT_GAS_LIMIT, deliverable: report != null && undeliverable.length === 0, undeliverable, sent: false,
  };
}

function sentinelHold(s: RebalancerSnapshot, p: RebalancerPolicy): Hold | null {
  if (s.sentinelTier == null) return { code: "SENTINEL_UNAVAILABLE", detail: "no Agent 1 sentinel verdict for this read: holding (propose only on a known tier below " + p.proposalBlockedFromTier + ")" };
  if (tierRank(s.sentinelTier) >= tierRank(p.proposalBlockedFromTier)) return { code: "SENTINEL_HOLD", detail: "sentinel tier " + s.sentinelTier + " (proposals held from " + p.proposalBlockedFromTier + " upward); still reporting" };
  return null;
}

/** The allocation lane: one setTargetDebt for the vault's strategy, inside AllocatorGuard's rules. */
function allocationLane(s: RebalancerSnapshot, p: RebalancerPolicy, alloc: NonceAlloc, facts: RebalancerResult["facts"]): Lane {
  const hold = (h: Hold): Lane => ({ lane: "allocation", proposal: null, hold: h });
  if (s.readError) return hold({ code: "READ_FAILED", detail: "read failed: " + s.readError });
  const v = s.vault, st = s.strategy, g = s.guard;
  if (!v || !st || !g) return hold({ code: "READ_FAILED", detail: "could not read " + [!v && "the vault", !st && "vault.strategies(strategy)", !g && "the allocator guard"].filter(Boolean).join(", ") });
  const now = BigInt(s.readAt);
  const assets = v.totalAssets, current = st.currentDebt, idle = v.totalIdle;
  facts.totalAssets = usdc(assets);
  facts.totalIdle = usdc(idle);
  facts.currentDebt = usdc(current);
  facts.estimatedAssets = st.estimatedAssets == null ? null : usdc(st.estimatedAssets);
  facts.guardCapAbs = usdc(g.capAbs);
  facts.guardCapBps = Number(g.capBps);
  facts.guardMinIdleBps = Number(g.minIdleBps);
  facts.guardEpochMoveBps = Number(g.epochMoveBps);
  facts.guardMaxLossBps = g.maxLossBps == null ? null : Number(g.maxLossBps);
  const sh = sentinelHold(s, p);
  if (sh) return hold(sh);
  if (v.isShutdown) return hold({ code: "VAULT_SHUTDOWN", detail: "the vault is shut down (a debt increase reverts; the shutdown path unwinds debt): no proposal" });
  if (st.isShutdown) return hold({ code: "STRATEGY_SHUTDOWN", detail: "the strategy is shut down: no proposal (the guardian's deallocate path owns this)" });
  if (st.activation === 0n) return hold({ code: "STRATEGY_INACTIVE", detail: "vault.strategies(strategy).activation is 0" });
  if (!g.approved) return hold({ code: "STRATEGY_NOT_APPROVED", detail: "AllocatorGuard.configs(strategy).approved is false (the guard reverts NotApproved)" });
  if (st.estimatedAssets != null && current > st.estimatedAssets + BigInt(p.impairedDustUnits)) return hold({ code: "STRATEGY_IMPAIRED", detail: "booked debt " + usdc(current) + " is above the strategy's estimatedAssets " + usdc(st.estimatedAssets) + ": the loss must be reported first (Agent 2 reportStrategy), not moved" });
  const fh = checkFeed("USDC/USD", s.usdcFeed, s.readAt, BigInt(s.usdcRules.maxAgeSeconds));
  if (fh) return hold(fh);
  const ans = s.usdcFeed!.answer;
  if (ans < s.usdcRules.pegMin || ans > s.usdcRules.pegMax) return hold({ code: "FEED_DEPEG", detail: "USDC/USD " + ans + " is outside the peg band " + s.usdcRules.pegMin + "-" + s.usdcRules.pegMax });
  facts.usdcUsd = Number(ans) / 10 ** s.usdcFeed!.decimals;

  // Targets, all from the guard's own numbers.
  const capBpsLimit = (assets * g.capBps) / BPS;
  const capLimit = minB(g.capAbs, capBpsLimit);
  const clampedBy: ClampCode[] = [];
  let code: ProposeCode;
  let target: bigint;
  const floorBps = g.minIdleBps + BigInt(p.idleBufferBps);
  if (current > capLimit) {
    code = "OVER_CAP";
    target = capLimit;
    clampedBy.push(capLimit === g.capAbs ? "CAP_ABS" : "CAP_BPS");
  } else {
    const policyBps = BigInt(p.targetDebtBps);
    const roomBps = floorBps >= BPS ? 0n : BPS - floorBps;
    const targetBps = minB(policyBps, g.capBps, roomBps);
    if (targetBps < policyBps) clampedBy.push(targetBps === g.capBps ? "CAP_BPS" : "IDLE_FLOOR");
    target = (assets * targetBps) / BPS;
    if (target > g.capAbs) {
      target = g.capAbs;
      clampedBy.push("CAP_ABS");
    }
    if (target > current) {
      const floorUnits = ceilDiv(assets * floorBps, BPS);
      const room = idle > floorUnits ? idle - floorUnits : 0n;
      if (target - current > room) {
        target = current + room;
        if (!clampedBy.includes("IDLE_FLOOR")) clampedBy.push("IDLE_FLOOR");
      }
    }
    code = target >= current ? "INCREASE_TO_TARGET" : "DECREASE_TO_TARGET";
  }
  facts.targetDebtPolicyBps = p.targetDebtBps;
  facts.uncappedTarget = usdc(target);

  // Guard timing: cooldown, then the 24h movement budget.
  if (g.lastMove !== 0n && now < g.lastMove + g.cooldown) return hold({ code: "COOLDOWN", detail: "AllocatorGuard cooldown: last move at " + g.lastMove + ", next allowed at " + (g.lastMove + g.cooldown), nextAt: Number(g.lastMove + g.cooldown) });
  const epoch = BigInt(p.epochSeconds);
  const rolled = now >= g.epochStart + epoch;
  const moved = rolled ? 0n : g.movedThisEpoch;
  const budgetTotal = (assets * g.epochMoveBps) / BPS;
  const budget = budgetTotal > moved ? budgetTotal - moved : 0n;
  facts.epochBudgetLeft = usdc(budget);
  const want = target > current ? target - current : current - target;
  if (want > 0n && budget === 0n) {
    const next = rolled ? now : g.epochStart + ((now - g.epochStart) / epoch + 1n) * epoch;
    return hold({ code: "EPOCH_BUDGET_EXHAUSTED", detail: "the guard's 24h movement budget is used (" + usdc(moved) + " of " + usdc(budgetTotal) + ")", nextAt: Number(next) });
  }
  let delta = want;
  if (delta > budget) {
    delta = budget;
    clampedBy.push("EPOCH_BUDGET");
  }
  const newTarget = target >= current ? current + delta : current - delta;
  const minMove = maxB(BigInt(p.minMoveUnits), (assets * BigInt(p.minMoveBps)) / BPS);
  if (delta === 0n) {
    const policyTarget = (assets * BigInt(p.targetDebtBps)) / BPS;
    return hold(clampedBy.length && policyTarget > current
      ? { code: "NO_ROOM", detail: "the policy target is " + usdc(policyTarget) + " but the guard's limits (" + clampedBy.join(", ") + ") leave no room above the current " + usdc(current) }
      : { code: "WITHIN_BAND", detail: "debt " + usdc(current) + " already equals the target" });
  }
  if (code !== "OVER_CAP" && delta < minMove) return hold({ code: "WITHIN_BAND", detail: "a move of " + usdc(delta) + " is below the minimum " + usdc(minMove) + " (max of " + usdc(BigInt(p.minMoveUnits)) + " and " + p.minMoveBps + " bps of totalAssets)" });
  const increase = newTarget > current;
  const guardLoss = g.maxLossBps ?? BigInt(p.legacyGuardMaxLossBps);
  const maxLossBps = increase ? BigInt(p.increaseMaxLossBps) : minB(BigInt(p.decreaseMaxLossBps), guardLoss);
  const detail = (code === "OVER_CAP" ? "debt " + usdc(current) + " is above the guard cap " + usdc(capLimit) + "; " : "") +
    "propose setTargetDebt " + usdc(current) + " -> " + usdc(newTarget) + " (" + (increase ? "+" : "-") + usdc(delta) + ")" +
    (clampedBy.length ? ", limited by " + clampedBy.join(", ") : "") + "; post-move idle " + usdc(increase ? idle - delta : idle + delta) + " of " + usdc(assets);
  const args = { strategy: s.addresses.strategy, targetDebt: newTarget.toString(), targetDebtUsdc: usdc(newTarget), currentDebtUsdc: usdc(current), maxLossBps: Number(maxLossBps) };
  return { lane: "allocation", hold: null, proposal: buildProposal(s, p, alloc, "setTargetDebt", code, detail, clampedBy, args, () => encodeSetTargetDebtPayload({ strategy: s.addresses.strategy, targetDebt: newTarget, maxLossBps })) };
}

/** USDC (6 dp) value of WETH wei at the feeds, the same arithmetic as the strategy's _usdcForWeth (8-decimal feeds). */
export function wethToUsdc(wethWei: bigint, ethUsd: FeedRound, usdcUsd: FeedRound): bigint {
  if (ethUsd.decimals !== 8 || usdcUsd.decimals !== 8) throw new Error("expected 8-decimal feeds (the strategy's constructor requires them)");
  return (wethWei * ethUsd.answer) / usdcUsd.answer / 1_000_000_000_000n;
}

/** The trading lane: flattenToUSDC when the breaker is set or WETH exposure is above the strategy's own cap. */
function tradingLane(s: RebalancerSnapshot, p: RebalancerPolicy, alloc: NonceAlloc, facts: RebalancerResult["facts"]): Lane {
  const hold = (h: Hold): Lane => ({ lane: "trading", proposal: null, hold: h });
  if (!s.addresses.tradingStrategy) return hold({ code: "TRADING_NOT_CONFIGURED", detail: "no bounded trading strategy is configured for this vault (none is deployed)" });
  if (s.readError) return hold({ code: "READ_FAILED", detail: "read failed: " + s.readError });
  const t = s.trading;
  if (!t) return hold({ code: "READ_FAILED", detail: "could not read the trading strategy (getPositionState / limits / isShutdown)" });
  facts.tradingHeldWeth = t.position.heldWeth.toString();
  facts.tradingIdleUsdc = usdc(t.position.idleUsdc);
  facts.tradingOracleNav = usdc(t.position.oracleNav);
  facts.tradingBreaker = t.position.breakerTripped;
  const sh = sentinelHold(s, p);
  if (sh) return hold(sh);
  if (t.isShutdown) return hold({ code: "STRATEGY_SHUTDOWN", detail: "the trading strategy is shut down: the guardian's emergencyWithdraw path owns the unwind" });
  if (t.position.heldWeth === 0n) return hold({ code: "NOTHING_TO_FLATTEN", detail: "the trading strategy holds no WETH" });
  const eh = checkFeed("ETH/USD", t.ethFeed, s.readAt, t.limits.ethStaleAfter);
  if (eh) return hold(eh);
  const uh = checkFeed("USDC/USD", s.usdcFeed, s.readAt, t.limits.usdcStaleAfter);
  if (uh) return hold(uh);
  const value = wethToUsdc(t.position.heldWeth, t.ethFeed!, s.usdcFeed!);
  const nav = t.position.oracleNav;
  const exposureBps = nav === 0n ? BPS : (value * BPS) / nav;
  facts.tradingWethValue = usdc(value);
  facts.tradingExposureBps = Number(exposureBps);
  let code: ProposeCode;
  if (t.position.breakerTripped) code = "BREAKER_FLATTEN";
  else if (exposureBps > t.limits.maxExposureBps) code = "EXPOSURE_OVER_CAP";
  else return hold({ code: "WITHIN_LIMITS", detail: "WETH exposure " + exposureBps + " bps of NAV is within the strategy's cap " + t.limits.maxExposureBps + " bps and the breaker is off" });
  const slip = minB(BigInt(p.flatten.slippageBps), t.limits.maxSlippageBps);
  const minUsdcOut = (value * (BPS - slip)) / BPS;
  const deadline = BigInt(s.readAt + p.reportExpirySeconds);
  const weth = p.weth; // TestnetConstants.WETH (config), the only tokenIn flattenToUSDC accepts
  const detail = (code === "BREAKER_FLATTEN" ? "the drawdown breaker is set" : "WETH exposure " + exposureBps + " bps is above the cap " + t.limits.maxExposureBps + " bps") +
    "; propose flattenToUSDC of " + t.position.heldWeth + " wei WETH (~" + usdc(value) + " USDC at Data Feeds), minUsdcOut " + usdc(minUsdcOut) + " (" + slip + " bps under the feed value)";
  const strategy = s.addresses.tradingStrategy;
  return {
    lane: "trading", hold: null,
    proposal: buildProposal(s, p, alloc, "flattenToUSDC", code, detail, [], { strategy, tokenIn: weth, heldWeth: t.position.heldWeth.toString(), minUsdcOut: minUsdcOut.toString(), poolFee: p.flatten.poolFee, deadline: deadline.toString() },
      (nonce) => encodeFlattenPayload({ intentId: intentId(p.chainId, strategy, nonce, CRE_ACTIONS.flattenToUSDC), tokenIn: weth, minUsdcOut, poolFee: p.flatten.poolFee, deadline })),
  };
}

export function evaluateRebalancer(s: RebalancerSnapshot, p: RebalancerPolicy): RebalancerResult {
  if (BigInt(p.chainSelector) !== BASE_SEPOLIA_CHAIN_SELECTOR && p.chainId === 84532) throw new Error("policy chainSelector does not match Base Sepolia");
  const facts: RebalancerResult["facts"] = {};
  const alloc = nonceAllocator(s);
  const lanes = [allocationLane(s, p, alloc, facts), tradingLane(s, p, alloc, facts)];
  if (s.receiver) {
    facts.receiverLastNonce = s.receiver.lastNonce.toString();
    facts.receiverHighestSeenNonce = s.receiver.highestSeenNonce.toString();
  }
  return {
    schema: "veriyield.rebalancer/v1", agent: "agent-3a-rebalancer", label: s.label, readAt: s.readAt, readAtSource: s.readAtSource, blockNumber: s.blockNumber,
    sentinelTier: s.sentinelTier, lanes, proposals: lanes.flatMap((l) => (l.proposal ? [l.proposal] : [])), facts, errors: s.errors, dryRun: true, broadcast: false, notice: REBALANCER_NOTICE,
  };
}

const iso = (t: number) => new Date(t * 1000).toISOString();

export function rebalancerMarkdown(r: RebalancerResult): string {
  const lines = ["### Agent 3A rebalancer (" + r.label + "): " + (r.proposals.length ? r.proposals.length + " proposal(s), not sent" : "no proposal"), ""];
  lines.push("Read at " + iso(r.readAt) + " (" + (r.readAtSource === "block" && r.blockNumber ? "block " + r.blockNumber : r.readAtSource) + "), sentinel tier " + (r.sentinelTier ?? "n/a") + ".", "");
  lines.push("| Lane | Decision | Code | Detail |", "| --- | --- | --- | --- |");
  for (const l of r.lanes) {
    if (l.proposal) lines.push("| " + l.lane + " | propose " + l.proposal.action + " | " + l.proposal.code + " | " + l.proposal.detail + " |");
    else if (l.hold) lines.push("| " + l.lane + " | hold | " + l.hold.code + " | " + l.hold.detail + (l.hold.nextAt ? " (next " + iso(l.hold.nextAt) + ")" : "") + " |");
  }
  for (const p of r.proposals) {
    lines.push("", "**" + p.action + "** nonce " + p.nonce + " (" + p.nonceSource + "), expiry " + iso(Number(p.expiry)) + ", gasLimit " + p.gasLimit + ", deliverable " + p.deliverable + (p.undeliverable.length ? " (" + p.undeliverable.map((u) => u.code).join(", ") + ")" : ""));
    lines.push("", "payload (" + p.payloadBytes + " bytes): " + p.payload);
    lines.push("", "report: " + (p.report ?? "not encoded (no readable receiver)"));
  }
  lines.push("", "_" + r.notice + "_");
  return lines.join("\n");
}
