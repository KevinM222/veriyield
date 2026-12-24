// Simulate-first transaction preparation. This module never signs or sends.
// Later Kamino actions can reuse it once signing is approved.

import { computeUnitLimitForSend, suggestedLoadedAccountsDataSize } from './cuBudget';
import { estimatePriorityFeeForVersion } from './priorityFee';
import { decodeSimulationError } from './txErrors';
import {
  buildVersionedMessage,
  compileVersionedMessage,
  readAppliedBudget,
  simulationResourceLimits,
} from './txMessage';
import { buildPreSignReview } from './txReview';
import { isV1 } from './txVersion';

function unitsFromSimulation(value) {
  if (typeof value === 'bigint' && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  return null;
}

async function simulateWire(rpc, wire) {
  const simulation = await rpc.simulateTransaction(wire, {
    encoding: 'base64',
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
  }).send();
  return simulation?.value || simulation || {};
}

export async function prepareSimulatedTransaction({
  rpc,
  feePayer,
  instructions,
  lookupTables = null,
  version = 0,
  recentFees = [],
  action,
  amount,
  symbol,
  signPath = null,
} = {}) {
  if (!rpc) throw new Error('rpc required');
  const latest = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const lifetime = latest?.value || latest;
  if (!lifetime?.blockhash || lifetime.lastValidBlockHeight == null) {
    throw new Error('blockhash unavailable');
  }

  const firstLimits = simulationResourceLimits(version);
  const firstMessage = buildVersionedMessage({
    version,
    feePayer,
    instructions,
    lookupTables,
    lifetime,
    ...firstLimits,
  });
  const firstCompiled = compileVersionedMessage(firstMessage);
  const firstSim = await simulateWire(rpc, firstCompiled.wire);
  const unitsConsumed = unitsFromSimulation(firstSim.unitsConsumed);
  if (firstSim.err != null) {
    return {
      ok: true,
      lifetime,
      review: buildPreSignReview({
        action,
        amount,
        symbol,
        version,
        simulation: firstSim,
        unitsConsumed,
        lastValidBlockHeight: lifetime.lastValidBlockHeight,
        signPath,
      }),
      error: decodeSimulationError(firstSim.err, firstSim.logs),
    };
  }

  const suggested = unitsConsumed > 0 ? computeUnitLimitForSend(unitsConsumed) : firstLimits.computeUnitLimit;
  const loaded = isV1(version)
    ? suggestedLoadedAccountsDataSize(firstSim.loadedAccountsDataSize ?? 0)
    : null;
  const priorityFee = estimatePriorityFeeForVersion(version, recentFees, suggested);

  const sizedMessage = buildVersionedMessage({
    version,
    feePayer,
    instructions,
    lookupTables,
    lifetime,
    computeUnitLimit: suggested,
    loadedAccountsDataSizeLimit: loaded,
    microLamportsPerComputeUnit: priorityFee?.microLamportsPerComputeUnit,
    priorityFeeLamports: priorityFee?.priorityFeeLamports,
  });
  const sizedCompiled = compileVersionedMessage(sizedMessage);
  const secondSim = await simulateWire(rpc, sizedCompiled.wire);
  const review = buildPreSignReview({
    action,
    amount,
    symbol,
    version,
    simulation: secondSim,
    unitsConsumed: unitsFromSimulation(secondSim.unitsConsumed) ?? unitsConsumed,
    suggestedComputeUnitLimit: suggested,
    loadedAccountsDataSizeLimit: loaded,
    priorityFee,
    lastValidBlockHeight: lifetime.lastValidBlockHeight,
    signPath,
  });

  return {
    ok: secondSim.err == null,
    lifetime,
    budget: readAppliedBudget(sizedMessage),
    review,
    error: secondSim.err == null ? null : decodeSimulationError(secondSim.err, secondSim.logs),
  };
}
