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
import { logKaminoFailure } from '../../kamino-log';
import { loadKaminoMarket, pickKaminoRpc, resetKaminoMarketCache } from '../../kamino-market';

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
    if (!loaded?.market || loaded.partial) return null;
    return loaded.market;
  } catch (error) {
    logKaminoFailure('kamino-simulate', 'market', error);
    return null;
  }
}

function reserveFromMarket(market, reserveAddress) {
  for (const reserve of market.getReserves()) {
    if (String(reserve.address) === reserveAddress) return reserve;
  }
  return null;
}

async function scopeRefreshConfig(rpc) {
  const { scope } = await loadSdk();
  const client = new scope.Scope('mainnet-beta', rpc);
  if (String(client.config.programId) !== SCOPE_PROGRAM_ID) {
    throw new Error('scope');
  }
  return {
    scope: client,
    scopeConfigurations: await client.getAllConfigurations(),
  };
}

async function lookupTables(rpc, addresses) {
  const kit = await loadKit();
  const { fetchMaybeAddressLookupTable } = await import('@solana-program/address-lookup-table');
  const tables = {};
  for (const item of addresses || []) {
    const key = String(item);
    if (!key || tables[key]) continue;
    try {
      const table = await fetchMaybeAddressLookupTable(rpc, kit.address(key));
      if (table?.exists && Array.isArray(table.data?.addresses)) tables[key] = table.data.addresses;
    } catch {
      // A missing lookup table is ignored; compile will fail later if the tx is too large.
    }
  }
  return tables;
}

async function compilePreviewTx(rpc, feePayer, instructions, lutAddresses, budget = {}) {
  const latest = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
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
  return rpc.simulateTransaction(wire, {
    encoding: 'base64',
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
  }).send();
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
  const rpc = await pickRpc(urls);
  if (!rpc) return { ok: false, status: 503, error: 'unavailable' };

  const market = await loadMarket(rpc, urls.join('|'));
  if (!market) return { ok: false, status: 503, error: 'unavailable' };

  const reserve = reserveFromMarket(market, input.reserve);
  if (!reserve) return { ok: false, status: 400, error: 'reserve not allowed' };

  const mint = String(reserve.getLiquidityMint());
  if (!isListedMint(mint)) return { ok: false, status: 400, error: 'reserve not allowed' };
  const token = listedTokenByMint(mint);
  const rawAmount = amountToRaw(input.amount, token.decimals);
  if (rawAmount == null) return { ok: false, status: 400, error: 'invalid amount' };

  const kit = await loadKit();
  const { klend } = await loadSdk();
  const owner = kit.createNoopSigner(kit.address(input.wallet));
  const currentLedgerInstant = await klend.getCurrentLedgerInstant(rpc, 'confirmed');
  const refresh = await scopeRefreshConfig(rpc);

  let action;
  try {
    action = await buildAction({
      market,
      reserveAddress: kit.address(input.reserve),
      action: input.action,
      rawAmount,
      owner,
      currentLedgerInstant,
      refresh,
    });
  } catch {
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
  } catch {
    return { ok: false, status: 503, error: 'preview too large to simulate' };
  }

  let simulation;
  try {
    simulation = await simulateWire(rpc, compiled.wire);
  } catch {
    return { ok: false, status: 503, error: 'unavailable' };
  }

  let value = simulation?.value || {};
  let unitsConsumed = unitsFromSimulation(value.unitsConsumed);
  const suggested = unitsConsumed > 0 ? computeUnitLimitForSend(unitsConsumed) : null;
  let recentFees = [];
  try {
    recentFees = await rpc.getRecentPrioritizationFees().send();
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
    const prices = await market.getAllScopePricesWithStatus(client);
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
