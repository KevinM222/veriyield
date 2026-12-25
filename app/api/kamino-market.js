// Server-only Kamino market reads. Some RPC providers accept getSlot and then
// reject a full program-account scan, which made both Kamino routes return 503.

import {
  KLEND_PROGRAM_ID,
  isAllowedMarket,
  isAllowedProgram,
  KAMINO_MAIN_MARKET,
} from '../solana/_lib/kaminoSimulateInput';
import { isAddress } from '../solana/_lib/kaminoView';
import {
  catalogPaths,
  isAllowedReadPath,
  resolveKaminoOrigin,
  userPaths,
} from '../solana/_lib/kaminoSource';
import { isRetryableRpcError, logKaminoFailure, retryAfterMs } from './kamino-log';


const SLOT_DURATION_MS = 300;
const MARKET_TTL_MS = 20_000;
const LOAD_TIMEOUT_MS = 20_000;
const ACCOUNT_BATCH = 100;
const MAX_BODY = 2_000_000;
const NULL_PUBKEY = '11111111111111111111111111111111';

function cacheState() {
  const root = globalThis;
  if (!root.__veriyieldKaminoMarket) {
    root.__veriyieldKaminoMarket = { market: null, reserves: null, inflight: null };
  }
  return root.__veriyieldKaminoMarket;
}

export function resetKaminoMarketCache() {
  const state = cacheState();
  state.market = null;
  state.reserves = null;
  state.inflight = null;
}

async function loadKit() {
  return import('@solana/kit');
}

async function loadKlend() {
  return import('@kamino-finance/klend-sdk');
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withRpcRetry(fn, deadline = Date.now() + 20_000, label = 'rpc') {
  let last;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      logKaminoFailure('kamino-rpc', `${label} attempt ${attempt}`, error);
      if (!isRetryableRpcError(error) || attempt === 4) throw error;
      const hinted = retryAfterMs(error);
      const jitter = Math.floor(Math.random() * 200);
      const wait = Math.min(hinted ?? (300 * (2 ** (attempt - 1)) + jitter), 4_000);
      if (Date.now() + wait >= deadline) throw error;
      await sleep(wait);
    }
  }
  throw last;
}

export async function pickKaminoRpc(urls, route, deadline = Date.now() + 20_000) {
  const kit = await loadKit();
  let lastBusy = null;
  for (const url of urls) {
    try {
      const rpc = kit.createSolanaRpc(url);
      await withRpcRetry(() => rpc.getSlot({ commitment: 'confirmed' }).send({ abortSignal: AbortSignal.timeout(8_000) }), deadline, 'getSlot');
      return rpc;
    } catch (error) {
      logKaminoFailure(route, 'rpc-slot', error);
      if (isRetryableRpcError(error)) lastBusy = error;
    }
  }
  if (lastBusy) throw lastBusy;
  return null;
}

async function readJson(pathname) {
  const origin = resolveKaminoOrigin(process.env.KAMINO_API_BASE);
  if (!origin) throw new Error('kamino origin');
  if (!isAllowedReadPath(pathname)) throw new Error('path');
  const url = new URL(pathname, origin);
  if (url.origin !== origin) throw new Error('origin');
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error('kamino read');
  const text = await response.text();
  if (text.length > MAX_BODY) throw new Error('kamino read size');
  return JSON.parse(text);
}

async function readReserveAddresses() {
  const state = cacheState();
  if (state.reserves && state.reserves.expires > Date.now()) return state.reserves.value;
  const rows = await readJson(catalogPaths()[0]);
  const addresses = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (isAddress(row?.reserve) && !addresses.includes(row.reserve)) addresses.push(row.reserve);
  }
  if (addresses.length === 0) throw new Error('reserve catalog empty');
  state.reserves = { expires: Date.now() + 60_000, value: addresses };
  return addresses;
}

async function loadAccounts(rpc, addresses, deadline = Date.now() + 20_000) {
  const loaded = [];
  for (let i = 0; i < addresses.length; i += ACCOUNT_BATCH) {
    const batch = addresses.slice(i, i + ACCOUNT_BATCH);
    const response = await withRpcRetry(() => rpc.getMultipleAccounts(batch, {
      commitment: 'confirmed',
      encoding: 'base64',
    }).send({ abortSignal: AbortSignal.timeout(8_000) }), deadline, 'getMultipleAccounts');
    const values = Array.isArray(response?.value) ? response.value : [];
    for (let j = 0; j < batch.length; j += 1) {
      loaded.push({ address: batch[j], account: values[j] || null });
    }
  }
  return loaded;
}

function hasConfiguredOracle(reserve) {
  const info = reserve?.config?.tokenInfo;
  if (!info) return false;
  const keys = [
    info.pythConfiguration?.price,
    info.switchboardConfiguration?.priceAggregator,
    info.switchboardConfiguration?.twapAggregator,
    info.scopeConfiguration?.priceFeed,
  ];
  return keys.some((key) => key && String(key) !== NULL_PUBKEY);
}

function refreshActiveReserves(market) {
  const active = new Map();
  for (const [address, reserve] of market.reserves) {
    if (reserve?.state?.config?.status === 0) active.set(address, reserve);
  }
  market.reservesActive = active;
}

