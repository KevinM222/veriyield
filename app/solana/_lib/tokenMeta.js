import { formatDisplayAmount, shortenAddress } from './format';
import { SOLANA_TOKENS } from './tokens';

// Extra mainnet mints beyond the hand-checked yield list. Names are local constants.
const EXTRA_TOKENS = [
  { symbol: 'BONK', name: 'Bonk', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5 },
  { symbol: 'JTO', name: 'Jito', mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL', decimals: 9 },
  { symbol: 'RAY', name: 'Raydium', mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', decimals: 6 },
  { symbol: 'WIF', name: 'dogwifhat', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', decimals: 6 },
];

export function sanitizeTokenLabel(value, max = 32) {
  const limit = Number.isInteger(max) && max > 0 ? max : 32;
  let text = String(value ?? '');
  text = text.replace(/<[^>]*>/g, '');
  text = text.replace(/[<>&]/g, '');
  text = text.replace(/[\u0000-\u001F\u007F]/g, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return Array.from(text).slice(0, limit).join('');
}

/**
 * Amount text for one held row. A canned token has no raw balance, so this
 * returns an em dash instead of reading a missing field.
 */
export function heldTokenAmountText(token) {
  if (token?.raw == null) return '—';
  if (token.decimals == null) {
    try {
      return `${BigInt(token.raw).toString()} raw`;
    } catch {
      return 'unavailable';
    }
  }
  const text = formatDisplayAmount(token.raw, token.decimals);
  return text == null ? 'unavailable' : text;
}

export function tokenInitials(symbol) {
  const clean = sanitizeTokenLabel(symbol, 8).replace(/[^0-9A-Za-z]/g, '');
  if (!clean) return '?';
  return clean.slice(0, 2).toUpperCase();
}

function chainDecimals(value) {
  return Number.isInteger(value) && value >= 0 && value <= 18 ? value : null;
}

export function knownTokenMap(tokens = SOLANA_TOKENS) {
  const map = new Map();
  for (const token of [...(tokens || []), ...EXTRA_TOKENS]) {
    if (token?.mint) map.set(token.mint, token);
  }
  return map;
}

export function describeHeldToken(mint, chainDecimal, tokens = SOLANA_TOKENS) {
  const known = knownTokenMap(tokens).get(mint);
  if (known) {
    const symbol = sanitizeTokenLabel(known.symbol, 12) || shortenAddress(mint);
    const name = sanitizeTokenLabel(known.name, 32) || 'Token';
    return {
      mint,
      symbol,
      name,
      decimals: chainDecimals(known.decimals) ?? chainDecimals(chainDecimal),
      verified: true,
      initials: tokenInitials(symbol),
    };
  }
  return {
    mint,
    symbol: shortenAddress(mint),
    name: 'Unverified token',
    decimals: chainDecimals(chainDecimal),
    verified: false,
    initials: tokenInitials(typeof mint === 'string' ? mint.slice(0, 2) : ''),
  };
}

export function collectHeldTokens(accountGroups) {
  const totals = new Map();
  const groups = Array.isArray(accountGroups) ? accountGroups : [];
  for (const accounts of groups) {
    if (!Array.isArray(accounts)) continue;
    for (const entry of accounts) {
      const info = entry?.account?.data?.parsed?.info;
      const mint = info?.mint;
      const amountText = info?.tokenAmount?.amount;
      if (typeof mint !== 'string' || amountText == null) continue;
      let amount;
      try {
        amount = BigInt(amountText);
      } catch {
        continue;
      }
      if (amount <= 0n) continue;
      const current = totals.get(mint) || { raw: 0n, decimals: null };
      const decimals = chainDecimals(info?.tokenAmount?.decimals);
      totals.set(mint, {
        raw: current.raw + amount,
        decimals: decimals ?? current.decimals,
      });
    }
  }
  return [...totals.entries()].map(([mint, row]) => ({ mint, raw: row.raw, decimals: row.decimals }));
}

export const BALANCE_STALE_MS = 60_000;
export const FOCUS_REFRESH_MS = 20_000;

export function balanceViewState({
  loading = false,
  failed = false,
  offline = false,
  updatedAt = 0,
  now = 0,
  staleAfterMs = BALANCE_STALE_MS,
} = {}) {
  if (offline) {
    return {
      kind: 'offline',
      message: 'You are offline. Balances will refresh when the connection returns.',
    };
  }
  if (loading) return { kind: 'loading', message: 'Loading balances.' };
  if (failed) {
    return {
      kind: 'error',
      message: 'Balances could not be loaded. Check the connection and try again.',
    };
  }
  const updated = Number(updatedAt);
  const clock = Number(now);
  if (Number.isFinite(updated) && updated > 0 && Number.isFinite(clock) && clock - updated > staleAfterMs) {
    return { kind: 'stale', message: 'Balances may be stale. Refresh to read them again.' };
  }
  return { kind: 'ready', message: '' };
}

export function presentHoldings(rows, limit = 8) {
  const list = Array.isArray(rows) ? rows : [];
  const verified = list.filter((row) => row?.verified);
  const unverified = list.filter((row) => row && !row.verified);
  const cap = Number.isInteger(limit) && limit >= 0 ? limit : 8;
  const shownExtra = unverified.slice(0, cap);
  return {
    rows: [...verified, ...shownExtra],
    hiddenUnverified: Math.max(0, unverified.length - shownExtra.length),
  };
}

export function shouldRefreshOnFocus(lastAt, now, minGapMs = FOCUS_REFRESH_MS) {
  const clock = Number(now);
  const last = Number(lastAt);
  if (!Number.isFinite(clock)) return false;
  if (!Number.isFinite(last) || last <= 0) return true;
  return clock - last >= minGapMs;
}
