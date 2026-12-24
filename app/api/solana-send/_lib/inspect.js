// Decode and policy-check an already-signed transaction before relay.
// This module never signs and never sends.

import {
  createSolanaRpc,
  decompileTransactionMessage,
  fetchAddressesForLookupTables,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  isSendableTransaction,
  verifySignature,
} from '@solana/kit';
import { findAssociatedTokenPda } from '@solana-program/token';
import { KLEND_PROGRAM_ID, SCOPE_PROGRAM_ID, isBase58Address } from '../../../solana/_lib/kaminoSimulateInput';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../../../solana/_lib/tokens';
import { readRpcUrls } from '../../solana-rpc/_lib/selector.js';

export const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111';
export const COMPUTE_BUDGET_PROGRAM_ID = 'ComputeBudget111111111111111111111111111111';
export const ASSOCIATED_TOKEN_PROGRAM_ID = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';

// Official IDs, checked against Solana docs, SPL, and Kamino program-address pages.
// Farms is a klend CPI target on the current Kamino build path, not an outer program id.
export const SEND_PROGRAM_ALLOWLIST = Object.freeze([
  KLEND_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  SCOPE_PROGRAM_ID,
]);

// Allowed helper instructions, from the Kamino simulate build path:
// ComputeBudget: SetComputeUnitLimit / SetComputeUnitPrice (klend buildComputeBudgetIx and tx sizing).
// ATA: Create / CreateIdempotent for the connected wallet (includeAtaIxs).
// Scope: refreshPriceList, plus the other Scope refresh discriminators.
// System: Transfer only to the fee payer's own wSOL ATA (updateWSOLAccount).
// Token / Token-2022: SyncNative and CloseAccount to the fee payer (wSOL wrap/unwrap).
export const SCOPE_REFRESH_DISCRIMINATORS = Object.freeze([
  Uint8Array.from([83, 186, 207, 131, 203, 254, 198, 130]), // refreshPriceList
  Uint8Array.from([97, 9, 20, 115, 72, 255, 4, 140]), // refreshChainlinkPrice
  Uint8Array.from([122, 47, 177, 133, 177, 35, 93, 118]), // refreshPythLazerPrice
]);

const ALLOWED_PROGRAMS = new Set(SEND_PROGRAM_ALLOWLIST);
const MAX_COMPUTE_UNITS = 1_400_000;
const DEFAULT_COMPUTE_UNITS_PER_IX = 200_000;
const MAX_PRIORITY_FEE_MICROLAMPORTS = 1_000_000n;
const MAX_PRIORITY_FEE_LAMPORTS = 1_400_000n;
const GENERIC_REJECT = 'invalid request';
const COMPUTE_UNIT_LIMIT_TAG = 2;
const COMPUTE_UNIT_PRICE_TAG = 3;
const SYSTEM_TRANSFER_TAG = 2;
const ATA_CREATE_TAG = 0;
const ATA_CREATE_IDEMPOTENT_TAG = 1;
const TOKEN_CLOSE_ACCOUNT_TAG = 9;
const TOKEN_SYNC_NATIVE_TAG = 17;

function reject() {
  return { ok: false, error: GENERIC_REJECT };
}

function asBigInt(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0) {
    return BigInt(value);
  }
  return null;
}

function readU32LE(bytes, offset) {
  if (!bytes || bytes.length < offset + 4) return null;
  return bytes[offset]
    | (bytes[offset + 1] << 8)
    | (bytes[offset + 2] << 16)
    | (bytes[offset + 3] << 24);
}

function readU64LE(bytes, offset) {
  if (!bytes || bytes.length < offset + 8) return null;
  let value = 0n;
  for (let i = 7; i >= 0; i -= 1) {
    value = (value << 8n) + BigInt(bytes[offset + i]);
  }
  return value;
}

