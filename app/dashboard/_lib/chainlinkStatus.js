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
    ? data.failedChecks.filter((c) => c && typeof c.name === 'string').map((c) => ({ name: c.name, severity: SEVERITIES.has(c.severity) ? c.severity : data.severity, ...(c.severity === 'unknown' ? { unverified: true } : {}) }))
    : [];
  return { severity: data.severity, passed: data.passed, total: data.total, failed, checkedAtMs, stale: data.stale === true, quality: qualityOf(data) };
}

const SANITY_CHECK = 'rpc-data-sanity';

/**
 * How far the answer can be trusted, from the route's dataQuality block (PR #131). 'ok' covers a route that
 * has no dataQuality at all (older answers), so the healthy text never changes.
 *  - 'degraded': dataQuality.status is 'degraded' (stale or lagging RPC data), or the summary says DEGRADED.
 *  - 'unverified': dataQuality is present but is neither 'ok' nor 'degraded', or the RPC head was not checked on any chain.
 */
export function qualityOf(data) {
  const dq = data && typeof data.dataQuality === 'object' && data.dataQuality ? data.dataQuality : null;
  const summaryDegraded = typeof data?.summary === 'string' && /^DEGRADED\b/.test(data.summary);
  const profiles = data && typeof data.profiles === 'object' && data.profiles ? Object.values(data.profiles) : [];
  const reasons = profiles.flatMap((p) => (Array.isArray(p?.degraded?.reasons) ? p.degraded.reasons : [])).filter((r) => typeof r === 'string');
  const unverifiedChecks = profiles.reduce((n, p) => n + (Number.isInteger(p?.degraded?.unverifiedChecks) ? p.degraded.unverifiedChecks : 0), 0);
  const names = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);
  const degradedProfiles = names(dq?.degradedProfiles);
  const flaggedProfiles = names(dq?.sanityFlaggedProfiles);
  const chains = Array.isArray(dq?.chains) ? dq.chains : [];
  let status = 'ok';
  if (dq && typeof dq.status === 'string' && dq.status !== 'ok' && dq.status !== 'degraded') status = 'unverified';
  else if (dq && chains.length > 0 && chains.every((c) => c?.status === 'skipped')) status = 'unverified';
  if (dq?.status === 'degraded' || summaryDegraded || degradedProfiles.length > 0 || flaggedProfiles.length > 0) status = 'degraded';
  return {
    status,
    profiles: [...new Set([...degradedProfiles, ...flaggedProfiles])],
    reason: reasons.length ? reasons[0].slice(0, 160) : null,
    unverifiedChecks,
  };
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
  const tail = [stale ? `last checked ${age} (stale)` : `checked ${age}`, RUNNER_NOTE, PREVIEW_NOTE];
  const quality = status.quality?.status ?? 'ok';
  if (quality === 'degraded' || quality === 'unverified') return qualityView(status, quality, tail);
  const parts = [failureText(status) ?? 'all checks pass', ...tail];
  return { state: 'ready', tone: 'normal', headline: `Chainlink checks: ${status.passed}/${status.total} pass`, detail: parts.join(' · ') };
}

/** Label each failed check with its own severity, grouping names that share one: "critical: a · warning: b, c". */
function ownSeverityText(failed) {
  const groups = new Map();
  for (const c of failed.slice(0, 3)) {
    const label = c.unverified ? 'unverified' : c.severity;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(c.name);
  }
  const more = failed.length - Math.min(failed.length, 3);
  const text = [...groups].map(([label, names]) => `${label}: ${names.join(', ')}`).join(' · ');
  return more > 0 ? `${text} +${more} more` : text;
}

/** Degraded or unverified data must not read like a normal pass, so the headline says so and the detail says why. */
function qualityView(status, quality, tail) {
  const sanity = status.failed.filter((c) => c.name === SANITY_CHECK).length;
  const others = status.failed.filter((c) => c.name !== SANITY_CHECK);
  const critical = status.severity === 'critical';
  const counts = `${status.passed}/${status.total} pass`;
  const where = status.quality.profiles.length ? ` on ${status.quality.profiles.join(', ')}` : '';
  const unverified = status.quality.unverifiedChecks;
  const why = [];
  if (quality === 'degraded') {
    why.push(critical
      ? `stale or lagging RPC data${where}: some results are unverified, but the status is critical`
      : `stale or lagging RPC data${where}: results are unverified, not a confirmed failure`);
    if (status.quality.reason) why.push(status.quality.reason);
    if (unverified > 0) why.push(`${unverified} freshness check${unverified === 1 ? '' : 's'} unverified`);
  } else {
    why.push(critical
      ? 'RPC data was not confirmed, so some results are unverified, but the status is critical'
      : 'RPC data was not confirmed, so these results are unverified');
  }
  if (others.length > 0) why.push(ownSeverityText(others));
  else if (critical) why.push('critical: see details');
  const label = quality === 'degraded'
    ? `Degraded: ${counts}${sanity > 0 ? ` · ${SANITY_CHECK} ×${sanity}` : ''}`
    : `Unverified: ${counts}`;
  return {
    state: 'ready',
    tone: critical ? 'critical' : 'warning',
    headline: critical ? `Critical · ${label}` : label,
    detail: [...why, ...tail].join(' · '),
  };
}
