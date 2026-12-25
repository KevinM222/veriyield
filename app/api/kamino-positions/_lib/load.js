// Server-only Kamino Lend obligation reads. klend-sdk stays in this Node module.
// Nothing here signs a transaction or sends one.

import {
  KLEND_PROGRAM_ID,
  KAMINO_MAIN_MARKET,
} from '../../../solana/_lib/kaminoSimulateInput';
import { positionsView } from '../../../solana/_lib/kaminoPositions';
import { SOLANA_TOKENS } from '../../../solana/_lib/tokens';
import { isBusyError, logKaminoFailure } from '../../kamino-log';
import {
  loadKaminoMarket,
  loadUserObligations,
  pickKaminoRpc,
  resetKaminoMarketCache,
} from '../../kamino-market';

const MAX_OBLIGATIONS = 8;
const ROUTE = 'kamino-positions';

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

let loaderOverride = null;

export function setPositionsLoaderForTests(loader) {
  loaderOverride = typeof loader === 'function' ? loader : null;
}

export function resetPositionsCache() {
  resetKaminoMarketCache();
  loaderOverride = null;
}

const POSITIONS_DEADLINE_MS = 18_000;

export async function loadKaminoPositions(wallet, urls) {
  if (loaderOverride) return loaderOverride(wallet, urls);
  const deadline = Date.now() + POSITIONS_DEADLINE_MS;
  let rpc;
  try {
    rpc = await pickKaminoRpc(urls, ROUTE, deadline);
  } catch (error) {
    logKaminoFailure(ROUTE, 'rpc', error);
    if (isBusyError(error)) return { ok: false, status: 429, error: 'busy, try again' };
    return { ok: false, status: 503, error: 'unavailable' };
  }
  if (!rpc) {
    logKaminoFailure(ROUTE, 'rpc', new Error('no rpc'));
    return { ok: false, status: 503, error: 'unavailable' };
  }

  let loadedMarket;
  try {
    loadedMarket = await loadKaminoMarket(rpc, urls.join('|'), ROUTE, deadline);
  } catch (error) {
    logKaminoFailure(ROUTE, 'market', error);
    if (isBusyError(error)) return { ok: false, status: 429, error: 'busy, try again' };
    return { ok: false, status: 503, error: 'unavailable' };
  }
  const market = loadedMarket.market;

  let loadedObligations;
  try {
    loadedObligations = await loadUserObligations(market, wallet, rpc, deadline);
  } catch (error) {
    logKaminoFailure(ROUTE, 'obligation', error);
    if (isBusyError(error)) return { ok: false, status: 429, error: 'busy, try again' };
    return { ok: false, status: 503, error: 'unavailable' };
  }

  const snapshots = [];
  let partial = Boolean(loadedMarket.partial || loadedObligations.partial);
  for (const obligation of loadedObligations.obligations) {
    try {
      const snapshot = snapshotFromObligation(market, obligation);
      if (snapshot) snapshots.push(snapshot);
      else partial = true;
    } catch (error) {
      logKaminoFailure(ROUTE, 'snapshot', error);
      partial = true;
    }
  }
  if (snapshots.length > MAX_OBLIGATIONS) partial = true;
  const view = positionsView(snapshots.slice(0, MAX_OBLIGATIONS));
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
