#!/usr/bin/env node
// Devnet rehearsal checklist. Dry-run by default. Does not send a transaction.
// A later send path stays disabled until a devnet deploy key exists.

import { existsSync } from 'node:fs';

const SEND = process.argv.includes('--send');
const KEY_PATH = process.env.SOLANA_DEVNET_KEYPAIR || '';
const CLUSTER = process.env.SOLANA_CLUSTER || '';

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

function main() {
  console.log(JSON.stringify({
    dryRun: !SEND,
    cluster: CLUSTER || null,
    keyPresent: Boolean(KEY_PATH && existsSync(KEY_PATH)),
    steps: plan(),
  }, null, 2));

  if (!SEND) return;
  if (CLUSTER !== 'devnet') {
    throw new Error('rehearsal send requires SOLANA_CLUSTER=devnet');
  }
  if (!KEY_PATH || !existsSync(KEY_PATH)) {
    throw new Error('rehearsal send requires an existing SOLANA_DEVNET_KEYPAIR file');
  }
  throw new Error('rehearsal send is not enabled in this script');
}

main();