function instructionData(instruction) {
  const data = instruction?.data;
  if (!data) return new Uint8Array();
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

function accountAddress(account) {
  if (!account) return '';
  if (typeof account === 'string') return account;
  return String(account.address || '');
}

function bytesEqual(left, right) {
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function lookupAddresses(compiled) {
  const lookups = Array.isArray(compiled?.addressTableLookups) ? compiled.addressTableLookups : [];
  return lookups
    .map((entry) => String(entry?.lookupTableAddress || ''))
    .filter(Boolean);
}

async function defaultResolveLookupTables(addresses) {
  if (!addresses.length) return {};
  for (const url of readRpcUrls()) {
    try {
      const rpc = createSolanaRpc(url);
      return await fetchAddressesForLookupTables(addresses, rpc, {
        abortSignal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Try the next configured read RPC. Do not include the host in the error.
    }
  }
  return null;
}

function loadedAccountKeys(compiled, addressesByLookupTableAddress) {
  const keys = [...(compiled.staticAccounts || [])].map((item) => String(item));
  const lookups = Array.isArray(compiled.addressTableLookups) ? compiled.addressTableLookups : [];
  const writable = [];
  const readonly = [];
  for (const lookup of lookups) {
    const table = addressesByLookupTableAddress?.[lookup.lookupTableAddress]
      || addressesByLookupTableAddress?.[String(lookup.lookupTableAddress)];
    if (!Array.isArray(table)) return null;
    for (const index of lookup.writableIndexes || lookup.writableIndices || []) {
      if (table[index] == null) return null;
      writable.push(String(table[index]));
    }
    for (const index of lookup.readonlyIndexes || lookup.readonlyIndices || []) {
      if (table[index] == null) return null;
      readonly.push(String(table[index]));
    }
  }
  return keys.concat(writable, readonly);
}

function budgetFromInstructions(instructions) {
  let computeUnitLimit = null;
  let computeUnitPrice = 0n;
  let sawLimit = false;
  let sawPrice = false;
  for (const instruction of instructions || []) {
    if (String(instruction?.programAddress) !== COMPUTE_BUDGET_PROGRAM_ID) continue;
    const data = instructionData(instruction);
    if (data.length === 0) return null;
    const tag = data[0];
    if (tag === COMPUTE_UNIT_LIMIT_TAG) {
      if (sawLimit) return null;
      const units = readU32LE(data, 1);
      if (units == null) return null;
      computeUnitLimit = units >>> 0;
      sawLimit = true;
    } else if (tag === COMPUTE_UNIT_PRICE_TAG) {
      if (sawPrice) return null;
      const price = readU64LE(data, 1);
      if (price == null) return null;
      computeUnitPrice = price;
      sawPrice = true;
    } else {
      return null;
    }
  }
  return { computeUnitLimit, computeUnitPrice, sawLimit, sawPrice };
}

function defaultComputeUnitLimit(instructions) {
  const nonBudget = (instructions || []).filter(
    (instruction) => String(instruction?.programAddress) !== COMPUTE_BUDGET_PROGRAM_ID,
  ).length;
  const counted = Math.max(1, nonBudget);
  return Math.min(MAX_COMPUTE_UNITS, counted * DEFAULT_COMPUTE_UNITS_PER_IX);
}

function budgetFromV1(message) {
  const config = message?.config || {};
  const limit = asBigInt(config.computeUnitLimit);
  const fee = asBigInt(config.priorityFeeLamports);
  return {
    computeUnitLimit: limit == null ? null : Number(limit),
    priorityFeeLamports: fee ?? 0n,
    sawLimit: limit != null,
  };
}

function budgetIsSane({ version, instructions, message }) {
  if (version === 1) {
    const budget = budgetFromV1(message);
    const limit = budget.sawLimit ? budget.computeUnitLimit : defaultComputeUnitLimit(instructions);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_COMPUTE_UNITS) return false;
    if (budget.priorityFeeLamports < 0n || budget.priorityFeeLamports > MAX_PRIORITY_FEE_LAMPORTS) {
      return false;
    }
    return budgetFromInstructions(instructions) != null;
  }
  const budget = budgetFromInstructions(instructions);
  if (!budget) return false;
  const limit = budget.sawLimit ? budget.computeUnitLimit : defaultComputeUnitLimit(instructions);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_COMPUTE_UNITS) return false;
  if (budget.computeUnitPrice < 0n || budget.computeUnitPrice > MAX_PRIORITY_FEE_MICROLAMPORTS) {
    return false;
  }
  return true;
}

async function feePayerSignatureValid(transaction, feePayer) {
  const signature = transaction?.signatures?.[feePayer];
  if (!signature) return false;
  try {
    const key = await getPublicKeyFromAddress(feePayer);
    return await verifySignature(key, signature, transaction.messageBytes);
  } catch {
    return false;
  }
}

async function feePayerWsolAta(wallet) {
  const [ata] = await findAssociatedTokenPda({
    owner: wallet,
    mint: WRAPPED_SOL_MINT,
    tokenProgram: TOKEN_PROGRAM_ID,
  });
  return String(ata);
}

function scopeRefreshAllowed(data) {
  return SCOPE_REFRESH_DISCRIMINATORS.some((discriminator) => (
    data.length >= discriminator.length && bytesEqual(data.subarray(0, discriminator.length), discriminator)
  ));
}

async function helperInstructionsAllowed(instructions, expectedWallet) {
  let sawKlend = false;
  const wsolAta = await feePayerWsolAta(expectedWallet);
  for (const instruction of instructions || []) {
    const programId = String(instruction?.programAddress || '');
    const data = instructionData(instruction);
    const accounts = Array.isArray(instruction?.accounts) ? instruction.accounts : [];
    if (programId === KLEND_PROGRAM_ID) {
      sawKlend = true;
      continue;
    }
    if (programId === COMPUTE_BUDGET_PROGRAM_ID) {
      continue;
    }
    if (programId === ASSOCIATED_TOKEN_PROGRAM_ID) {
      const tag = data.length === 0 ? ATA_CREATE_TAG : data[0];
      if (tag !== ATA_CREATE_TAG && tag !== ATA_CREATE_IDEMPOTENT_TAG) return false;
      if (accountAddress(accounts[0]) !== expectedWallet) return false;
      if (accountAddress(accounts[2]) !== expectedWallet) return false;
      continue;
    }
    if (programId === SCOPE_PROGRAM_ID) {
      if (!scopeRefreshAllowed(data)) return false;
      continue;
    }
    if (programId === SYSTEM_PROGRAM_ID) {
      if (data.length < 12 || readU32LE(data, 0) !== SYSTEM_TRANSFER_TAG) return false;
      if (accountAddress(accounts[0]) !== expectedWallet) return false;
      if (accountAddress(accounts[1]) !== wsolAta) return false;
      continue;
    }
    if (programId === TOKEN_PROGRAM_ID || programId === TOKEN_2022_PROGRAM_ID) {
      if (data.length < 1) return false;
      if (data[0] === TOKEN_SYNC_NATIVE_TAG) {
        if (accountAddress(accounts[0]) !== wsolAta) return false;
        continue;
      }
      if (data[0] === TOKEN_CLOSE_ACCOUNT_TAG) {
        if (accountAddress(accounts[1]) !== expectedWallet) return false;
        if (accountAddress(accounts[2]) !== expectedWallet) return false;
        continue;
      }
      return false;
    }
    return false;
  }
  return sawKlend;
}

export async function inspectSignedTransaction(wire, {
  expectedWallet,
  resolveLookupTables = defaultResolveLookupTables,
} = {}) {
  if (!isBase58Address(expectedWallet)) return reject();

  let transaction;
  let compiled;
  try {
    const bytes = getBase64Encoder().encode(wire);
    transaction = getTransactionDecoder().decode(bytes);
    compiled = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
  } catch {
    return reject();
  }

  if (!isSendableTransaction(transaction)) return reject();

  const staticAccounts = Array.isArray(compiled.staticAccounts) ? compiled.staticAccounts : [];
  const feePayer = staticAccounts[0] ? String(staticAccounts[0]) : '';
  const signerCount = Number(compiled.header?.numSignerAccounts || 0);
  if (!feePayer || signerCount < 1) return reject();
  if (!(await feePayerSignatureValid(transaction, feePayer))) return reject();
  if (String(expectedWallet) !== feePayer) return reject();

  const tables = lookupAddresses(compiled);
  let addressesByLookupTableAddress = {};
  if (tables.length > 0) {
    try {
      addressesByLookupTableAddress = await resolveLookupTables(tables);
    } catch {
      return reject();
    }
    if (!addressesByLookupTableAddress) return reject();
  }

  const accountKeys = loadedAccountKeys(compiled, addressesByLookupTableAddress);
  if (!accountKeys) return reject();

  let message;
  try {
    message = decompileTransactionMessage(compiled, {
      addressesByLookupTableAddress,
      lastValidBlockHeight: 0n,
    });
  } catch {
    return reject();
  }

  const instructions = Array.isArray(message.instructions) ? message.instructions : [];
  if (instructions.length === 0) return reject();

  const compiledIndexes = Array.isArray(compiled.instructions)
    ? compiled.instructions.map((instruction) => instruction.programAddressIndex)
    : Array.isArray(compiled.instructionHeaders)
      ? compiled.instructionHeaders.map((header) => header.programAccountIndex)
      : [];
  if (compiledIndexes.length === 0) return reject();
  for (const index of compiledIndexes) {
    const programId = accountKeys[index];
    if (!programId || !ALLOWED_PROGRAMS.has(programId)) return reject();
  }
  for (const instruction of instructions) {
    const programId = String(instruction?.programAddress || '');
    if (!programId || !ALLOWED_PROGRAMS.has(programId)) return reject();
  }

  if (!budgetIsSane({
    version: compiled.version,
    instructions,
    message,
  })) {
    return reject();
  }

  try {
    if (!(await helperInstructionsAllowed(instructions, String(expectedWallet)))) return reject();
  } catch {
    return reject();
  }

  return { ok: true, feePayer };
}
