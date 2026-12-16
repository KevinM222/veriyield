// Small in-memory rate limit for the CSP report collector. State lives in this module, so it is per server
// instance: serverless instances do not share memory, and a cold start resets the count. It stores no IPs,
// cookies or other client data, only a counter and the window start.

export const RATE_LIMIT_MAX = 60; // logged requests allowed per window, per instance
export const RATE_LIMIT_WINDOW_MS = 60_000;

export function createRateLimiter({ max = RATE_LIMIT_MAX, windowMs = RATE_LIMIT_WINDOW_MS } = {}) {
  let windowStart = 0;
  let count = 0;
  return {
    /** true when this request may be logged; false when the window's allowance is used up. */
    allow(now = Date.now()) {
      if (now - windowStart >= windowMs || now < windowStart) {
        windowStart = now;
        count = 0;
      }
      if (count >= max) return false;
      count += 1;
      return true;
    },
    reset() {
      windowStart = 0;
      count = 0;
    },
  };
}

export const reportRateLimiter = createRateLimiter();
