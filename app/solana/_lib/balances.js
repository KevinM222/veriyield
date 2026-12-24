import { address } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';
import { clientReadKey, coalesceClientRead } from './clientReads';
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './tokens';

const failedSol = { ok: false, raw: null };
const failedTokens = { ok: false, accounts: [] };
const BALANCE_TIMEOUT_MS = 25_000;

function balanceSignal() {
  return AbortSignal.timeout(BALANCE_TIMEOUT_MS);
}

async function postRpc(body) {
  const response = await fetch('/api/solana-rpc', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
    signal: balanceSignal(),
  });
  if (response.status === 403) {
    const refresh = await fetch('/api/solana-rpc', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    if (!refresh.ok) throw new Error('session');
    const retry = await fetch('/api/solana-rpc', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: balanceSignal(),
    });
    if (!retry.ok) throw new Error('rpc');
    return retry.json();
  }
  if (!response.ok) throw new Error('rpc');
  return response.json();
}

function asLamports(value) {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

function resultOf(payload, id) {
  if (Array.isArray(payload)) {
    return payload.find((item) => item && item.id === id) || null;
  }
  return payload;
}

async function readBalancesBatch(ownerAddress) {
  const payload = await postRpc([
    { jsonrpc: '2.0', id: 1, method: 'getBalance', params: [ownerAddress] },
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'getTokenAccountsByOwner',
      params: [ownerAddress, { programId: TOKEN_PROGRAM_ID }, { encoding: 'jsonParsed' }],
    },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'getTokenAccountsByOwner',
      params: [ownerAddress, { programId: TOKEN_2022_PROGRAM_ID }, { encoding: 'jsonParsed' }],
    },
  ]);
  const solItem = resultOf(payload, 1);
  const splItem = resultOf(payload, 2);
  const token2022Item = resultOf(payload, 3);
  const solRaw = asLamports(solItem?.result?.value);
  return {
    sol: solRaw == null || solItem?.error ? failedSol : { ok: true, raw: solRaw },
    spl: Array.isArray(splItem?.result?.value) ? { ok: true, accounts: splItem.result.value } : failedTokens,
    token2022: Array.isArray(token2022Item?.result?.value)
      ? { ok: true, accounts: token2022Item.result.value }
      : failedTokens,
  };
}

async function readSol(rpc, owner) {
  try {
    const response = await rpc.getBalance(owner).send({ abortSignal: balanceSignal() });
    const raw = response?.value;
    if (raw == null) return failedSol;
    return { ok: true, raw };
  } catch {
    return failedSol;
  }
}

async function readTokenProgram(rpc, owner, programId) {
  try {
    const response = await rpc
      .getTokenAccountsByOwner(owner, { programId }, { encoding: 'jsonParsed' })
      .send({ abortSignal: balanceSignal() });
    if (!response || !Array.isArray(response.value)) return failedTokens;
    return { ok: true, accounts: response.value };
  } catch {
    return failedTokens;
  }
}

async function readSolanaBalancesUncached(rpc, ownerAddress) {
  if (TOKEN_PROGRAM_ADDRESS !== TOKEN_PROGRAM_ID || TOKEN_2022_PROGRAM_ADDRESS !== TOKEN_2022_PROGRAM_ID) {
    return { sol: failedSol, spl: failedTokens, token2022: failedTokens };
  }
  try {
    address(ownerAddress);
  } catch {
    return { sol: failedSol, spl: failedTokens, token2022: failedTokens };
  }
  try {
    return await readBalancesBatch(ownerAddress);
  } catch {
    let owner;
    try {
      owner = address(ownerAddress);
    } catch {
      return { sol: failedSol, spl: failedTokens, token2022: failedTokens };
    }
    const [sol, spl, token2022] = await Promise.all([
      readSol(rpc, owner),
      readTokenProgram(rpc, owner, TOKEN_PROGRAM_ADDRESS),
      readTokenProgram(rpc, owner, TOKEN_2022_PROGRAM_ADDRESS),
    ]);
    return { sol, spl, token2022 };
  }
}

export async function readSolanaBalances(rpc, ownerAddress) {
  const key = clientReadKey(['balances', ownerAddress]);
  return coalesceClientRead(key, () => readSolanaBalancesUncached(rpc, ownerAddress));
}

export async function readSolanaAssets(ownerAddress) {
  const key = clientReadKey(['assets', ownerAddress]);
  return coalesceClientRead(key, async () => {
    const response = await fetch(`/api/solana-assets?address=${encodeURIComponent(ownerAddress)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) return { ok: true, source: 'token-accounts', assets: [] };
    return body;
  });
}
