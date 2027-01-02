// GET /api/agent-activity: live on-chain state of the Base Sepolia v1 vault and the interim agents
// (sentinel, keeper, rebalancer 3B, trading 4), shaped as veriyield.agent-activity/v1.
// Read-only: eth_call, logs and receipts over public RPCs. No key, no secret, no box files.
import { configSchema } from '../../../../cre/peg-rate-verification/config';
import sepoliaV2Json from '../../../../cre/peg-rate-verification/config.sepolia-v2.json';
import { hydrateV2Profile, loadCandidateManifestFromDisk } from '../../../../cre/peg-rate-verification/loadV2Config';
import { ACTIVITY_SCHEMA, parseActivityQuery } from '../../../../cre/peg-rate-verification/agentActivity';
import { jsonResponse } from './http';
import { collectV1Activity, buildV1ActivityResponse, requestDeadline, timedOutActivity } from './v1Activity';
import { loadAgentsConfig } from './v1Config';

export const RUNNER = Object.freeze({
  type: 'off-chain-runner',
  creDonRun: false,
  source: 'Base Sepolia v1 vault, TestnetKeeper, AllocatorGuard and Chainlink feeds over public RPCs',
  notice:
    'This is an off-chain runner on the VeriYield server. It reads the live v1 vault and reports on-chain actions for the configured agents. It is not a Chainlink CRE DON run. Agent 3B holds when the live v1 vault is already at its on-chain cap. Trading stays off until VeriYieldBoundedTradingStrategy is deployed and its address is configured.',
});

export const TTL_MS = 60_000;
export const DEADLINE_TTL_MS = 10_000;

function hasDeadline(run) {
  const marked = (values) => Array.isArray(values) && values.some((v) => String(v).includes('SCAN_BUDGET'));
  if (marked(run.errors)) return true;
  return Object.values(run.agents ?? {}).some((agent) =>
    agent && (
      agent.statusReason === 'SCAN_BUDGET' ||
      agent.dailyPnlReason === 'SCAN_BUDGET' ||
      agent.pnl?.dailyPnlReason === 'SCAN_BUDGET' ||
      marked(agent.errors) ||
      marked(agent.logErrors)
    ));
}
export const RUN_TIMEOUT_MS = 15_000;
export const STALE_GRACE_MS = 300_000;

/** Kept for /api/agent-policy, which still snapshots the reviewed v2 CRE config. */
export function v2Config(candidateManifest = loadCandidateManifestFromDisk(process.cwd())) {
  const parsed = configSchema.parse(JSON.parse(JSON.stringify(sepoliaV2Json))).sepoliaV2;
  return hydrateV2Profile(parsed, candidateManifest);
}

