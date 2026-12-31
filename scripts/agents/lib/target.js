/**
 * Agent 3B target debt. Same allocation rules as cre/veriyield-writer handler 1
 * (evaluateRebalancer allocation lane): live capBps as targetDebtBps, idleBufferBps 0,
 * SKIP at sentinel WARNING or above.
 */
import { BPS } from './units.js';

const minB = (...xs) => xs.reduce((m, x) => (x < m ? x : m));
const maxB = (...xs) => xs.reduce((m, x) => (x > m ? x : m));
const ceilDiv = (a, b) => (a + b - 1n) / b;

export const TIER_RANK = { NORMAL: 0, WATCH: 1, WARNING: 2, CRITICAL: 3 };

export function sentinelBlocks(tier, blockedFrom = 'WARNING') {
  if (tier == null) return { skip: true, code: 'SENTINEL_UNAVAILABLE', detail: 'no sentinel verdict: holding' };
  if ((TIER_RANK[tier] ?? 99) >= (TIER_RANK[blockedFrom] ?? 2)) {
    return { skip: true, code: 'SENTINEL_HOLD', detail: 'sentinel tier ' + tier + ' (held from ' + blockedFrom + ' upward)' };
  }
  return { skip: false };
}

/**
 * Compute one strategy's setTargetDebt.
 * snapshot fields are bigints except sentinelTier, now, and policy numbers.
 */
export function computeTargetDebt(snapshot, policy = {}) {
  const idleBufferBps = BigInt(policy.idleBufferBps ?? 0);
  const minMoveBps = BigInt(policy.minMoveBps ?? 100);
  const minMoveUnits = BigInt(policy.minMoveUnits ?? 1_000_000);
  const increaseMaxLossBps = BigInt(policy.increaseMaxLossBps ?? 0);
  const decreaseMaxLossBps = BigInt(policy.decreaseMaxLossBps ?? 1);
  const legacyGuardMaxLossBps = BigInt(policy.legacyGuardMaxLossBps ?? 10);
  const epochSeconds = BigInt(policy.epochSeconds ?? 86_400);
  const impairedDustUnits = BigInt(policy.impairedDustUnits ?? 1);
  const blockedFrom = policy.proposalBlockedFromTier ?? 'WARNING';

  const hold = (code, detail, extra = {}) => ({ action: 'hold', code, detail, targetDebt: null, maxLossBps: null, clampedBy: [], ...extra });

  const gate = sentinelBlocks(snapshot.sentinelTier, blockedFrom);
  if (gate.skip) return hold(gate.code, gate.detail);

  const v = snapshot.vault;
  const st = snapshot.strategy;
  const g = snapshot.guard;
  if (!v || !st || !g) return hold('READ_FAILED', 'could not read vault, strategy or guard');
  if (v.isShutdown) return hold('VAULT_SHUTDOWN', 'the vault is shut down');
  if (st.isShutdown) return hold('STRATEGY_SHUTDOWN', 'the strategy is shut down');
  if (st.activation === 0n) return hold('STRATEGY_INACTIVE', 'strategy activation is 0');
  if (!g.approved) return hold('STRATEGY_NOT_APPROVED', 'guard configs(strategy).approved is false');
  if (st.estimatedAssets != null && st.currentDebt > st.estimatedAssets + impairedDustUnits) {
    return hold('STRATEGY_IMPAIRED', 'booked debt is above estimatedAssets; report first');
  }

  const feed = snapshot.usdcFeed;
  if (!feed) return hold('FEED_UNREADABLE', 'USDC/USD could not be read');
  const now = BigInt(snapshot.now);
  if (feed.answer <= 0n || feed.updatedAt === 0n || feed.updatedAt > now || feed.answeredInRound < feed.roundId) {
    return hold('FEED_BAD_ROUND', 'USDC/USD round is invalid');
  }
  const maxAge = BigInt(snapshot.usdcRules?.maxAgeSeconds ?? 90_000);
  if (now - feed.updatedAt > maxAge) return hold('FEED_STALE', 'USDC/USD is stale');
  const pegMin = snapshot.usdcRules?.pegMin ?? 98_000_000n;
  const pegMax = snapshot.usdcRules?.pegMax ?? 102_000_000n;
  if (feed.answer < pegMin || feed.answer > pegMax) return hold('FEED_DEPEG', 'USDC/USD is outside the peg band');

  const assets = v.totalAssets;
  const current = st.currentDebt;
  const idle = v.totalIdle;
  const targetDebtBps = policy.targetDebtBps != null ? BigInt(policy.targetDebtBps) : g.capBps;

  const capBpsLimit = (assets * g.capBps) / BPS;
  const capLimit = minB(g.capAbs, capBpsLimit);
  const clampedBy = [];
  let code;
  let target;
  const floorBps = g.minIdleBps + idleBufferBps;
  if (current > capLimit) {
    code = 'OVER_CAP';
    target = capLimit;
    clampedBy.push(capLimit === g.capAbs ? 'CAP_ABS' : 'CAP_BPS');
  } else {
    const roomBps = floorBps >= BPS ? 0n : BPS - floorBps;
    const targetBps = minB(targetDebtBps, g.capBps, roomBps);
    if (targetBps < targetDebtBps) clampedBy.push(targetBps === g.capBps ? 'CAP_BPS' : 'IDLE_FLOOR');
    target = (assets * targetBps) / BPS;
    if (target > g.capAbs) {
      target = g.capAbs;
      clampedBy.push('CAP_ABS');
    }
    if (target > current) {
      const floorUnits = ceilDiv(assets * floorBps, BPS);
      const room = idle > floorUnits ? idle - floorUnits : 0n;
      if (target - current > room) {
        target = current + room;
        if (!clampedBy.includes('IDLE_FLOOR')) clampedBy.push('IDLE_FLOOR');
      }
    }
    code = target >= current ? 'INCREASE_TO_TARGET' : 'DECREASE_TO_TARGET';
  }

  if (g.lastMove !== 0n && now < g.lastMove + g.cooldown) {
    return hold('COOLDOWN', 'AllocatorGuard cooldown', { nextAt: Number(g.lastMove + g.cooldown) });
  }
  const rolled = now >= g.epochStart + epochSeconds;
  const moved = rolled ? 0n : g.movedThisEpoch;
  const budgetTotal = (assets * g.epochMoveBps) / BPS;
  const budget = budgetTotal > moved ? budgetTotal - moved : 0n;
  const want = target > current ? target - current : current - target;
  if (want > 0n && budget === 0n) return hold('EPOCH_BUDGET_EXHAUSTED', 'the 24h movement budget is used');
  let delta = want;
  if (delta > budget) {
    delta = budget;
    clampedBy.push('EPOCH_BUDGET');
  }
  const newTarget = target >= current ? current + delta : current - delta;
  const minMove = maxB(minMoveUnits, (assets * minMoveBps) / BPS);
  if (delta === 0n) {
    const policyTarget = (assets * targetDebtBps) / BPS;
    return hold(
      clampedBy.length && policyTarget > current ? 'NO_ROOM' : 'WITHIN_BAND',
      clampedBy.length && policyTarget > current ? 'guard limits leave no room' : 'debt already equals the target',
    );
  }
  if (code !== 'OVER_CAP' && delta < minMove) return hold('WITHIN_BAND', 'move is below the minimum');

  const increase = newTarget > current;
  const guardLoss = g.maxLossBps ?? legacyGuardMaxLossBps;
  // Hard caps, independent of config: increases allow 0 bps loss, decreases at most 10 bps.
  const maxLossBps = increase ? 0n : minB(decreaseMaxLossBps, guardLoss, 10n, legacyGuardMaxLossBps);
  return {
    action: 'setTargetDebt',
    code,
    detail: 'setTargetDebt ' + current.toString() + ' -> ' + newTarget.toString(),
    targetDebt: newTarget,
    currentDebt: current,
    maxLossBps,
    clampedBy,
    delta,
  };
}

