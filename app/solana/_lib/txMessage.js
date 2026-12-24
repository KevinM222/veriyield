// Versioned transaction assembly. v0 may compress accounts through lookup tables.
// v1 stores resource limits in the message config and cannot use lookup tables.

import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getTransactionMessageComputeUnitLimit,
  getTransactionMessageComputeUnitPrice,
  getTransactionMessageLoadedAccountsDataSizeLimit,
  getTransactionMessagePriorityFeeLamports,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageComputeUnitPrice,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  setTransactionMessagePriorityFeeLamports,
} from '@solana/kit';
import {
  MAX_COMPUTE_UNITS,
  MAX_LOADED_ACCOUNTS_DATA_BYTES,
} from './cuBudget';
import { isLegacyOrV0, isV1, normalizeTxVersion, versionSupportsLookupTables } from './txVersion';

function lookupTableCount(lookupTables) {
  if (!lookupTables || typeof lookupTables !== 'object') return 0;
  return Object.keys(lookupTables).length;
}

export function applyResourceLimits(message, {
  computeUnitLimit,
  loadedAccountsDataSizeLimit,
  microLamportsPerComputeUnit,
  priorityFeeLamports,
} = {}) {
  const version = message.version;
  let next = message;
  if (computeUnitLimit != null) {
    next = setTransactionMessageComputeUnitLimit(computeUnitLimit, next);
  }
  if (isV1(version)) {
    if (loadedAccountsDataSizeLimit != null) {
      next = setTransactionMessageLoadedAccountsDataSizeLimit(loadedAccountsDataSizeLimit, next);
    }
    if (priorityFeeLamports != null) {
      next = setTransactionMessagePriorityFeeLamports(BigInt(priorityFeeLamports), next);
    }
    return next;
  }
  if (isLegacyOrV0(version) && microLamportsPerComputeUnit != null) {
    next = setTransactionMessageComputeUnitPrice(BigInt(microLamportsPerComputeUnit), next);
  }
  return next;
}

export function simulationResourceLimits(version) {
  if (isV1(version)) {
    return {
      computeUnitLimit: MAX_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: MAX_LOADED_ACCOUNTS_DATA_BYTES,
    };
  }
  return { computeUnitLimit: MAX_COMPUTE_UNITS };
}

export function buildVersionedMessage({
  version = 0,
  feePayer,
  instructions = [],
  lookupTables = null,
  lifetime,
  computeUnitLimit,
  loadedAccountsDataSizeLimit,
  microLamportsPerComputeUnit,
  priorityFeeLamports,
} = {}) {
  const normalized = normalizeTxVersion(version);
  if (normalized == null) {
    throw new Error('unsupported transaction version');
  }
  if (!feePayer) throw new Error('fee payer required');
  if (!lifetime?.blockhash || lifetime.lastValidBlockHeight == null) {
    throw new Error('blockhash lifetime required');
  }
  if (lookupTableCount(lookupTables) > 0 && !versionSupportsLookupTables(normalized)) {
    throw new Error('lookup tables require a version-0 message');
  }

  const lifetimeConstraint = {
    blockhash: lifetime.blockhash,
    lastValidBlockHeight: BigInt(lifetime.lastValidBlockHeight),
  };

  let message = pipe(
    createTransactionMessage({ version: normalized }),
    (tx) => setTransactionMessageFeePayer(address(String(feePayer)), tx),
    (tx) => appendTransactionMessageInstructions(instructions, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(lifetimeConstraint, tx),
  );

  if (normalized === 0 && lookupTableCount(lookupTables) > 0) {
    message = compressTransactionMessageUsingAddressLookupTables(message, lookupTables);
  }

  message = applyResourceLimits(message, {
    computeUnitLimit,
    loadedAccountsDataSizeLimit,
    microLamportsPerComputeUnit,
    priorityFeeLamports,
  });

  return message;
}

export function compileVersionedMessage(message) {
  const compiled = compileTransaction(message);
  return {
    transaction: compiled,
    wire: getBase64EncodedWireTransaction(compiled),
  };
}

export function readAppliedBudget(message) {
  const version = message.version;
  return {
    version,
    computeUnitLimit: getTransactionMessageComputeUnitLimit(message) ?? null,
    loadedAccountsDataSizeLimit: getTransactionMessageLoadedAccountsDataSizeLimit(message) ?? null,
    microLamportsPerComputeUnit: isLegacyOrV0(version)
      ? (getTransactionMessageComputeUnitPrice(message) ?? null)
      : null,
    priorityFeeLamports: isV1(version)
      ? (getTransactionMessagePriorityFeeLamports(message) ?? null)
      : null,
    lookupTables: countLookupTables(message),
  };
}

function countLookupTables(message) {
  const tables = new Set();
  for (const instruction of message.instructions || []) {
    for (const account of instruction.accounts || []) {
      if (account?.lookupTableAddress) tables.add(String(account.lookupTableAddress));
    }
  }
  return tables.size;
}
