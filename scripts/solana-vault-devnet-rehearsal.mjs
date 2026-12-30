#!/usr/bin/env node
// Devnet rehearsal checklist. Dry-run by default. Does not send a transaction.
// A later send path stays disabled until a devnet deploy key exists.

import { existsSync } from 'node:fs';

const SEND = process.argv.includes('--send');
const KEY_PATH = process.env.SOLANA_DEVNET_KEYPAIR || '';
const CLUSTER = process.env.SOLANA_CLUSTER || '';
const RPC = process.env.SOLANA_RPC_URL || '';
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

const GENESIS_TIMEOUT_MS = Number(process.env.SOLANA_GENESIS_TIMEOUT_MS || 10_000);

async function genesisHash(rpc) {
  const response = await fetch(rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }),
    signal: AbortSignal.timeout(GENESIS_TIMEOUT_MS),
  });
  const body = await response.json();
  if (!body?.result) throw new Error('genesis hash unavailable');
  return body.result;
}

function plan() {
  return [
    'Confirm SOLANA_CLUSTER=devnet and the RPC genesis hash before any send.',
    'Confirm the vault program id and Kamino accounts for that cluster.',
    'Initialize only while the deployer still holds upgrade authority.',
    'Deposit, preview withdraw, pause, and confirm withdrawals stay open.',
    'Propose a keeper change and confirm the delay rejects an early execute.',
    'Do not move upgrade authority until the verifiable hash matches.',
  ];
}

async function main() {
  if (CLUSTER !== 'devnet') {
    throw new Error('rehearsal requires SOLANA_CLUSTER=devnet');
  }
  if (!KEY_PATH || !existsSync(KEY_PATH)) {
    throw new Error('rehearsal requires an existing SOLANA_DEVNET_KEYPAIR file');
  }
  if (!RPC) {
    throw new Error('rehearsal requires SOLANA_RPC_URL for the genesis check');
  }
  const genesis = await genesisHash(RPC);
  if (genesis !== DEVNET_GENESIS) {
    throw new Error('RPC genesis hash is not devnet');
  }

  console.log(JSON.stringify({
    dryRun: !SEND,
    cluster: CLUSTER,
    genesis,
    keyPresent: true,
    steps: plan(),
  }, null, 2));

  if (!SEND) return;
  throw new Error('rehearsal send is not enabled in this script');
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
