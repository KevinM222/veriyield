// Shared devnet send gate. Dry-run does not read the key. A send reads the
// key only after every gate passes. Mainnet is refused at every layer.

import { existsSync, readFileSync } from 'node:fs';

export const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const DEVNET_RPC = 'https://api.devnet.solana.com';

const GENESIS_TIMEOUT_MS = Number(process.env.SOLANA_GENESIS_TIMEOUT_MS || 10_000);

export async function genesisHash(rpc) {
  let lastError;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const response = await fetch(rpc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }),
        signal: AbortSignal.timeout(GENESIS_TIMEOUT_MS),
      });
      if (response.status === 429) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
      const body = await response.json();
      if (!body?.result) throw new Error('genesis hash unavailable');
      return body.result;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  throw lastError || new Error('genesis hash unavailable');
}

export function refuseMainnetRpc(rpc) {
  let parsed;
  try {
    parsed = new URL(rpc);
  } catch {
    throw new Error('RPC URL is invalid');
  }
  const host = parsed.hostname.toLowerCase();
  const target = `${host}${parsed.pathname}${parsed.search}`.toLowerCase();
  if (
    host === 'api.mainnet-beta.solana.com'
    || host.endsWith('.mainnet-beta.solana.com')
    || target.includes('mainnet-beta')
    || target.includes('mainnet')
  ) {
    throw new Error('refusing a mainnet RPC');
  }
}

export async function assertDevnetReady({ send, label }) {
  const cluster = process.env.SOLANA_CLUSTER || '';
  const keyPath = process.env.SOLANA_DEVNET_KEYPAIR || '';
  const rpc = process.env.SOLANA_RPC_URL || '';
  if (cluster !== 'devnet') {
    throw new Error(`${label} requires SOLANA_CLUSTER=devnet`);
  }
  if (!keyPath || !existsSync(keyPath)) {
    throw new Error(`${label} requires an existing SOLANA_DEVNET_KEYPAIR file`);
  }
  if (!rpc) {
    throw new Error(`${label} requires SOLANA_RPC_URL for the genesis check`);
  }
  refuseMainnetRpc(rpc);
  const genesis = await genesisHash(rpc);
  if (genesis !== DEVNET_GENESIS) {
    throw new Error('RPC genesis hash is not devnet');
  }
  if (send) {
    if (process.env.VAULT_ALLOW_SEND !== '1') {
      throw new Error('refusing to send: set VAULT_ALLOW_SEND=1 and pass --send');
    }
    if (process.env.SOLANA_CLUSTER !== 'devnet') {
      throw new Error('refusing to send: SOLANA_CLUSTER must be devnet');
    }
  }
  return { cluster, keyPath, rpc, genesis };
}

export function loadKeypairBytes(keyPath) {
  const raw = JSON.parse(readFileSync(keyPath, 'utf8'));
  if (!Array.isArray(raw) || raw.length !== 64) {
    throw new Error('devnet key file is not a 64-byte keypair');
  }
  return Uint8Array.from(raw);
}
