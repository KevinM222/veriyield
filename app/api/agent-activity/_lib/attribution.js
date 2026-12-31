/** Attribute on-chain actions by sender and target contract, and derive agent status. */

export const STATUS = Object.freeze({
  live: 'live',
  idle: 'idle',
  paused: 'paused',
  off: 'off',
  unknown: 'unknown',
});

const lc = (a) => (a == null ? null : String(a).toLowerCase());

export function sameAddr(a, b) {
  return Boolean(a && b && lc(a) === lc(b));
}

/**
 * Keeper actions are transactions whose `to` is TestnetKeeper.
 * The outer sender may be the same EOA that will later sign 3B; the target decides.
 */
export function isKeeperAction({ txTo, keeper }) {
  return sameAddr(txTo, keeper);
}

/**
 * 3B actions are setTargetDebt transactions sent by the 3B signer directly to the guard.
 * A keeper poke calls the guard internally, so tx.to is the keeper, not the guard.
 * AllocationRequested.caller is the allocator: the keeper contract on a poke, the 3B signer on a direct call.
 */
export function isRebalancer3bAction({ txFrom, txTo, eventCaller, signer, guard, keeper }) {
  if (!signer || !guard) return false;
  if (!sameAddr(txFrom, signer) || !sameAddr(txTo, guard)) return false;
  if (eventCaller && keeper && sameAddr(eventCaller, keeper)) return false;
  if (eventCaller && !sameAddr(eventCaller, signer)) return false;
  return true;
}

/** Trading actions are executeTrade / flattenToUSDC sent by the trader to the strategy. */
export function isTradingAction({ txFrom, txTo, trader, strategy }) {
  if (!trader || !strategy) return false;
  return sameAddr(txFrom, trader) && sameAddr(txTo, strategy);
}

/**
 * Status:
 * - paused: on-chain shutdown/pause
 * - off: not authorized, or authorized but never acted
 * - live: authorized and latest action within liveWindowSeconds
 * - idle: authorized, has acted, but last action is older than the window
 *
 * 3B live window is 24h because the runner only acts when a move is needed.
 * Other agents use 2x their expected cadence.
 */
export function deriveAgentStatus({
  paused,
  authorized,
  enabled = true,
  lastActionAtSec,
  nowSec,
  liveWindowSeconds,
  scanComplete = true,
  holdingWhenNoAction = false,
}) {
  if (paused) return STATUS.paused;
  if (enabled === false || !authorized) return STATUS.off;
  // An incomplete scan cannot establish that an older action is the latest one.
  if (!scanComplete) return STATUS.unknown;
  if (lastActionAtSec != null) {
    const age = Number(nowSec) - Number(lastActionAtSec);
    if (age <= Number(liveWindowSeconds)) return STATUS.live;
    if (!scanComplete) return STATUS.unknown;
    return STATUS.idle;
  }
  if (!scanComplete) return STATUS.unknown;
  // An enabled runner that is holding sends nothing, so no action in the window is idle.
  if (holdingWhenNoAction) return STATUS.idle;
  return STATUS.off;
}

export function dedupeActions(actions) {
  const seen = new Set();
  const out = [];
  for (const a of actions ?? []) {
    const key = String(a.txHash ?? '') + ':' + String(a.type ?? '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

export function latestActionTimeSec(actions) {
  let latest = null;
  for (const a of actions ?? []) {
    if (!a?.time) continue;
    const sec = Math.floor(Date.parse(a.time) / 1000);
    if (!Number.isFinite(sec)) continue;
    if (latest == null || sec > latest) latest = sec;
  }
  return latest;
}
