/** Pure Chainlink Data Feed / sequencer round checks. No I/O. */

export const STALENESS_MARGIN_SECONDS = 60 * 60;
export const SEQUENCER_GRACE_SECONDS = 60 * 60;
export const CLOCK_SKEW_SECONDS = 60;

export function asBigInt(value) {
  if (value == null || value === "") return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

/**
 * Validate a price-feed latestRoundData result.
 * @returns {{ ok: boolean, reason: 'live' | 'stale' | 'unavailable', ageSeconds?: number }}
 */
export function validatePriceRound({
  roundId,
  answer,
  updatedAt,
  answeredInRound,
  nowSeconds,
  heartbeatSeconds,
  marginSeconds = STALENESS_MARGIN_SECONDS,
  skewSeconds = CLOCK_SKEW_SECONDS,
}) {
  if (nowSeconds == null || heartbeatSeconds == null) {
    return { ok: false, reason: "unavailable" };
  }

  const ans = asBigInt(answer);
  const updated = asBigInt(updatedAt);
  const now = asBigInt(nowSeconds);
  const heartbeat = asBigInt(heartbeatSeconds);
  const margin = asBigInt(marginSeconds);
  const skew = asBigInt(skewSeconds);
  if (ans == null || updated == null || now == null || heartbeat == null || margin == null || skew == null) {
    return { ok: false, reason: "unavailable" };
  }
  if (heartbeat < 0n || margin < 0n || skew < 0n) return { ok: false, reason: "unavailable" };
  if (ans <= 0n) return { ok: false, reason: "unavailable" };
  if (updated === 0n || updated > now + skew) return { ok: false, reason: "unavailable" };

  const age = updated > now ? 0n : now - updated;
  if (age > heartbeat + margin) return { ok: false, reason: "stale", ageSeconds: Number(age) };

  // answeredInRound is deprecated in current docs but still a useful fail-closed check.
  const rid = asBigInt(roundId);
  const air = asBigInt(answeredInRound);
  if (rid != null && air != null && air < rid) {
    return { ok: false, reason: "unavailable" };
  }

  return { ok: true, reason: "live", ageSeconds: Number(age) };
}

/**
 * L2 sequencer uptime feed: answer 0 = up, 1 = down. After it comes back up,
 * wait graceSeconds (default 1h) before accepting prices.
 */
export function validateSequencerRound({
  answer,
  startedAt,
  nowSeconds,
  graceSeconds = SEQUENCER_GRACE_SECONDS,
  skewSeconds = CLOCK_SKEW_SECONDS,
}) {
  const ans = asBigInt(answer);
  const started = asBigInt(startedAt);
  const now = asBigInt(nowSeconds);
  const grace = asBigInt(graceSeconds);
  const skew = asBigInt(skewSeconds);
  if (ans == null || started == null || now == null || grace == null || skew == null) {
    return { ok: false, reason: "unavailable" };
  }
  if (ans !== 0n) return { ok: false, reason: "unavailable" };
  if (started === 0n || started > now + skew) return { ok: false, reason: "unavailable" };
  if (now - started <= grace) return { ok: false, reason: "unavailable" };
  return { ok: true, reason: "live" };
}

/** Convert a signed feed answer into a finite number, or null. */
export function scaleAnswer(answer, decimals) {
  const ans = asBigInt(answer);
  const dec = Number(decimals);
  if (ans == null || !Number.isInteger(dec) || dec < 0 || dec > 36) return null;
  const negative = ans < 0n;
  const raw = negative ? -ans : ans;
  const str = raw.toString().padStart(dec + 1, "0");
  const whole = dec === 0 ? str : str.slice(0, str.length - dec);
  const frac = dec === 0 ? "" : str.slice(str.length - dec);
  const num = Number(dec === 0 ? `${negative ? "-" : ""}${whole}` : `${negative ? "-" : ""}${whole}.${frac}`);
  return Number.isFinite(num) ? num : null;
}

/**
 * USD notional: tokenRaw * priceAnswer / 10^(tokenDecimals + feedDecimals).
 * Returns a finite number or null. Do not use for custody or settlement.
 */
export function usdNotional(tokenRaw, tokenDecimals, answer, feedDecimals) {
  const raw = asBigInt(tokenRaw);
  const ans = asBigInt(answer);
  const tDec = Number(tokenDecimals);
  const fDec = Number(feedDecimals);
  if (raw == null || ans == null || raw < 0n || ans <= 0n) return null;
  if (!Number.isInteger(tDec) || !Number.isInteger(fDec) || tDec < 0 || fDec < 0 || tDec + fDec > 36) {
    return null;
  }
  const scaled = raw * ans;
  const denom = 10n ** BigInt(tDec + fDec);
  const whole = scaled / denom;
  const frac = scaled % denom;
  const fracStr = frac.toString().padStart(tDec + fDec, "0").slice(0, 12);
  const num = Number(`${whole}.${fracStr}`);
  return Number.isFinite(num) ? num : null;
}

export function formatUsd(value, { compactSmall = true, maxFractionDigits } = {}) {
  if (value == null || !Number.isFinite(value)) return null;
  if (value === 0) return "$0.00";
  const abs = Math.abs(value);
  if (compactSmall && abs < 0.01) return `${value < 0 ? "-" : ""}<$0.01`;
  const digits = maxFractionDigits ?? (abs < 10 ? 4 : 2);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }).format(value);
}
