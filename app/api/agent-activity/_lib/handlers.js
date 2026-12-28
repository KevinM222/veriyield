// GET /api/agent-activity: the CURRENT decisions of Agent 1 (sentinel), Agent 2 (keeper), Agent 3A (rebalancer) and Agent 3B (rebalancer execute),
// computed from one read-only pass over the Base Sepolia v2 vault at request time and shaped as veriyield.agent-activity/v1.
// It is NOT a persisted audit history. It signs nothing, sends nothing, uses no key or secret, and makes eth_call reads
// only (Multicall3 over the same public RPCs as /api/chainlink-status). It is an off-chain runner, not a CRE DON run.
import { configSchema } from '../../../../cre/peg-rate-verification/config';
import sepoliaV2Json from '../../../../cre/peg-rate-verification/config.sepolia-v2.json';
import { hydrateV2Profile, loadCandidateManifestFromDisk } from '../../../../cre/peg-rate-verification/loadV2Config';
import { httpTransport } from '../../../../cre/peg-rate-verification/live';
import { ACTIVITY_SCHEMA, allReadsFailed, buildActivityResponse, collectAgentRun, parseActivityQuery, transportReader } from '../../../../cre/peg-rate-verification/agentActivity';
import { jsonResponse } from './http';

export const RUNNER = Object.freeze({
  type: 'off-chain-runner',
  creDonRun: false,
  source: 'cre/peg-rate-verification agent modules (sentinel, keeper, rebalancer, rebalancer execute) over public Base Sepolia RPCs',
  notice:
    'This is an off-chain runner on the VeriYield server that evaluates the Agent 1, 2, 3A and 3B decision code on live reads. The Agent 3B rebalancer executes in simulation only, and its adapter is not deployed yet. It is not a Chainlink CRE DON run, nothing is deployed to CRE, and nothing is signed or sent.',
});

export const TTL_MS = 60_000;
export const RUN_TIMEOUT_MS = 20_000;
export const STALE_GRACE_MS = 300_000;

export function v2Config(candidateManifest = loadCandidateManifestFromDisk(process.cwd())) {
  const parsed = configSchema.parse(JSON.parse(JSON.stringify(sepoliaV2Json))).sepoliaV2;
  return hydrateV2Profile(parsed, candidateManifest);
}

export function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldAgentActivity) root.__veriyieldAgentActivity = { cache: null, flight: null };
  return root.__veriyieldAgentActivity;
}

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

async function compute({ transport, nowMs, cfg }) {
  const t = transport ?? httpTransport({ timeoutMs: 6000, attemptsPerUrl: 1 });
  const run = await collectAgentRun(cfg, transportReader(t, cfg), nowMs);
  if (allReadsFailed(run)) throw new Error('every read failed');
  return run;
}

/**
 * The route logic, with the chain, the clock and the cache injectable for tests.
 * One in-memory copy for TTL_MS (it carries its own readAt), one flight at a time, a timeout, and the last good answer
 * (marked stale) for a few minutes if a refresh fails.
 */
export async function activityGet(url, { transport, now = Date.now, state = sharedState(), cfg = v2Config(), timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const parsed = parseActivityQuery(new URL(url).searchParams);
  if (!parsed.ok) return jsonResponse(400, { ok: false, schema: ACTIVITY_SCHEMA, error: 'bad_request', message: parsed.error });
  const nowMs = now();
  const respond = (run, stale) => jsonResponse(200, buildActivityResponse(run, parsed.query, { nowMs, stale, runner: RUNNER }));
  if (state.cache && state.cache.expires > nowMs) return respond(state.cache.run, false);
  try {
    if (!state.flight) {
      state.flight = withTimeout(compute({ transport, nowMs, cfg }), timeoutMs).finally(() => {
        state.flight = null;
      });
    }
    const run = await state.flight;
    state.cache = { expires: nowMs + TTL_MS, run };
    return respond(run, false);
  } catch {
    if (state.cache && nowMs - state.cache.expires < STALE_GRACE_MS) return respond(state.cache.run, true);
    return jsonResponse(503, { ok: false, schema: ACTIVITY_SCHEMA, error: 'unavailable', runner: RUNNER });
  }
}
