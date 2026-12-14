import { RUN_TIMEOUT_MS, RUNNER, collectStatus } from './_lib/status';
import { getCreSimulation } from './_lib/simulation';

// Public, read-only, no secrets. Runs the CRE check code from this server (an off-chain runner, not a CRE DON run).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Never cache upstream fetches (JSON-RPC POSTs or the simulation record) in the Next.js Data Cache, and never treat
// this route as static. Without these, Next 14 kept eth_call answers for a year and served 8-9 day old reads.
export const fetchCache = 'force-no-store';
export const revalidate = 0;
export const maxDuration = 30;

function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldChainlinkStatus) root.__veriyieldChainlinkStatus = { cache: null, flight: null };
  return root.__veriyieldChainlinkStatus;
}

// No CDN, browser or Vercel edge caching: every response is no-store. The server keeps one in-memory copy for at most
// cacheTtlSeconds (it carries its own checkedAt), so public RPCs still see about one run per window.
const NO_STORE_HEADERS = Object.freeze({
  'cache-control': 'no-store, max-age=0',
  'cdn-cache-control': 'no-store',
  'vercel-cdn-cache-control': 'no-store',
});

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE_HEADERS },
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
    return json(200, await withSimulation(state.cache.body));
  }
  try {
    if (!state.flight) {
      state.flight = withTimeout(collectStatus(), RUN_TIMEOUT_MS).finally(() => {
        state.flight = null;
      });
    }
    const body = await state.flight;
    state.cache = { expires: Date.now() + body.cacheTtlSeconds * 1000, body };
    return json(200, await withSimulation(body));
  } catch {
    // Serve the last good answer for a few minutes rather than nothing; it carries its own checkedAt.
    if (state.cache && now - state.cache.expires < 300_000) return json(200, await withSimulation({ ...state.cache.body, stale: true }));
    return json(503, { ok: false, error: 'unavailable', runner: RUNNER });
  }
}
