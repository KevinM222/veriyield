export const VISIBLE_REFRESH_MS = 30_000;
export const HIDDEN_REFRESH_MS = 60_000;
export const HIDDEN_REFRESH_MAX_MS = 240_000;

export function nextRefreshDelay({ hidden = false, hiddenStreak = 0 } = {}) {
  if (!hidden) return VISIBLE_REFRESH_MS;
  const streak = Number.isInteger(hiddenStreak) && hiddenStreak > 0 ? hiddenStreak : 0;
  const delay = HIDDEN_REFRESH_MS * (2 ** Math.min(streak, 2));
  return Math.min(delay, HIDDEN_REFRESH_MAX_MS);
}

export function shouldRunRefresh({
  hidden = false,
  online = true,
  lastAt = 0,
  now = 0,
  minGapMs = VISIBLE_REFRESH_MS,
} = {}) {
  if (!online) return false;
  const clock = Number(now);
  const last = Number(lastAt);
  if (!Number.isFinite(clock)) return false;
  if (!Number.isFinite(last) || last <= 0) return true;
  const gap = hidden ? Math.max(minGapMs, HIDDEN_REFRESH_MS) : minGapMs;
  return clock - last >= gap;
}
