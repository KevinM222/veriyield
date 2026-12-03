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
    ? item('wallet', 'pass', 'Wallet connected', 'Balances can be read. Nothing is signed.')
    : item('wallet', 'warn', 'Wallet not connected', 'Connect a Solana wallet before planning a deposit.');

  let token;
  if (!connected) {
    token = item('token', 'warn', 'Token not checked', 'Connect a wallet to see if it holds this token.');
  } else if (typeof tokenRaw !== 'bigint') {
    token = item('token', 'warn', 'Token balance unavailable', 'Refresh balances, then try this token again.');
  } else if (tokenRaw <= 0n) {
    token = item('token', 'warn', 'No balance of this token', 'Add some of this token to the wallet before a deposit could be sent.');
  } else {
    token = item('token', 'pass', 'Wallet holds this token', 'The balance above is what a later deposit could use.');
  }

  let amount;
  if (!connected || typeof tokenRaw !== 'bigint') {
    amount = item('amount', 'warn', 'Amount not checked', 'A balance is needed before the amount can be compared.');
  } else if (typeof amountRaw !== 'bigint') {
    amount = item('amount', 'warn', 'Enter an amount', 'Type how much to include in the estimate.');
  } else if (amountRaw > tokenRaw) {
    amount = item('amount', 'warn', 'Amount is above the balance', 'Lower the amount or tap Max.');
  } else {
    amount = item('amount', 'pass', 'Amount fits the balance', 'The estimate uses only tokens the wallet already holds.');
  }

  let sol;
  if (!connected) {
    sol = item('sol', 'warn', 'SOL fee reserve not checked', 'Connect a wallet to see if it can pay a future network fee.');
  } else if (typeof solRaw !== 'bigint') {
    sol = item('sol', 'warn', 'SOL balance unavailable', 'Refresh balances to check the fee reserve.');
  } else if (solRaw < SOL_FEE_RESERVE) {
    sol = item('sol', 'warn', 'SOL is below 0.01', 'Keep at least 0.01 SOL so a future deposit could pay the network fee.');
  } else {
    sol = item('sol', 'pass', 'SOL fee reserve is covered', 'At least 0.01 SOL is available for a future network fee.');
  }

  return [wallet, token, amount, sol];
}
