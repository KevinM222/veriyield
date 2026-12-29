#!/usr/bin/env node
// Dry-run by default. Moves the vault program upgrade authority to the Squads
// vault PDA only when --send and VAULT_ALLOW_SEND=1 are both set.

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEND = process.argv.includes('--send');
const MIN_UPGRADE_TIME_LOCK_SECS = 72 * 60 * 60;
const GENESIS = {
  'mainnet-beta': '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
};

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

function refuseFinal() {
  if (process.argv.includes('--final')) {
    throw new Error('refusing --final: this script never makes the program immutable');
  }
}

async function genesisHash(rpc) {
  const response = await fetch(rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }),
  });
  const body = await response.json();
  if (!body?.result) throw new Error('genesis hash unavailable');
  return body.result;
}

async function main() {
  refuseFinal();
  const cluster = required('SOLANA_CLUSTER');
  if (!GENESIS[cluster]) throw new Error('SOLANA_CLUSTER must be mainnet-beta or devnet');
  const programId = required('VAULT_PROGRAM_ID');
  const multisig = required('SQUADS_MULTISIG');
  const squadsVault = required('SQUADS_VAULT');
  const rpc = required('SOLANA_RPC_URL');

  const require = createRequire(join(dirname(fileURLToPath(import.meta.url)), 'squads', 'package.json'));
  const multisigSdk = require('@sqds/multisig');
  const { PublicKey } = require('@solana/web3.js');
  const [vaultPda] = multisigSdk.getVaultPda({ multisigPda: new PublicKey(multisig), index: 0 });
  if (vaultPda.toBase58() !== squadsVault) {
    throw new Error('SQUADS_VAULT is not the Squads vault PDA for SQUADS_MULTISIG');
  }
  if (squadsVault === multisig) {
    throw new Error('refusing to set the upgrade authority to the Squads multisig account');
  }

  const hash = await genesisHash(rpc);
  if (hash !== GENESIS[cluster]) {
    throw new Error(`RPC genesis hash does not match ${cluster}`);
  }

  const { Connection } = require('@solana/web3.js');
  const connection = new Connection(rpc, 'confirmed');
  const multisigAccount = await multisigSdk.accounts.Multisig.fromAccountAddress(
    connection,
    new PublicKey(multisig),
  );
  if (multisigAccount.timeLock < MIN_UPGRADE_TIME_LOCK_SECS) {
    throw new Error('upgrade authority Squad time lock must be at least 72 hours');
  }

  const command = [
    'solana',
    'program',
    'set-upgrade-authority',
    programId,
    '--new-upgrade-authority',
    squadsVault,
    '--skip-new-upgrade-authority-signer-check',
    '--url',
    rpc,
  ];
  console.log(JSON.stringify({ mode: SEND ? 'send' : 'dry-run', cluster, vaultPda: squadsVault, command }, null, 2));
  if (!SEND) {
    console.log('dry-run: upgrade authority unchanged');
    return;
  }
  if (process.env.VAULT_ALLOW_SEND !== '1') {
    throw new Error('refusing to send: set VAULT_ALLOW_SEND=1 and pass --send');
  }
  const keypair = required('VAULT_UPGRADE_AUTHORITY_KEYPAIR');
  const result = spawnSync(command[0], [...command.slice(1), '--keypair', keypair], { stdio: 'inherit' });
  if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);

  const shown = spawnSync('solana', ['program', 'show', programId, '--url', rpc], { encoding: 'utf8' });
  if ((shown.status ?? 1) !== 0) throw new Error('could not read back the upgrade authority');
  if (!shown.stdout.includes(squadsVault)) {
    throw new Error('upgrade authority read-back did not match the Squads vault PDA');
  }
  console.log(shown.stdout);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