async function initializeReserves(market, rpc, addresses, route, deadline = Date.now() + 20_000) {
  const klend = await loadKlend();
  const kit = await loadKit();
  const rows = await loadAccounts(rpc, addresses, deadline);
  const decoded = [];
  for (const row of rows) {
    if (!row.account?.data?.[0]) {
      logKaminoFailure(route, 'reserve', new Error('reserve account missing'));
      continue;
    }
    let state = null;
    try {
      state = klend.Reserve.decode(Buffer.from(row.account.data[0], 'base64'));
    } catch (error) {
      logKaminoFailure(route, 'reserve', error);
      continue;
    }
    if (!state) {
      logKaminoFailure(route, 'reserve', new Error('reserve decode'));
      continue;
    }
    decoded.push({ address: kit.address(row.address), state });
  }
  if (decoded.length === 0) throw new Error('reserves missing');
  const oracleRows = await withRpcRetry(() => klend.getTokenOracleData(rpc, decoded), deadline, 'getMultipleAccounts');
  const cdn = await klend.kaminoCdn.getData();
  const rewards = market.state.reserveRewardsMaxAprBps;
  let loaded = 0;
  for (let i = 0; i < decoded.length; i += 1) {
    const { address, state } = decoded[i];
    const oracle = oracleRows[i]?.[1];
    if (!oracle) {
      logKaminoFailure(route, 'reserve', new Error(hasConfiguredOracle(state) ? 'reserve oracle missing' : 'reserve oracle absent'));
      continue;
    }
    const reserve = klend.KaminoReserve.initialize(
      address,
      state,
      oracle,
      rpc,
      SLOT_DURATION_MS,
      rewards,
      cdn,
      undefined,
      market.programId,
    );
    market.reserves.set(address, reserve);
    loaded += 1;
  }
  refreshActiveReserves(market);
  if (loaded === 0) throw new Error('reserves missing');
  return { loaded, expected: addresses.length, partial: loaded !== addresses.length };
}

async function loadKaminoMarketOnce(rpc, route, deadline = Date.now() + 20_000) {
  const klend = await loadKlend();
  const kit = await loadKit();
  const market = await Promise.race([
    withRpcRetry(() => klend.KaminoMarket.load(
      rpc,
      kit.address(KAMINO_MAIN_MARKET),
      SLOT_DURATION_MS,
      kit.address(KLEND_PROGRAM_ID),
      false,
    ), deadline, 'getAccountInfo'),
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT_MS);
    }),
  ]);
  if (!market) throw new Error('market missing');
  if (!isAllowedMarket(String(market.getAddress())) || !isAllowedProgram(String(market.programId))) {
    throw new Error('market mismatch');
  }
  const addresses = await readReserveAddresses();
  const initialized = await initializeReserves(market, rpc, addresses, route, deadline);
  const value = { market, partial: initialized.partial, expires: Date.now() + MARKET_TTL_MS };
  if (!initialized.partial) cacheState().market = value;
  else logKaminoFailure(route, 'reserve', new Error('reserves incomplete'));
  return value;
}

export async function loadKaminoMarket(rpc, _cacheKey, route, deadline = Date.now() + 20_000) {
  const state = cacheState();
  if (state.market && state.market.expires > Date.now() && !state.market.partial) {
    return state.market;
  }
  if (state.inflight) return state.inflight;
  const flight = loadKaminoMarketOnce(rpc, route, deadline).finally(() => {
    if (state.inflight === flight) state.inflight = null;
  });
  state.inflight = flight;
  return flight;
}

async function obligationAddresses(market, wallet) {
  const klend = await loadKlend();
  const kit = await loadKit();
  const owner = kit.address(wallet);
  const marketAddress = market.getAddress();
  const addresses = [];
  const add = async (obligationType) => {
    const address = String(await obligationType.toPda(marketAddress, owner));
    if (!addresses.includes(address)) addresses.push(address);
  };
  await add(new klend.VanillaObligation(market.programId));
  const mints = new Set();
  for (const reserve of market.getReserves()) {
    const mint = String(reserve.getLiquidityMint());
    if (isAddress(mint)) mints.add(mint);
    await add(new klend.LendingObligationFixedRate(reserve.address, market.programId));
  }
  for (const mint of mints) {
    await add(new klend.LendingObligation(kit.address(mint), market.programId));
  }

  let apiPartial = false;
  try {
    const path = userPaths(wallet)[1];
    const rows = await readJson(path);
    for (const row of Array.isArray(rows) ? rows : []) {
      const address = row?.obligationAddress || row?.address || row?.obligation;
      if (isAddress(address) && !addresses.includes(address)) addresses.push(address);
    }
  } catch (error) {
    apiPartial = true;
    logKaminoFailure('kamino-positions', 'obligation-index', error);
  }
  return { addresses, apiPartial };
}

export async function loadUserObligations(market, wallet, rpc, deadline = Date.now() + 20_000) {
  const klend = await loadKlend();
  const kit = await loadKit();
  const { addresses, apiPartial } = await obligationAddresses(market, wallet);
  const rows = await loadAccounts(rpc, addresses, deadline);
  const present = rows.filter((row) => row.account?.data?.[0]).map((row) => kit.address(row.address));
  if (present.length === 0) return { obligations: [], partial: apiPartial };
  const instant = await withRpcRetry(() => klend.getCurrentLedgerInstant(rpc, 'confirmed'), deadline, 'getCurrentLedgerInstant');
  const loaded = await market.getMultipleObligationsByAddress(present, instant);
  return {
    obligations: loaded.filter(Boolean),
    partial: apiPartial,
  };
}

