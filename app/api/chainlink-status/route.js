import { RUN_TIMEOUT_MS, RUNNER, collectStatus } from './_lib/status';
import { getCreSimulation } from './_lib/simulation';

// Public, read-only, no secrets. Runs the CRE check code from this server (an off-chain runner, not a CRE DON run).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldChainlinkStatus) root.__veriyieldChainlinkStatus = { cache: null, flight: null };
  return root.__veriyieldChainlinkStatus;
}

function json(status, body, maxAge) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      // The server also keeps its own copy for the same time, so public RPCs see about one run per window.
      'cache-control': maxAge ? `public, max-age=0, s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 2}` : 'no-store',
    },
  });
}

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// Additive: the latest published `cre workflow simulate` result under its own key (null when none). It has its own
// short cache and timeout, so it can never fail or noticeably slow the live status.
async function withSimulation(body) {
  return { ...body, creSimulation: await getCreSimulation() };
}

export async function GET(request) {
  const url = new URL(request.url);
  if ([...url.searchParams.keys()].length > 0) return json(400, { ok: false, error: 'unavailable', runner: RUNNER });
  const state = sharedState();
  const now = Date.now();
  if (state.cache && state.cache.expires > now) {
    return json(200, await withSimulation(state.cache.body), Math.max(1, Math.ceil((state.cache.expires - now) / 1000)));
  }
  try {
    if (!state.flight) {
      state.flight = withTimeout(collectStatus(), RUN_TIMEOUT_MS).finally(() => {
        state.flight = null;
      });
    }
    const body = await state.flight;
    state.cache = { expires: Date.now() + body.cacheTtlSeconds * 1000, body };
    return json(200, await withSimulation(body), body.cacheTtlSeconds);
  } catch {
    // Serve the last good answer for a few minutes rather than nothing; it carries its own checkedAt.
    if (state.cache && now - state.cache.expires < 300_000) return json(200, await withSimulation({ ...state.cache.body, stale: true }), 15);
    return json(503, { ok: false, error: 'unavailable', runner: RUNNER });
  }
}
