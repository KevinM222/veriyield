import { SOLANA_TOKENS } from './tokens';
import { MAIN_MARKET } from './kaminoSource';

export const KLEND_PROGRAM_ID = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD';
export const KLEND_STAGING_PROGRAM_ID = 'SLendK7ySfcEzyaFqy93gDnD3RtrpXJcnRwb6zFHJSh';
export const SCOPE_PROGRAM_ID = 'HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ';
export const KAMINO_MAIN_MARKET = MAIN_MARKET;

export const PREVIEW_ACTIONS = Object.freeze(['deposit', 'withdraw', 'borrow', 'repay']);

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const UI_AMOUNT = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const ALLOWED_KEYS = new Set(['wallet', 'action', 'reserve', 'amount']);
const LISTED_MINTS = new Set(SOLANA_TOKENS.map((token) => token.mint));

export function isBase58Address(value) {
  return typeof value === 'string' && BASE58_ADDRESS.test(value);
}

export function listedTokenByMint(mint) {
  return SOLANA_TOKENS.find((token) => token.mint === mint) || null;
}

export function isListedMint(mint) {
  return typeof mint === 'string' && LISTED_MINTS.has(mint);
}

export function isAllowedMarket(market) {
  return market === KAMINO_MAIN_MARKET;
}

export function isAllowedProgram(programId) {
  return programId === KLEND_PROGRAM_ID;
}

export function parsePreviewRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid request' };
  }
  const keys = Object.keys(body);
  if (keys.length !== 4 || keys.some((key) => !ALLOWED_KEYS.has(key))) {
    return { ok: false, error: 'invalid request' };
  }
  const wallet = typeof body.wallet === 'string' ? body.wallet.trim() : '';
  const reserve = typeof body.reserve === 'string' ? body.reserve.trim() : '';
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  const amount = typeof body.amount === 'string' ? body.amount.trim() : '';
  if (!isBase58Address(wallet) || !isBase58Address(reserve)) {
    return { ok: false, error: 'invalid address' };
  }
  if (!PREVIEW_ACTIONS.includes(action)) return { ok: false, error: 'invalid action' };
  if (!amount || amount.length > 32 || !UI_AMOUNT.test(amount) || amount === '0' || /^0\.0+$/.test(amount)) {
    return { ok: false, error: 'invalid amount' };
  }
  return { ok: true, wallet, reserve, action, amount };
}

export function amountToRaw(amount, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  if (typeof amount !== 'string' || !UI_AMOUNT.test(amount)) return null;
  const [whole, frac = ''] = amount.split('.');
  if (frac.length > decimals) return null;
  const raw = BigInt(whole + frac.padEnd(decimals, '0'));
  if (raw <= 0n) return null;
  return raw;
}
