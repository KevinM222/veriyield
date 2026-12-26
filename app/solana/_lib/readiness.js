export const SOL_FEE_RESERVE = 10_000_000n;

function item(id, state, label, next) {
  return { id, state, label, next };
}

export function depositReadiness({
  connected = false,
  tokenRaw = null,
  amountRaw = null,
  solRaw = null,
} = {}) {
  const wallet = connected
    ? item('wallet', 'pass', 'Wallet connected', 'Read-only. Nothing is signed.')
    : item('wallet', 'warn', 'Wallet not connected', 'Connect a wallet.');

  let token;
  if (!connected) {
    token = item('token', 'warn', 'Token not checked', 'Connect a wallet.');
  } else if (typeof tokenRaw !== 'bigint') {
    token = item('token', 'warn', 'Token balance unavailable', 'Refresh balances.');
  } else if (tokenRaw <= 0n) {
    token = item('token', 'warn', 'No balance of this token', 'Add this token to the wallet.');
  } else {
    token = item('token', 'pass', 'Wallet holds this token', 'Balance is shown above.');
  }

  let amount;
  if (!connected) {
    amount = item('amount', 'warn', 'Amount not checked', 'Connect a wallet.');
  } else if (typeof tokenRaw !== 'bigint') {
    amount = item('amount', 'warn', 'Amount not checked', 'Refresh balances.');
  } else if (typeof amountRaw !== 'bigint') {
    amount = item('amount', 'warn', 'Enter an amount', 'Enter an amount.');
  } else if (amountRaw > tokenRaw) {
    amount = item('amount', 'warn', 'Amount is above the balance', 'Lower the amount or tap Max.');
  } else {
    amount = item('amount', 'pass', 'Amount fits the balance', 'Within wallet balance.');
  }

  let sol;
  if (!connected) {
    sol = item('sol', 'warn', 'SOL fee reserve not checked', 'Connect a wallet.');
  } else if (typeof solRaw !== 'bigint') {
    sol = item('sol', 'warn', 'SOL balance unavailable', 'Refresh balances.');
  } else if (solRaw < SOL_FEE_RESERVE) {
    sol = item('sol', 'warn', 'SOL is below 0.01', 'Keep at least 0.01 SOL.');
  } else {
    sol = item('sol', 'pass', 'SOL fee reserve is covered', 'At least 0.01 SOL.');
  }

  return [wallet, token, amount, sol];
}

export const KAMINO_FRESH_MS = 120_000;

export function planReadiness({
  mode = 'deposit',
  connected = false,
  tokenRaw = null,
  amountRaw = null,
  solRaw = null,
  kaminoUpdatedAt = 0,
  now = 0,
  priceText = null,
  verified = false,
} = {}) {
  const base = depositReadiness({ connected, tokenRaw, amountRaw, solRaw }).map((row) => {
    if (mode !== 'withdraw') return row;
    if (row.id === 'token') {
      if (!connected) return { ...row, next: 'Connect a wallet.' };
      if (typeof tokenRaw !== 'bigint') return { ...row, label: 'Kamino position unavailable', next: 'Refresh Kamino.' };
      if (tokenRaw <= 0n) return { ...row, label: 'No Kamino position.', next: 'Nothing to withdraw.' };
      return { ...row, label: 'Kamino position is available', next: 'Stay within the position.' };
    }
    if (row.id === 'amount' && connected && typeof tokenRaw !== 'bigint') {
      return { ...row, next: 'Refresh Kamino.' };
    }
    if (row.id === 'amount' && typeof tokenRaw === 'bigint' && typeof amountRaw === 'bigint' && amountRaw > tokenRaw) {
      return { ...row, label: 'Amount is above the position', next: 'Lower the amount or tap Max.' };
    }
    if (row.id === 'amount' && row.state === 'pass') {
      return { ...row, next: 'Within the position.' };
    }
    return row;
  });
  const updated = Number(kaminoUpdatedAt);
  const clock = Number(now);
  const kaminoFresh = Number.isFinite(updated) && updated > 0 && Number.isFinite(clock) && clock - updated < KAMINO_FRESH_MS && clock >= updated;
  const kamino = kaminoFresh
    ? item('kamino', 'pass', 'Kamino data is fresh', 'Read less than 2 minutes ago.')
    : item('kamino', 'warn', 'Kamino data is stale', 'Refresh Kamino.');
  const priceOk = priceText != null && String(priceText).trim() !== '' && Number(priceText) >= 0 && Number.isFinite(Number(priceText));
  const price = priceOk
    ? item('price', 'pass', 'Price is available', 'Delayed estimate.')
    : item('price', 'warn', 'Price is unavailable', 'Refresh prices.');
  const tokenCheck = verified
    ? item('verified', 'pass', 'Token is verified', 'On the token list.')
    : item('verified', 'warn', 'Unverified token', 'Unverified token.');
  return [...base, kamino, price, tokenCheck];
}

export function planIsReady(items) {
  return Array.isArray(items) && items.length > 0 && items.every((row) => row.state === 'pass');
}

export function planSummaryText({
  mode = 'deposit',
  productName = '',
  symbol = '',
  amount = '',
  valueLabel = null,
  projected = null,
  ready = false,
} = {}) {
  const title = mode === 'withdraw' ? 'Withdraw plan' : 'Deposit plan';
  return [
    `${title} (preview only, nothing is signed or sent)`,
    `Product: ${productName}`,
    `Amount: ${amount || '—'} ${symbol}`.trim(),
    `Estimated value: ${valueLabel || 'unavailable'}`,
    `Projected position: ${projected || '—'} ${symbol}`.trim(),
    `Ready: ${ready ? 'yes' : 'no'}`,
  ].join('\n');
}
