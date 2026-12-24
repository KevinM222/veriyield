// Blockhash lifetime tracking and a bounded rebroadcast plan.
// A signed transaction may be resent until current height exceeds lastValidBlockHeight.
// After expiry the same bytes cannot land; a rebuild needs a fresh signature.

export const DEFAULT_MAX_REBROADCASTS = 8;
export const DEFAULT_REBROADCAST_BASE_MS = 400;
export const DEFAULT_REBROADCAST_CAP_MS = 4_000;

export function asBlockHeight(value) {
  if (typeof value === 'bigint') return value < 0n ? null : value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

export function blockhashExpired(currentBlockHeight, lastValidBlockHeight) {
  const current = asBlockHeight(currentBlockHeight);
  const lastValid = asBlockHeight(lastValidBlockHeight);
  if (current == null || lastValid == null) return null;
  return current > lastValid;
}

export function remainingValidBlocks(currentBlockHeight, lastValidBlockHeight) {
  const current = asBlockHeight(currentBlockHeight);
  const lastValid = asBlockHeight(lastValidBlockHeight);
  if (current == null || lastValid == null) return null;
  if (current > lastValid) return 0;
  return Number(lastValid - current);
}

export function rebroadcastDelayMs(attempt, {
  baseMs = DEFAULT_REBROADCAST_BASE_MS,
  capMs = DEFAULT_REBROADCAST_CAP_MS,
} = {}) {
  const n = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
  const delay = baseMs * (2 ** (n - 1));
  return Math.min(capMs, delay);
}

export function nextConfirmAction({
  currentBlockHeight,
  lastValidBlockHeight,
  confirmed = false,
  failed = false,
  attempt = 0,
  maxAttempts = DEFAULT_MAX_REBROADCASTS,
} = {}) {
  if (confirmed) return { action: 'done', delayMs: 0 };
  if (failed) return { action: 'failed', delayMs: 0 };
  const expired = blockhashExpired(currentBlockHeight, lastValidBlockHeight);
  if (expired == null) return { action: 'failed', delayMs: 0, error: 'Block height is unavailable.' };
  if (expired) return { action: 'expired', delayMs: 0 };
  if (attempt >= maxAttempts) return { action: 'give-up', delayMs: 0 };
  return {
    action: attempt === 0 ? 'send' : 'rebroadcast',
    delayMs: attempt === 0 ? 0 : rebroadcastDelayMs(attempt),
  };
}
