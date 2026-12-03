import { isSameOrigin } from '../solana-rpc/route';
import { SOLANA_TOKENS } from '../../solana/_lib/tokens';
import {
  catalogPaths,
  depositHistoryPath,
  earnHistoryPath,
  isAllowedReadPath,
  resolveKaminoOrigin,
  userPaths,
} from '../../solana/_lib/kaminoSource';
import {
  earnPositions,
  isAddress,
  latestEarnedUsd,
  lendDepositTargets,
  positionFromHistory,
  selectProducts,
} from '../../solana/_lib/kaminoView';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CATALOG_TTL_MS = 60_000;
const WALLET_TTL_MS = 20_000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 30;
const MAX_IN_FLIGHT = 2;
const MAX_BUCKETS = 500;
const MAX_BODY = 2_000_000;
const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;

function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldKamino) {
    root.__veriyieldKamino = { buckets: new Map(), catalog: null, wallets: new Map() };
  }
  return root.__veriyieldKamino;
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
    },
  });
}

function clientKey(request) {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim() || 'local';
  return 'local';
}

function takeSlot(request) {
  const state = sharedState();
  const now = Date.now();
  const key = clientKey(request);
  let bucket = state.buckets.get(key);
  if (!bucket || now - bucket.start >= WINDOW_MS) bucket = { start: now, count: 0, inFlight: 0 };
  if (bucket.count >= MAX_REQUESTS || bucket.inFlight >= MAX_IN_FLIGHT) return null;
  bucket.count += 1;
  bucket.inFlight += 1;
  state.buckets.delete(key);
  state.buckets.set(key, bucket);
  while (state.buckets.size > MAX_BUCKETS) {
    const oldest = state.buckets.keys().next().value;
    state.buckets.delete(oldest);
  }
  return bucket;
}

function releaseSlot(bucket) {
  if (bucket) bucket.inFlight = Math.max(0, bucket.inFlight - 1);
}

async function readJson(origin, pathname) {
  if (!isAllowedReadPath(pathname)) throw new Error('path');
  const url = new URL(pathname, origin);
  if (url.origin !== origin) throw new Error('origin');
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error('status');
  const text = await response.text();
  if (text.length > MAX_BODY) throw new Error('size');
  return JSON.parse(text);
}

async function loadCatalog(origin) {
  const state = sharedState();
  if (state.catalog && state.catalog.expires > Date.now()) return state.catalog;
  if (!state.catalogFlight) {
    const paths = catalogPaths();
    state.catalogFlight = Promise.all(paths.map((path) => readJson(origin, path)))
      .then(([reserves, vaultStats]) => ({
        expires: Date.now() + CATALOG_TTL_MS,
        reserves: Array.isArray(reserves) ? reserves : [],
        vaultStats: vaultStats && typeof vaultStats === 'object' ? vaultStats : {},
        reservesOk: true,
        vaultsOk: true,
      }))
      .finally(() => {
        state.catalogFlight = null;
      });
  }
  try {
    const catalog = await state.catalogFlight;
    if (catalog.reservesOk && catalog.vaultsOk) state.catalog = catalog;
    return catalog;
  } catch {
    const paths = catalogPaths();
    const [reservesResult, vaultsResult] = await Promise.allSettled(paths.map((path) => readJson(origin, path)));
    if (reservesResult.status === 'rejected' && vaultsResult.status === 'rejected') throw new Error('catalog');
    return {
      expires: 0,
      reserves: reservesResult.status === 'fulfilled' && Array.isArray(reservesResult.value) ? reservesResult.value : [],
      vaultStats: vaultsResult.status === 'fulfilled' && vaultsResult.value && typeof vaultsResult.value === 'object' ? vaultsResult.value : {},
      reservesOk: reservesResult.status === 'fulfilled',
      vaultsOk: vaultsResult.status === 'fulfilled',
    };
  }
}

