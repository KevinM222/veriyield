// The latest `cre workflow simulate` result, published by the scheduled `cre-simulate` GitHub Actions job to the
// public `cre-sim-data` branch. This route only READS that one small JSON file (no secret, no write). It is shown
// as "CRE simulation": Chainlink's local simulator, not a CRE DON run, nothing deployed, broadcast off.
import { SIM_NOTICE, validateSimulationRecord } from '../../../../cre/scripts/lib/simRecord.mjs';

export const SIM_URL = 'https://raw.githubusercontent.com/KevinM222/veriyield/cre-sim-data/latest.json';
export const SIM_TTL_MS = 5 * 60_000;
export const SIM_TIMEOUT_MS = 4000;
export const SIM_MAX_BYTES = 256 * 1024;
// The job runs every 6 hours; a result older than this is shown as stale rather than hidden.
export const SIM_STALE_SECONDS = 13 * 3600;

const NEGATIVE_TTL_MS = 60_000;

function state() {
  const root = globalThis;
  if (!root.__veriyieldCreSimulation) root.__veriyieldCreSimulation = { value: null, expires: 0, flight: null };
  return root.__veriyieldCreSimulation;
}

/** Public, sanitized view of a validated record. Always carries the honest labels, never raw file content. */
export function simulationView(record, nowMs = Date.now()) {
  const ageSeconds = Math.max(0, Math.round((nowMs - Date.parse(record.at)) / 1000));
  return {
    label: 'CRE simulation',
    mode: 'cre-workflow-simulate',
    creDonRun: false,
    broadcast: false,
    notice: SIM_NOTICE,
    at: record.at,
    ageSeconds,
    stale: ageSeconds > SIM_STALE_SECONDS,
    cliVersion: record.cliVersion,
    runUrl: record.runUrl,
    severity: record.severity,
    passed: record.passed,
    total: record.total,
    targetsRan: record.targetsRan,
    targetsTotal: record.targetsTotal,
    targets: record.targets,
    // Additive: extra per-target simulation records (e.g. the Base Sepolia v2 vault) keyed by target name. `{}` when none is published.
    records: record.records ?? {},
  };
}

async function load(fetchImpl, nowMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), SIM_TIMEOUT_MS);
  try {
    const res = await fetchImpl(SIM_URL, { signal: ctl.signal, cache: 'no-store', redirect: 'error', headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > SIM_MAX_BYTES) return null;
    const record = validateSimulationRecord(JSON.parse(text), { nowMs });
    return record;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The latest published simulation, or null when none is available (not published yet, unreachable, or not valid).
 * Never throws and never delays the status answer by more than SIM_TIMEOUT_MS; cached for SIM_TTL_MS.
 */
export async function getCreSimulation({ fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const s = state();
  const nowMs = now();
  if (s.expires > nowMs) return s.value ? simulationView(s.value, nowMs) : null;
  if (!s.flight) {
    s.flight = load(fetchImpl, nowMs)
      .then((value) => {
        s.value = value;
        s.expires = now() + (value ? SIM_TTL_MS : NEGATIVE_TTL_MS);
        return value;
      })
      .finally(() => {
        s.flight = null;
      });
  }
  const value = await s.flight;
  return value ? simulationView(value, now()) : null;
}

export function resetCreSimulationCache() {
  globalThis.__veriyieldCreSimulation = undefined;
}
