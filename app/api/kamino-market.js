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
} from '../solana/_lib/kaminoSource';
import { logKaminoFailure } from './kamino-log';

const SLOT_DURATION_MS = 300;
const MARKET_TTL_MS = 20_000;
const LOAD_TIMEOUT_MS = 20_000;
const ACCOUNT_BATCH = 100;
const MAX_BODY = 2_000_000;

function cacheState() {
  const root = globalThis;
  if (!root.__veriyieldKaminoMarket) {
    root.__veriyieldKaminoMarket = { market: null, reserves: null };
  }
  return root.__veriyieldKaminoMarket;
}

export function resetKaminoMarketCache() {
  const state = cacheState();
  state.market = null;
  state.reserves = null;
}

async function loadKit() {
  return import('@solana/kit');
}

async function loadKlend() {
  return import('@kamino-finance/klend-sdk');
}

export async function pickKaminoRpc(urls, route) {
  const kit = await loadKit();
  for (const url of urls) {
    try {
      const rpc = kit.createSolanaRpc(url);
      await rpc.getSlot({ commitment: 'confirmed' }).send({ abortSignal: AbortSignal.timeout(8_000) });
      return rpc;
    } catch (error) {
      logKaminoFailure(route, 'rpc-slot', error);
    }
  }
  return null;
}

async function readReserveAddresses() {
  const state = cacheState();
  if (state.reserves && state.reserves.expires > Date.now()) return state.reserves.value;
  const origin = resolveKaminoOrigin(process.env.KAMINO_API_BASE);
  if (!origin) throw new Error('kamino origin');
  const pathname = catalogPaths()[0];
  if (!isAllowedReadPath(pathname)) throw new Error('path');
  const url = new URL(pathname, origin);
  if (url.origin !== origin) throw new Error('origin');
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error('reserve catalog');
  const text = await response.text();
  if (text.length > MAX_BODY) throw new Error('reserve catalog size');
  const rows = JSON.parse(text);
  const addresses = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (isAddress(row?.reserve) && !addresses.includes(row.reserve)) addresses.push(row.reserve);
  }
  if (addresses.length === 0) throw new Error('reserve catalog empty');
  state.reserves = { expires: Date.now() + 60_000, value: addresses };
  return addresses;
}

async function loadReserveAccounts(rpc, addresses) {
  const loaded = [];
  for (let i = 0; i < addresses.length; i += ACCOUNT_BATCH) {
    const batch = addresses.slice(i, i + ACCOUNT_BATCH);
    const response = await rpc.getMultipleAccounts(batch, {
      commitment: 'confirmed',
      encoding: 'base64',
    }).send({ abortSignal: AbortSignal.timeout(8_000) });
    const values = Array.isArray(response?.value) ? response.value : [];
    for (let j = 0; j < batch.length; j += 1) {
      const account = values[j];
      if (!account?.data?.[0]) continue;
      loaded.push({ address: batch[j], data: account.data[0] });
    }
  }
  return loaded;
}

export async function loadKaminoMarket(rpc, cacheKey, route) {
  const state = cacheState();
  if (state.market && state.market.expires > Date.now() && state.market.key === cacheKey) {
    return state.market.value;
  }
  const klend = await loadKlend();
  const kit = await loadKit();
  const market = await Promise.race([
    klend.KaminoMarket.load(
      rpc,
      kit.address(KAMINO_MAIN_MARKET),
      SLOT_DURATION_MS,
      kit.address(KLEND_PROGRAM_ID),
      false,
    ),
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT_MS);
    }),
  ]);
  if (!market) throw new Error('market missing');
  if (!isAllowedMarket(String(market.getAddress())) || !isAllowedProgram(String(market.programId))) {
    throw new Error('market mismatch');
  }
  const addresses = await readReserveAddresses();
  const accounts = await loadReserveAccounts(rpc, addresses);
  let loaded = 0;
  for (const account of accounts) {
    try {
      const decoded = klend.Reserve.decode(Buffer.from(account.data, 'base64'));
      if (!decoded) continue;
      await market.reloadSingleReserve(kit.address(account.address), decoded);
      loaded += 1;
    } catch (error) {
      logKaminoFailure(route, 'reserve', error);
    }
  }
  if (loaded === 0) throw new Error('reserves missing');
  state.market = { key: cacheKey, expires: Date.now() + MARKET_TTL_MS, value: market };
  return market;
}

export async function loadVanillaObligation(market, wallet) {
  const klend = await loadKlend();
  const kit = await loadKit();
  return market.getObligationByWallet(
    kit.address(wallet),
    new klend.VanillaObligation(market.programId),
  );
}