async function loadWallet(origin, wallet, catalog) {
  const state = sharedState();
  const cached = state.wallets.get(wallet);
  if (cached && cached.expires > Date.now()) return cached.value;
  const [positionsPath, obligationsPath] = userPaths(wallet);
  const [positionsResult, obligationsResult] = await Promise.allSettled([
    readJson(origin, positionsPath),
    readJson(origin, obligationsPath),
  ]);
  let partial = positionsResult.status === 'rejected' || obligationsResult.status === 'rejected';
  const positions = positionsResult.status === 'fulfilled' && Array.isArray(positionsResult.value) ? positionsResult.value : [];
  const obligations = obligationsResult.status === 'fulfilled' && Array.isArray(obligationsResult.value) ? obligationsResult.value : [];
  const reservesByAddress = new Map();
  const vaultStats = catalog?.vaultStats;
  for (const reserve of catalog?.reserves || []) {
    if (isAddress(reserve?.reserve)) reservesByAddress.set(reserve.reserve, reserve);
  }
  const start = Date.now() - HISTORY_WINDOW_MS;
  const found = lendDepositTargets(obligations);
  if (found.truncated) partial = true;
  const lend = [];
  await Promise.all(found.targets.map(async (target) => {
    const path = depositHistoryPath(target.obligation, target.reserve, start);
    if (!path) {
      partial = true;
      return;
    }
    try {
      const history = await readJson(origin, path);
      const row = positionFromHistory(reservesByAddress.get(target.reserve), history);
      if (row) lend.push(row);
      else partial = true;
    } catch {
      partial = true;
    }
  }));
  const earn = positionsResult.status === 'fulfilled' ? earnPositions(positions, vaultStats, SOLANA_TOKENS) : [];
  let earnInterestUsd = null;
  if (earn.length > 0) {
    const path = earnHistoryPath(wallet, start);
    try {
      const history = path ? await readJson(origin, path) : null;
      earnInterestUsd = latestEarnedUsd(history);
      if (earn.length === 1 && earnInterestUsd) earn[0].earnedUsd = earnInterestUsd;
      if (!earnInterestUsd) partial = true;
    } catch {
      partial = true;
    }
  }
  const rows = [...lend, ...earn];
  let positionState = 'empty';
  if (positionsResult.status === 'rejected' && obligationsResult.status === 'rejected') positionState = 'unavailable';
  else if (rows.length > 0) positionState = 'ready';
  const value = { partial, positions: rows, positionState, earnInterestUsd: earn.length > 1 ? earnInterestUsd : null };
  if (!partial) state.wallets.set(wallet, { expires: Date.now() + WALLET_TTL_MS, value });
  return value;
}

export async function GET(request) {
  if (!isSameOrigin(request)) return json(403, { ok: false, error: 'unavailable' });
  const origin = resolveKaminoOrigin(process.env.KAMINO_API_BASE);
  if (!origin) return json(503, { ok: false, error: 'unavailable' });
  const url = new URL(request.url);
  if ([...url.searchParams.keys()].some((key) => key !== 'wallet')) return json(400, { ok: false, error: 'unavailable' });
  const wallet = url.searchParams.get('wallet');
  if (wallet != null && !isAddress(wallet)) return json(400, { ok: false, error: 'unavailable' });
  const slot = takeSlot(request);
  if (!slot) return json(429, { ok: false, error: 'unavailable' });
  try {
    const catalog = await loadCatalog(origin);
    const products = selectProducts(catalog.reserves, catalog.vaultStats, SOLANA_TOKENS);
    let partial = !catalog.reservesOk || !catalog.vaultsOk;
    let positions = [];
    let positionState = 'disconnected';
    let earnInterestUsd = null;
    if (wallet) {
      const walletView = await loadWallet(origin, wallet, catalog);
      positions = walletView.positions;
      positionState = walletView.positionState;
      earnInterestUsd = walletView.earnInterestUsd;
      partial = partial || walletView.partial;
    }
    return json(200, {
      ok: true,
      partial,
      updatedAt: Date.now(),
      products,
      positions,
      positionState,
      earnInterestUsd,
    });
  } catch {
    return json(503, { ok: false, error: 'unavailable' });
  } finally {
    releaseSlot(slot);
  }
}
