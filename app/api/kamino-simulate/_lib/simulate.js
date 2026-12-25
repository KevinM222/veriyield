// Server-only Kamino build-and-simulate. klend-sdk stays in this Node module.
// Nothing here signs a transaction or sends one.

import {
  amountToRaw,
  isListedMint,
  listedTokenByMint,
  SCOPE_PROGRAM_ID,
} from '../../../solana/_lib/kaminoSimulateInput';
import { computeUnitLimitForSend } from '../../../solana/_lib/cuBudget';
import { estimatePriorityFeeForVersion } from '../../../solana/_lib/priorityFee';
import { decodeSimulationError, summarizeLogs } from '../../../solana/_lib/txErrors';
import {
  buildVersionedMessage,
  compileVersionedMessage,
  simulationResourceLimits,
} from '../../../solana/_lib/txMessage';
import { buildPreSignReview } from '../../../solana/_lib/txReview';
import { isBusyError, logKaminoFailure } from '../../kamino-log';
import { loadKaminoMarket, pickKaminoRpc, resetKaminoMarketCache, withRpcRetry } from '../../kamino-market';

async function loadKit() {
  return import('@solana/kit');
}

async function loadSdk() {
  const [klend, scope] = await Promise.all([
    import('@kamino-finance/klend-sdk'),
    import('@kamino-finance/scope-sdk'),
  ]);
  return { klend, scope };
}

async function pickRpc(urls) {
  return pickKaminoRpc(urls, 'kamino-simulate');
}

async function loadMarket(rpc, cacheKey) {
  try {
    const loaded = await loadKaminoMarket(rpc, cacheKey, 'kamino-simulate');
    if (!loaded?.market) return null;
    return loaded;
  } catch (error) {
    logKaminoFailure('kamino-simulate', 'market', error);
    if (isBusyError(error)) throw error;
    return null;
  }
}

function reserveFromMarket(market, reserveAddress) {
  for (const reserve of market.getReserves()) {
    if (String(reserve.address) === reserveAddress) return reserve;
  }
  return null;
}

async function scopeRefreshConfig(rpc, reserve) {
  const { scope } = await loadSdk();
  const kit = await loadKit();
  const client = new scope.Scope('mainnet-beta', rpc);
  if (String(client.config.programId) !== SCOPE_PROGRAM_ID) {
    throw new Error('scope');
  }
  const info = reserve?.state?.config?.tokenInfo;
  const addresses = [];
  const keys = [
    info?.scopeConfiguration?.priceFeed,
    info?.pythConfiguration?.price,
    info?.switchboardConfiguration?.priceAggregator,
    info?.switchboardConfiguration?.twapAggregator,
  ];
  for (const key of keys) {
    const text = key ? String(key) : '';
    if (!text || text === '11111111111111111111111111111111' || addresses.includes(text)) continue;
    addresses.push(text);
  }
  if (addresses.length > 0) {
    await withRpcRetry(() => rpc.getMultipleAccounts(addresses.map((address) => kit.address(address)), {
      commitment: 'confirmed',
      encoding: 'base64',
    }).send({ abortSignal: AbortSignal.timeout(8_000) }), Date.now() + 20_000, 'getMultipleAccounts');
  }
  return { scope: client, scopeConfigurations: [] };
}

async function lookupTables(rpc, addresses) {
  const kit = await loadKit();
  const { fetchAllMaybeAddressLookupTable } = await import('@solana-program/address-lookup-table');
  const keys = [];
  for (const item of addresses || []) {
    const key = String(item);
    if (key && !keys.includes(key)) keys.push(key);
  }
  const tables = {};
  if (keys.length === 0) return tables;
  try {
    const rows = await withRpcRetry(() => fetchAllMaybeAddressLookupTable(rpc, keys.map((key) => kit.address(key))), Date.now() + 20_000, 'getMultipleAccounts');
    for (let i = 0; i < keys.length; i += 1) {
      const table = rows[i];
      if (table?.exists && Array.isArray(table.data?.addresses)) tables[keys[i]] = table.data.addresses;
    }
  } catch (error) {
    if (isBusyError(error)) throw error;
    // A missing lookup table is ignored; compile will fail later if the tx is too large.
  }
  return tables;
}

