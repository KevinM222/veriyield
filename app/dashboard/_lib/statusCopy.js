import { parseUnits } from 'viem';

export const LOADING_MARK = '…';
export const UNAVAILABLE_LABEL = 'Unavailable';

export const EMPTY_DEPOSIT_TOKENS = 'This wallet holds none of the listed deposit tokens on this network.';
export const SOME_BALANCES_UNAVAILABLE = 'Some balances are unavailable.';
export const CONNECT_WALLET_BALANCES = 'Connect a wallet to see token balances.';

export const WALLET_REJECTED = 'Cancelled in your wallet. Nothing was sent.';
export const WALLET_FUNDS = 'This wallet does not have enough funds for this transaction.';
export const WALLET_RPC = 'The network request failed. Try again.';
export const WALLET_FAILED = 'The transaction could not be completed.';
export const WALLET_CHAIN_MISMATCH = 'Switch back to Base Sepolia and the same account, then retry.';
export const WALLET_BAD_AMOUNT_DEPOSIT = 'Deposit at least 0.000002 USDC while the share price is below 1.';
export const WALLET_BAD_AMOUNT_REDEEM = 'Redeem your full share balance, or a larger share amount.';
export const WALLET_BAD_AMOUNT = 'The vault rejected this amount because of rounding (BadAmount). Withdraw a little less, raise max loss up to 100 bps, or redeem all shares. 10000 bps is not allowed.';
export const WALLET_TOO_MUCH_LOSS = 'The vault rejected this withdrawal because the shortfall is above max loss (TooMuchLoss). A 0 bps withdraw can be 1 wei short at Aave. Redeem all at the default 10 bps completes. 10000 bps is not allowed.';
export const WALLET_PAUSED = 'The vault is paused, so this action is unavailable.';
export const WALLET_CHAIN_NOT_ADDED = "Your wallet doesn't have Base Sepolia yet (chain id 84532).";
export const WALLET_SWITCH_NOT_APPROVED = "Your wallet didn't approve Base Sepolia. Turn on testnets in your wallet and reconnect, or choose another wallet.";

const REJECTED = /user rejected|user denied|denied transaction|action_rejected|userrejected|\b4001\b/i;
const UNRECOGNIZED_CHAIN = /unrecognized chain/i;
const ADD_CHAIN_FAILED = /wallet_addethereumchain|missing or invalid\. request\(\)/i;
const FUNDS = /insufficient funds|exceeds the balance of the account/i;
const RPC = /http request failed|failed to fetch|network error|timed out|timeout|econnrefused|rate limit|too many requests|rpc request failed|\b429\b|\b503\b/i;
const CHAIN_MISMATCH = /ConnectorChainMismatchError|ChainMismatchError|chain mismatch|connector account not found|ConnectorAccountNotFoundError/i;
const BAD_AMOUNT = /BadAmount/i;
const TOO_MUCH_LOSS = /TooMuchLoss/i;
const PAUSED = /EnforcedPause|ExpectedPause|Pausable|\bpaused?\b/i;

function isReadyBalance(entry) {
  return Boolean(
    entry
    && entry.ok === true
    && typeof entry.raw === 'bigint'
    && entry.display != null
    && entry.display !== '',
  );
}

/**
 * What may replace a zero native headline. A priced holding uses the USD
 * total. USDC text is the fallback when that holding has no price yet.
 * An empty wallet passes neither, so the headline stays "0 ETH" / "0 POL".
 */
export function portfolioHeadlineChoices({ nativeIsZero = false, totalUsd = '', usdcText = '', heldPriced = false } = {}) {
  if (!nativeIsZero) return { totalUsd: '', usdcText: '' };
  if (heldPriced && totalUsd) return { totalUsd, usdcText: '' };
  if (usdcText) return { totalUsd: '', usdcText };
  return { totalUsd: '', usdcText: '' };
}