/**
 * Optional trading sleeve: fund up to sleeveUnits, inside the same guard caps, idle floor, cooldown and epoch room.
 * Remaining assets stay available for the Aave target computed afterwards.
 */
export function computeSleeveTarget(snapshot, sleeveUnits, policy = {}) {
  const sleeve = typeof sleeveUnits === 'bigint' ? sleeveUnits : BigInt(sleeveUnits);
  const current = snapshot.strategy.currentDebt;
  const g = snapshot.guard;
  const assets = snapshot.vault.totalAssets === 0n ? 1n : snapshot.vault.totalAssets;
  const cap = g.capAbs < (assets * g.capBps) / BPS ? g.capAbs : (assets * g.capBps) / BPS;
  const target = sleeve < cap ? sleeve : cap;
  const bps = Number((target * BPS) / assets);
  return computeTargetDebt(snapshot, { ...policy, targetDebtBps: bps, idleBufferBps: policy.idleBufferBps ?? 0, minMoveBps: policy.minMoveBps ?? 0, minMoveUnits: policy.minMoveUnits ?? 0 });
}

export function planAfterPoke({ pokeCanAllocate, pokeCanReport }) {
  if (pokeCanAllocate) {
    return { skip: true, code: 'POKE_PENDING', detail: 'TestnetKeeper.preview().canAllocate is true; wait for poke() so the two allocators do not fight' };
  }
  return { skip: false, pokeCanReport: Boolean(pokeCanReport) };
}