async function compilePreviewTx(rpc, feePayer, instructions, lutAddresses, budget = {}) {
  const latest = await withRpcRetry(() => rpc.getLatestBlockhash({ commitment: 'confirmed' }).send(), Date.now() + 20_000, 'getLatestBlockhash');
  const tables = await lookupTables(rpc, lutAddresses);
  const message = buildVersionedMessage({
    version: 0,
    feePayer,
    instructions,
    lookupTables: tables,
    lifetime: latest.value,
    ...budget,
  });
  return {
    wire: compileVersionedMessage(message).wire,
    lifetime: latest.value,
  };
}

async function simulateWire(rpc, wire) {
  return withRpcRetry(() => rpc.simulateTransaction(wire, {
    encoding: 'base64',
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
  }).send(), Date.now() + 20_000, 'simulateTransaction');
}

function busyFailure() {
  return { ok: false, status: 429, error: 'busy, try again' };
}

function scopePreview(reserve, statusRow) {
  const feed = reserve?.state?.config?.tokenInfo?.scopeConfiguration?.priceFeed || null;
  const spot = statusRow?.spot || null;
  const status = spot?.status || reserve?.getOraclePriceStatus?.()?.oracleStatus || 'unknown';
  return {
    feed: feed && String(feed) !== '11111111111111111111111111111111' ? String(feed) : null,
    program: SCOPE_PROGRAM_ID,
    status,
    fresh: status === 'live',
    timestamp: spot?.timestamp != null ? String(spot.timestamp) : null,
  };
}

async function buildAction({ market, reserveAddress, action, rawAmount, owner, currentLedgerInstant, refresh }) {
  const { klend } = await loadSdk();
  const props = {
    kaminoMarket: market,
    amount: rawAmount.toString(),
    reserveAddress,
    owner,
    obligation: new klend.VanillaObligation(market.programId),
    useV2Ixs: true,
    scopeRefreshConfig: refresh,
    currentLedgerInstant,
    includeAtaIxs: true,
    initUserMetadata: { skipInitialization: false, skipLutCreation: true },
  };
  if (action === 'deposit') return klend.KaminoAction.buildDepositTxns(props);
  if (action === 'withdraw') return klend.KaminoAction.buildWithdrawTxns(props);
  if (action === 'borrow') return klend.KaminoAction.buildBorrowTxns(props);
  return klend.KaminoAction.buildRepayTxns(props);
}

export async function simulateKaminoAction(input, urls) {
  try {
    return await simulateKaminoActionOnce(input, urls);
  } catch (error) {
    logKaminoFailure('kamino-simulate', 'simulate', error);
    if (isBusyError(error)) return busyFailure();
    return { ok: false, status: 503, error: 'unavailable' };
  }
}

