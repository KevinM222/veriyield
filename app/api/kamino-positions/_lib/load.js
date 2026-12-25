// Server-only Kamino Lend obligation reads. klend-sdk stays in this Node module.
// Nothing here signs a transaction or sends one.

import {
  KLEND_PROGRAM_ID,
  isAllowedMarket,
  isAllowedProgram,
  KAMINO_MAIN_MARKET,
} from '../../../solana/_lib/kaminoSimulateInput';
import { positionsView } from '../../../solana/_lib/kaminoPositions';
import { SOLANA_TOKENS } from '../../../solana/_lib/tokens';

const SLOT_DURATION_MS = 300;
const MARKET_TTL_MS = 20_000;
const LOAD_TIMEOUT_MS = 20_000;
const MAX_OBLIGATIONS = 8;

function cacheState() {
  const root = globalThis;
  if (!root.__veriyieldKaminoPositions) {
    root.__veriyieldKaminoPositions = { market: null };
  }
  return root.__veriyieldKaminoPositions;
}

async function loadKit() {
  return import('@solana/kit');
}

async function loadSdk() {
  return import('@kamino-finance/klend-sdk');
}

async function pickRpc(urls) {
  const kit = await loadKit();
  for (const url of urls) {
    try {
      const rpc = kit.createSolanaRpc(url);
      await rpc.getSlot({ commitment: 'confirmed' }).send({ abortSignal: AbortSignal.timeout(8_000) });
      return rpc;
    } catch {
      // Try the next configured RPC. Do not include the host in the error.
    }
  }
  return null;
}

async function loadMarket(rpc, cacheKey) {
  const state = cacheState();
  if (state.market && state.market.expires > Date.now() && state.market.key === cacheKey) {
    return state.market.value;
  }
  const klend = await loadSdk();
  const kit = await loadKit();
  const market = await Promise.race([
    klend.KaminoMarket.load(
      rpc,
      kit.address(KAMINO_MAIN_MARKET),
      SLOT_DURATION_MS,
      kit.address(KLEND_PROGRAM_ID),
    ),
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT_MS);
    }),
  ]);
  if (!market) return null;
  if (!isAllowedMarket(String(market.getAddress())) || !isAllowedProgram(String(market.programId))) {
    return null;
  }
  state.market = { key: cacheKey, expires: Date.now() + MARKET_TTL_MS, value: market };
  return market;
}

function decimalNumber(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value?.toNumber === 'function') {
    const number = value.toNumber();
    return Number.isFinite(number) ? number : null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function uiAmount(position) {
  const amount = decimalNumber(position?.amount);
  const factor = decimalNumber(position?.mintFactor);
  if (amount == null || factor == null || factor <= 0) return null;
  return amount / factor;
}

function listedSymbol(mint) {
  const token = SOLANA_TOKENS.find((item) => item.mint === mint);
  return token?.symbol || null;
}

function snapshotPosition(market, position) {
  const mint = position?.mintAddress != null ? String(position.mintAddress) : '';
  const reserveAddress = position?.reserveAddress != null ? String(position.reserveAddress) : '';
  const reserve = reserveAddress && typeof market.getReserveByAddress === 'function'
    ? market.getReserveByAddress(position.reserveAddress)
    : null;
  const symbol = listedSymbol(mint)
    || (reserve && typeof reserve.getTokenSymbol === 'function' ? reserve.getTokenSymbol() : null);
  return {
    mint,
    symbol,
    amount: uiAmount(position),
    usd: decimalNumber(position?.marketValueRefreshed),
  };
}

export function snapshotFromObligation(market, obligation) {
  if (!obligation) return null;
  const stats = obligation.refreshedStats || {};
  const deposits = typeof obligation.getDeposits === 'function'
    ? obligation.getDeposits()
    : [...(obligation.deposits?.values?.() || [])];
  const borrows = typeof obligation.getBorrows === 'function'
    ? obligation.getBorrows()
    : [...(obligation.borrows?.values?.() || [])];
  return {
    address: String(obligation.obligationAddress || ''),
    deposits: deposits.map((row) => snapshotPosition(market, row)),
    borrows: borrows.map((row) => snapshotPosition(market, row)),
    depositedUsd: decimalNumber(stats.userTotalDeposit ?? obligation.getDepositedValue?.()),
    borrowedUsd: decimalNumber(stats.userTotalBorrow ?? obligation.getBorrowedMarketValue?.()),
    netValueUsd: decimalNumber(stats.netAccountValue ?? obligation.getNetAccountValue?.()),
    ltv: decimalNumber(stats.loanToValue ?? obligation.loanToValue?.()),
    borrowLimitUsd: decimalNumber(stats.borrowLimit ?? obligation.getMaxAllowedBorrowValue?.()),
    liquidationLtv: decimalNumber(stats.liquidationLtv ?? obligation.liquidationLtv?.()),
  };
}

async function loadObligations(market, wallet, instant) {
  const kit = await loadKit();
  const owner = kit.address(wallet);
  if (typeof market.getAllUserObligations === 'function') {
    const rows = await market.getAllUserObligations(owner, instant);
    return Array.isArray(rows) ? rows.filter(Boolean) : [];
  }
  const klend = await loadSdk();
  const vanilla = await market.getObligationByWallet(owner, new klend.VanillaObligation(market.programId));
  return vanilla ? [vanilla] : [];
}

let loaderOverride = null;

export function setPositionsLoaderForTests(loader) {
  loaderOverride = typeof loader === 'function' ? loader : null;
}

export function resetPositionsCache() {
  cacheState().market = null;
  loaderOverride = null;
}

export async function loadKaminoPositions(wallet, urls) {
  if (loaderOverride) return loaderOverride(wallet, urls);
  const rpc = await pickRpc(urls);
  if (!rpc) return { ok: false, status: 503, error: 'unavailable' };

  const market = await loadMarket(rpc, urls.join('|'));
  if (!market) return { ok: false, status: 503, error: 'unavailable' };

  const klend = await loadSdk();
  let instant;
  try {
    instant = await klend.getCurrentLedgerInstant(rpc, 'confirmed');
  } catch {
    return { ok: false, status: 503, error: 'unavailable' };
  }

  let obligations;
  try {
    obligations = await loadObligations(market, wallet, instant);
  } catch {
    return { ok: false, status: 503, error: 'unavailable' };
  }

  const truncated = obligations.length > MAX_OBLIGATIONS;
  const snapshots = [];
  let partial = truncated;
  for (const obligation of obligations.slice(0, MAX_OBLIGATIONS)) {
    try {
      const snapshot = snapshotFromObligation(market, obligation);
      if (snapshot) snapshots.push(snapshot);
      else partial = true;
    } catch {
      partial = true;
    }
  }
  const view = positionsView(snapshots);
  return {
    ok: true,
    partial: partial || view.partial,
    positionState: (partial || view.partial) && view.obligations.length === 0
      ? 'degraded'
      : ((partial || view.partial) && view.obligations.length > 0 ? 'degraded' : view.positionState),
    obligations: view.obligations,
    market: KAMINO_MAIN_MARKET,
    program: KLEND_PROGRAM_ID,
  };
}
