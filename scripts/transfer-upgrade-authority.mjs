#!/usr/bin/env node
// Dry-run by default. Moves the vault program upgrade authority to the Squads vault
// only when --send and VAULT_ALLOW_SEND=1 are both set.

import { spawnSync } from 'node:child_process';

const SEND = process.argv.includes('--send');

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

function main() {
  const programId = required('VAULT_PROGRAM_ID');
  const squadsVault = required('SQUADS_VAULT');
  const rpc = required('SOLANA_RPC_URL');
  const command = [
    'solana',
    'program',
    'set-upgrade-authority',
    programId,
    '--new-upgrade-authority',
    squadsVault,
    '--url',
    rpc,
  ];
  console.log(JSON.stringify({ mode: SEND ? 'send' : 'dry-run', command }, null, 2));
  if (!SEND) {
    console.log('dry-run: upgrade authority unchanged');
    return;
  }
  if (process.env.VAULT_ALLOW_SEND !== '1') {
    throw new Error('refusing to send: set VAULT_ALLOW_SEND=1 and pass --send');
  }
  const keypair = required('VAULT_UPGRADE_AUTHORITY_KEYPAIR');
  const result = spawnSync(command[0], [...command.slice(1), '--keypair', keypair], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

try {
  main();
} catch (error) {
  console.error(error.message || error);
  process.exit(1);
}