async function simulateKaminoActionOnce(input, urls) {
  const rpc = await pickRpc(urls);
  if (!rpc) return { ok: false, status: 503, error: 'unavailable' };

  const loaded = await loadMarket(rpc, urls.join('|'));
  if (!loaded?.market) return { ok: false, status: 503, error: 'unavailable' };
  const market = loaded.market;

  const reserve = reserveFromMarket(market, input.reserve);
  if (!reserve) {
    if (loaded.partial) return { ok: false, status: 503, error: 'unavailable' };
    return { ok: false, status: 400, error: 'reserve not allowed' };
  }

  const mint = String(reserve.getLiquidityMint());
  if (!isListedMint(mint)) return { ok: false, status: 400, error: 'reserve not allowed' };
  const token = listedTokenByMint(mint);
  const rawAmount = amountToRaw(input.amount, token.decimals);
  if (rawAmount == null) return { ok: false, status: 400, error: 'invalid amount' };

  const kit = await loadKit();
  const { klend } = await loadSdk();
  const owner = kit.createNoopSigner(kit.address(input.wallet));
  let currentLedgerInstant;
  let refresh;
  try {
    currentLedgerInstant = await withRpcRetry(() => klend.getCurrentLedgerInstant(rpc, 'confirmed'), Date.now() + 20_000, 'getCurrentLedgerInstant');
    refresh = await scopeRefreshConfig(rpc, reserve);
  } catch (error) {
    if (isBusyError(error)) throw error;
    logKaminoFailure('kamino-simulate', 'refresh', error);
    throw error;
  }

  let action;
  try {
    action = await withRpcRetry(() => buildAction({
      market,
      reserveAddress: kit.address(input.reserve),
      action: input.action,
      rawAmount,
      owner,
      currentLedgerInstant,
      refresh,
    }), Date.now() + 20_000, 'buildAction');
  } catch (error) {
    if (isBusyError(error)) throw error;
    logKaminoFailure('kamino-simulate', 'build', error);
    return { ok: false, status: 503, error: 'could not build preview' };
  }

  const instructions = klend.KaminoAction.actionToIxs(action);
  let compiled;
  try {
    compiled = await compilePreviewTx(
      rpc,
      owner.address,
      instructions,
      action.luts,
      simulationResourceLimits(0),
    );
  } catch (error) {
    if (isBusyError(error)) throw error;
    return { ok: false, status: 503, error: 'preview too large to simulate' };
  }

  let simulation;
  try {
    simulation = await simulateWire(rpc, compiled.wire);
  } catch (error) {
    if (isBusyError(error)) throw error;
    return { ok: false, status: 503, error: 'unavailable' };
  }

  let value = simulation?.value || {};
  let unitsConsumed = unitsFromSimulation(value.unitsConsumed);
  const suggested = unitsConsumed > 0 ? computeUnitLimitForSend(unitsConsumed) : null;
  let recentFees = [];
  try {
    recentFees = await withRpcRetry(() => rpc.getRecentPrioritizationFees().send(), Date.now() + 20_000, 'getRecentPrioritizationFees');
  } catch {
    recentFees = [];
  }
  const priorityFee = estimatePriorityFeeForVersion(0, recentFees, suggested ?? unitsConsumed ?? 0);

  if (value.err == null && suggested) {
    try {
      compiled = await compilePreviewTx(rpc, owner.address, instructions, action.luts, {
        computeUnitLimit: suggested,
        microLamportsPerComputeUnit: priorityFee?.microLamportsPerComputeUnit,
      });
      simulation = await simulateWire(rpc, compiled.wire);
      value = simulation?.value || {};
      unitsConsumed = unitsFromSimulation(value.unitsConsumed) ?? unitsConsumed;
    } catch {
      // Keep the first simulation if the sized rebuild cannot be compiled.
    }
  }

  let scopeStatus = null;
  try {
    const { scope } = await loadSdk();
    const client = new scope.Scope('mainnet-beta', rpc);
    const prices = await withRpcRetry(() => market.getAllScopePricesWithStatus(client), Date.now() + 20_000, 'getMultipleAccounts');
    scopeStatus = prices?.byReserve?.get(reserve.address) || null;
  } catch {
    scopeStatus = null;
  }

  const success = value.err == null;
  const review = buildPreSignReview({
    action: input.action,
    amount: input.amount,
    symbol: token.symbol,
    version: 0,
    simulation: value,
    unitsConsumed,
    suggestedComputeUnitLimit: suggested,
    priorityFee,
    lastValidBlockHeight: compiled.lifetime?.lastValidBlockHeight,
  });
  return {
    ok: true,
    preview: {
      action: input.action,
      reserve: input.reserve,
      mint,
      symbol: token.symbol,
      amount: input.amount,
      success,
      error: success ? null : decodeSimulationError(value.err, value.logs),
      unitsConsumed,
      suggestedComputeUnitLimit: suggested,
      priorityFee,
      scope: scopePreview(reserve, scopeStatus),
      logsSummary: summarizeLogs(value.logs),
      review,
    },
  };
}

function unitsFromSimulation(value) {
  if (typeof value === 'bigint' && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  return null;
}

export function resetSimulateCache() {
  resetKaminoMarketCache();
}