export function portfolioHeadline({ connected, loading, entry, symbol, totalUsd, usdcText }) {
  if (!connected) return 'Connect wallet';
  if (loading) return LOADING_MARK;
  if (!isReadyBalance(entry)) return UNAVAILABLE_LABEL;
  if (entry.raw === 0n && totalUsd) return totalUsd;
  if (entry.raw === 0n && usdcText) return usdcText;
  return symbol ? `${entry.display} ${symbol}` : entry.display;
}

/**
 * Rows under the headline. A zero native amount stays visible when the
 * headline is a USD or USDC total. The token used as that headline is not
 * repeated.
 */
export function portfolioVisibleHoldings({ nativeLine = '', headline = '', held = [] } = {}) {
  const showNative = Boolean(nativeLine && headline !== nativeLine);
  const tokens = (held || []).filter((token) => `${token.display} ${token.symbol}` !== headline);
  return { showNative, tokens };
}

/**
 * The line under the headline is the native balance's USD value.
 * Hide it when that balance is zero, so $0.00 is not shown under a USDC
 * amount or a portfolio total.
 */
export function showNativeNotional({ connected = false, supported = false, quoteLive = false, nativeIsZero = false } = {}) {
  return Boolean(connected && supported && quoteLive && !nativeIsZero);
}

export function availableAmountText({ connected, loading, entry }) {
  if (!connected) return '—';
  if (loading) return LOADING_MARK;
  if (!isReadyBalance(entry)) return UNAVAILABLE_LABEL;
  return entry.display;
}

export function optionBalanceText({ connected, loading, entry }) {
  if (!connected) return '';
  if (loading) return LOADING_MARK;
  if (!isReadyBalance(entry)) return UNAVAILABLE_LABEL;
  return entry.display;
}

export function portfolioStatusLine({ connected, blockedLabel, loading, balanceOk }) {
  if (!connected) return 'Wallet not connected';
  if (blockedLabel) return blockedLabel;
  if (loading) return 'Loading balance…';
  if (!balanceOk) return UNAVAILABLE_LABEL;
  return 'Live balance';
}

export function holdingsMessage({ anyFailed = false, heldCount = 0 } = {}) {
  if (anyFailed) return SOME_BALANCES_UNAVAILABLE;
  if (heldCount === 0) return EMPTY_DEPOSIT_TOKENS;
  return '';
}

export function depositTokenHoldCount({ nativeEntry, erc20HeldCount = 0 } = {}) {
  const nativeHeld = Boolean(
    nativeEntry
    && nativeEntry.ok === true
    && typeof nativeEntry.raw === 'bigint'
    && nativeEntry.raw > 0n,
  );
  return erc20HeldCount + (nativeHeld ? 1 : 0);
}

export function activityStatusCopy(isConnected, entryCount = 0) {
  if (!isConnected) return 'Connect a wallet to see your activity.';
  if (!entryCount) return 'No activity yet for this wallet in this session.';
  return '';
}

export function confirmButtonLabel({ connected, loading, blockedMessage }) {
  if (!connected) return 'Connect wallet';
  if (loading && blockedMessage === 'Loading balance…') return 'Loading balance…';
  return 'Confirm';
}

export function confirmButtonName(kind, label) {
  const action = kind === 'withdraw' ? 'withdrawal' : 'deposit';
  if (label === 'Connect wallet') return `Connect a wallet to ${kind}.`;
  if (label === 'Loading balance…') return `Loading balance before you ${kind}.`;
  return `Confirm ${action}`;
}

export function normalizeAmount(value) {
  let normalized = String(value ?? '').trim();
  if (normalized.startsWith('.')) normalized = `0${normalized}`;
  if (normalized.endsWith('.')) normalized = normalized.slice(0, -1);
  return normalized;
}

export function amountShapeError(value) {
  const trimmed = String(value ?? '').trim();
  if (trimmed === '') return 'Enter an amount.';
  if (trimmed.startsWith('-')) return 'Amount must be greater than zero.';
  const normalized = normalizeAmount(trimmed);
  if (!/^\d+(\.\d+)?$/.test(normalized)) return 'Enter a valid amount.';
  if (/^0+(\.0+)?$/.test(normalized)) return 'Amount must be greater than zero.';
  return '';
}

