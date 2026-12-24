import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../../../solana/_lib/tokens';

export const ALLOWED_METHODS = new Set([
  'getBalance',
  'getTokenAccountsByOwner',
  'getMultipleAccounts',
  'getAccountInfo',
  'getSignaturesForAddress',
]);

const TOKEN_PROGRAM_IDS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/;
const COMMITMENTS = new Set(['processed', 'confirmed', 'finalized']);
const ENCODINGS = new Set(['jsonParsed', 'base64', 'base58']);
const MAX_MULTIPLE_ACCOUNTS = 20;
const MAX_SIGNATURE_LIMIT = 10;

export function isBase58Address(value) {
  return typeof value === 'string' && BASE58_ADDRESS.test(value);
}

function commitmentOk(value) {
  return value === undefined || COMMITMENTS.has(value);
}

function encodingOk(value, allowed = ENCODINGS) {
  return value === undefined || allowed.has(value);
}

function configObject(value, allowedKeys) {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).every((key) => allowedKeys.has(key));
}

function tokenAccountsFilterOk(params) {
  if (!Array.isArray(params) || params.length < 2) return false;
  if (!isBase58Address(params[0])) return false;
  const filter = params[1];
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return false;
  const keys = Object.keys(filter);
  if (keys.length !== 1) return false;
  if (keys[0] === 'programId') {
    if (!TOKEN_PROGRAM_IDS.has(filter.programId)) return false;
  } else if (keys[0] === 'mint') {
    if (!isBase58Address(filter.mint)) return false;
  } else {
    return false;
  }
  if (params.length === 2) return true;
  if (params.length > 3) return false;
  const config = params[2];
  if (!configObject(config, new Set(['encoding', 'commitment', 'dataSlice', 'minContextSlot']))) return false;
  if (!encodingOk(config.encoding, new Set(['jsonParsed', 'base64']))) return false;
  if (!commitmentOk(config.commitment)) return false;
  return true;
}

function getBalanceOk(params) {
  if (!Array.isArray(params) || params.length < 1 || params.length > 2) return false;
  if (!isBase58Address(params[0])) return false;
  if (params.length === 1) return true;
  const config = params[1];
  if (!configObject(config, new Set(['commitment', 'minContextSlot']))) return false;
  return commitmentOk(config.commitment);
}

function getAccountInfoOk(params) {
  if (!Array.isArray(params) || params.length < 1 || params.length > 2) return false;
  if (!isBase58Address(params[0])) return false;
  if (params.length === 1) return true;
  const config = params[1];
  if (!configObject(config, new Set(['encoding', 'commitment', 'dataSlice', 'minContextSlot']))) return false;
  if (!encodingOk(config.encoding)) return false;
  return commitmentOk(config.commitment);
}

function getMultipleAccountsOk(params) {
  if (!Array.isArray(params) || params.length < 1 || params.length > 2) return false;
  const accounts = params[0];
  if (!Array.isArray(accounts) || accounts.length === 0 || accounts.length > MAX_MULTIPLE_ACCOUNTS) return false;
  if (!accounts.every(isBase58Address)) return false;
  if (params.length === 1) return true;
  const config = params[1];
  if (!configObject(config, new Set(['encoding', 'commitment', 'dataSlice', 'minContextSlot']))) return false;
  if (!encodingOk(config.encoding)) return false;
  return commitmentOk(config.commitment);
}

function getSignaturesForAddressOk(params) {
  if (!Array.isArray(params) || params.length < 1 || params.length > 2) return false;
  if (!isBase58Address(params[0])) return false;
  if (params.length === 1) return true;
  const config = params[1];
  if (!configObject(config, new Set(['commitment', 'limit', 'before', 'until', 'minContextSlot']))) return false;
  if (!commitmentOk(config.commitment)) return false;
  if (config.limit !== undefined) {
    if (!Number.isInteger(config.limit) || config.limit < 1 || config.limit > MAX_SIGNATURE_LIMIT) return false;
  }
  if (config.before !== undefined && !(typeof config.before === 'string' && BASE58_SIGNATURE.test(config.before))) {
    return false;
  }
  if (config.until !== undefined && !(typeof config.until === 'string' && BASE58_SIGNATURE.test(config.until))) {
    return false;
  }
  return true;
}

export function paramsAreValid(method, params) {
  if (method === 'getBalance') return getBalanceOk(params);
  if (method === 'getTokenAccountsByOwner') return tokenAccountsFilterOk(params);
  if (method === 'getAccountInfo') return getAccountInfoOk(params);
  if (method === 'getMultipleAccounts') return getMultipleAccountsOk(params);
  if (method === 'getSignaturesForAddress') return getSignaturesForAddressOk(params);
  return false;
}

export function normalizeCall(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.jsonrpc !== '2.0') return null;
  if (typeof value.method !== 'string' || !ALLOWED_METHODS.has(value.method)) return null;
  if (!Object.prototype.hasOwnProperty.call(value, 'id')) return null;
  const { id } = value;
  if (id !== null && typeof id !== 'string' && typeof id !== 'number') return null;
  if (typeof id === 'number' && !Number.isSafeInteger(id)) return null;
  if (typeof id === 'string' && id.length > 128) return null;
  const params = value.params === undefined ? [] : value.params;
  if (!Array.isArray(params) || params.length > 4) return null;
  if (!paramsAreValid(value.method, params)) return null;
  return { jsonrpc: '2.0', id, method: value.method, params };
}
