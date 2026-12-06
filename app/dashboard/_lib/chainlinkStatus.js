// Copy for the SI Agent panel's live Chainlink status. Pure: the hook fetches /api/chainlink-status and
// this turns the JSON into the two lines the panel shows. The status comes from an off-chain runner on the
// VeriYield server that runs the same checks as the CRE workflow. It is NOT a CRE DON run.

export const STATUS_PATH = '/api/chainlink-status';
export const STATUS_REFRESH_MS = 120_000;
// A status older than this is shown as stale (the route normally answers within a couple of minutes).
export const STATUS_STALE_MS = 10 * 60 * 1000;
export const PREVIEW_NOTE = '"Chainlink Secured" is preview only';
export const RUNNER_NOTE = 'off-chain runner, not a CRE DON run';

const SEVERITIES = new Set(['ok', 'warning', 'critical']);

/** Accept only a well-formed route answer; anything else is treated as an error by the caller. */
export function normalizeStatus(data) {
  if (!data || typeof data !== 'object' || data.ok !== true) return null;
  if (!SEVERITIES.has(data.severity)) return null;
  if (!Number.isInteger(data.passed) || !Number.isInteger(data.total) || data.total <= 0 || data.passed < 0 || data.passed > data.total) return null;
  const checkedAtMs = Date.parse(data.checkedAt);
  if (!Number.isFinite(checkedAtMs)) return null;
  const failed = Array.isArray(data.failedChecks)
    ? data.failedChecks.filter((c) => c && typeof c.name === 'string').map((c) => ({ name: c.name, severity: SEVERITIES.has(c.severity) ? c.severity : data.severity }))
    : [];
  return { severity: data.severity, passed: data.passed, total: data.total, failed, checkedAtMs, stale: data.stale === true };
}

export function ageLabel(thenMs, nowMs) {
  const sec = Math.max(0, Math.floor((nowMs - thenMs) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return `${h}h ${String(min % 60).padStart(2, '0')}m ago`;
}

function failureText(status) {
  if (status.failed.length === 0) return status.severity === 'ok' ? null : `${status.severity}: see details`;
  const names = status.failed.slice(0, 3).map((c) => c.name);
  const more = status.failed.length - names.length;
  return `${status.severity}: ${names.join(', ')}${more > 0 ? ` +${more} more` : ''}`;
}

/**
 * state: 'loading' | 'error' | 'ready'. Returns { state, headline, detail }.
 * Ready example: "Chainlink checks: 31/32 pass" / "warning: vault-reporter-freshness · checked 2 min ago · off-chain runner, not a CRE DON run · ..."
 */
export function statusView({ state, data, nowMs }) {
  if (state === 'loading') {
    return { state, headline: 'Chainlink checks: loading…', detail: `Running read-only checks (${RUNNER_NOTE}) · ${PREVIEW_NOTE}` };
  }
  const status = state === 'ready' ? normalizeStatus(data) : null;
  if (!status) {
    return {
      state: 'error',
      headline: 'Chainlink checks unavailable',
      detail: `The status route did not answer, so nothing is being reported right now · ${PREVIEW_NOTE}`,
    };
  }
  const age = ageLabel(status.checkedAtMs, nowMs);
  const stale = status.stale || nowMs - status.checkedAtMs > STATUS_STALE_MS;
  const parts = [
    failureText(status) ?? 'all checks pass',
    stale ? `last checked ${age} (stale)` : `checked ${age}`,
    RUNNER_NOTE,
    PREVIEW_NOTE,
  ];
  return { state: 'ready', headline: `Chainlink checks: ${status.passed}/${status.total} pass`, detail: parts.join(' · ') };
}