export function actionError({ kind, connected, supported, amount, loading, balance }) {
  if (connected && !supported) return "This network isn't supported.";
  if (!connected) return `Connect a wallet to ${kind}.`;
  const shape = amountShapeError(amount);
  if (shape) return shape;
  if (loading) return 'Loading balance…';
  if (!isReadyBalance(balance)) return 'Balance unavailable.';
  try {
    const raw = parseUnits(normalizeAmount(amount), balance.decimals);
    if (raw <= 0n) return 'Amount must be greater than zero.';
    if (raw > balance.raw) return 'Amount exceeds available balance.';
  } catch {
    return 'Enter a valid amount.';
  }
  return '';
}

function pushErrorPart(parts, value) {
  if (typeof value === 'string' || typeof value === 'number') parts.push(String(value));
}

function isChainNotAddedCode(value) {
  return value === 4902 || value === '4902';
}

// Only the EIP-1193 code field counts. A 4902 that shows up inside a
// message, a larger number, or an amount is a different error.
function hasChainNotAddedCode(error) {
  const seen = new Set();
  let current = error;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (typeof current !== 'object') return false;
    if (seen.has(current)) return false;
    seen.add(current);
    if (isChainNotAddedCode(current.code)) return true;
    current = current.cause;
  }
  return false;
}

export function humanizeWalletError(error, kind) {
  const parts = [];
  const seen = new Set();
  let current = error;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (typeof current === 'string') {
      pushErrorPart(parts, current);
      break;
    }
    if (typeof current !== 'object') break;
    if (seen.has(current)) break;
    seen.add(current);
    pushErrorPart(parts, current.name);
    pushErrorPart(parts, current.shortMessage);
    pushErrorPart(parts, current.message);
    pushErrorPart(parts, current.details);
    pushErrorPart(parts, current.code);
    current = current.cause;
  }
  const blob = parts.join(' ');
  // 4902 is often wrapped in UserRejectedRequestError. Check the code field
  // and the unrecognized-chain phrase before the rejection name.
  if (hasChainNotAddedCode(error) || UNRECOGNIZED_CHAIN.test(blob)) return WALLET_CHAIN_NOT_ADDED;
  if (ADD_CHAIN_FAILED.test(blob)) return WALLET_SWITCH_NOT_APPROVED;
  if (CHAIN_MISMATCH.test(blob)) return WALLET_CHAIN_MISMATCH;
  if (REJECTED.test(blob)) return WALLET_REJECTED;
  if (FUNDS.test(blob)) return WALLET_FUNDS;
  if (TOO_MUCH_LOSS.test(blob)) return WALLET_TOO_MUCH_LOSS;
  if (BAD_AMOUNT.test(blob)) {
    if (kind === 'deposit' || kind === 'approve') return WALLET_BAD_AMOUNT_DEPOSIT;
    if (kind === 'redeem') return WALLET_BAD_AMOUNT_REDEEM;
    return WALLET_BAD_AMOUNT;
  }
  if (PAUSED.test(blob)) return WALLET_PAUSED;
  if (RPC.test(blob)) return WALLET_RPC;
  return WALLET_FAILED;
}

export function bigintReadLabel(entry, {
  queryError = false,
  hasData = false,
  format,
  unit,
  zeroMeansUnavailable = false,
} = {}) {
  if (entry && entry.status === 'success' && typeof entry.result === 'bigint') {
    if (zeroMeansUnavailable && entry.result === 0n) return UNAVAILABLE_LABEL;
    let text = null;
    try {
      text = typeof format === 'function' ? format(entry.result) : null;
    } catch {
      return UNAVAILABLE_LABEL;
    }
    if (text == null || text === '') return UNAVAILABLE_LABEL;
    const rendered = String(text);
    return unit ? `${rendered} ${unit}` : rendered;
  }
  if (entry && entry.status === 'failure') return UNAVAILABLE_LABEL;
  if (queryError || hasData) return UNAVAILABLE_LABEL;
  return LOADING_MARK;
}