export function v1AgentsConfig() {
  return loadAgentsConfig();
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

class DeadlineError extends Error {}

/** Keep stale data, but never let it hide an authorization failure from the timed-out refresh. */
function overlayAuthorizationFailures(run, { cfg, nowMs, snapshot }) {
  if (!snapshot) return null;
  const failed = [
    ['keeper', snapshot.keeperAuthFailed],
    ['rebalancer3b', snapshot.rebalancerAuthFailed],
    ['trading4', Boolean(cfg.tradingStrategy) && snapshot.tradingAuthFailed],
  ].filter(([, value]) => value).map(([key]) => key);
  if (!failed.length) return null;

  const timeout = timedOutActivity({ cfg, nowMs, snapshot });
  const agents = { ...run.agents };
  for (const key of failed) {
    const previous = agents[key] ?? timeout.agents[key];
    const current = timeout.agents[key];
    agents[key] = {
      ...previous,
      status: current.status,
      statusReason: current.statusReason,
      partial: true,
      errors: [...new Set([...(previous.errors ?? []), 'authorization read failed'])],
    };
    if (key === 'keeper' && previous.limits) {
      agents[key].limits = { ...previous.limits, isAllocator: null };
    }
    if (key === 'rebalancer3b' && 'isAllocator' in previous) {
      agents[key].isAllocator = null;
    }
  }
  return {
    ...run,
    agents,
    partial: true,
    errors: [...new Set([...(run.errors ?? []), 'SCAN_BUDGET', 'authorization read failed'])],
  };
}

async function compute({ transport, nowMs, cfg, startedAt, state }) {
  const run = await collectV1Activity({ cfg, transport, nowMs, startedAt, snapshotState: state });
  if (!run.reads.vault && !run.reads.keeper && !run.reads.guard &&
      !run.errors?.includes('SCAN_BUDGET')) throw new Error('every read failed');
  return run;
}

/**
 * The route logic, with the chain, the clock and the cache injectable for tests.
 * One in-memory copy for TTL_MS, one flight at a time, a timeout, and the last good answer
 * (marked stale) for a few minutes if a refresh fails.
 */
export async function activityGet(url, { transport, now = Date.now, state = sharedState(), cfg = v1AgentsConfig(), timeoutMs = null } = {}) {
  const parsed = parseActivityQuery(new URL(url).searchParams);
  if (!parsed.ok) return jsonResponse(400, { ok: false, schema: ACTIVITY_SCHEMA, error: 'bad_request', message: parsed.error });
  const nowMs = now();
  const respond = (run, stale) => jsonResponse(200, buildV1ActivityResponse(run, parsed.query, { nowMs, stale: stale || run.partial === true, runner: RUNNER }));
  if (state.cache && state.cache.expires > nowMs) return respond(state.cache.run, false);
  try {
    if (!state.flight) {
      const deadlineMs = timeoutMs ?? requestDeadline(cfg);
      const runCfg = {
        ...cfg,
        activity: {
          ...cfg.activity,
          requestDeadlineMs: Math.max(0, Math.min(deadlineMs, requestDeadline(cfg)) - Math.min(150, Math.floor(deadlineMs / 10))),
        },
      };
      // Give each flight its own snapshot so a late earlier flight cannot replace it.
      const flightSnapshot = {
        activitySnapshot: null,
      };
      const snapshotBridge = {
        get activitySnapshot() { return flightSnapshot.activitySnapshot; },
        set activitySnapshot(value) {
          flightSnapshot.activitySnapshot = value;
          if (state.latestFlightSnapshot === flightSnapshot) state.activitySnapshot = value;
        },
      };
      state.latestFlightSnapshot = flightSnapshot;
      state.activitySnapshot = null;
      state.flight = withTimeout(
        compute({ transport, nowMs, cfg: runCfg, startedAt: Date.now(), state: snapshotBridge }),
        deadlineMs,
      ).catch((error) => {
        if (error?.message === 'timeout') {
          const deadlineError = new DeadlineError('SCAN_BUDGET');
          deadlineError.snapshot = flightSnapshot.activitySnapshot;
          throw deadlineError;
        }
        throw error;
      }).finally(() => {
        state.flight = null;
      });
    }
    const run = await state.flight;
    state.cache = { expires: nowMs + (hasDeadline(run) ? DEADLINE_TTL_MS : TTL_MS), run };
    return respond(run, false);
  } catch (error) {
    if (state.cache && nowMs - state.cache.expires < STALE_GRACE_MS) {
      if (error instanceof DeadlineError) {
        const overlay = overlayAuthorizationFailures(state.cache.run, { cfg, nowMs, snapshot: error.snapshot ?? null });
        if (overlay) {
          state.cache = { expires: nowMs + DEADLINE_TTL_MS, run: overlay };
          return respond(overlay, true);
        }
      }
      return respond(state.cache.run, true);
    }
    if (error instanceof DeadlineError) {
      const run = timedOutActivity({ cfg, nowMs, snapshot: error.snapshot ?? null });
      state.cache = { expires: nowMs + DEADLINE_TTL_MS, run };
      return respond(run, true);
    }
    return jsonResponse(503, { ok: false, schema: ACTIVITY_SCHEMA, error: 'unavailable', runner: RUNNER });
  }
}
