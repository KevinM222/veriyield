#!/usr/bin/env node
// Dry-run by default. Creates nothing unless --send and SQUADS_ALLOW_SEND=1.
// Reads RPC and member pubkeys from the environment. Does not write keypairs.

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(join(dirname(fileURLToPath(import.meta.url)), 'squads', 'package.json'));
const SEND = process.argv.includes('--send');
// Program config already waits 72h or 48h. A Squad time lock would stack on
// top of that delay, and a 72h lock would also delay guardian pause if the
// guardian were the Squad. Keep the Squad time lock at 0 and keep the
// guardian as a separate fast key.
const TIME_LOCK_SECS = 0;
const GENESIS = {
  'mainnet-beta': '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
};
const THRESHOLD = 2;

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`missing ${name}`);
  }
  return value;
}

function members() {
  return [required('SQUADS_MEMBER_1'), required('SQUADS_MEMBER_2'), required('SQUADS_MEMBER_3')];
}

async function main() {
  const cluster = required('SOLANA_CLUSTER');
  if (!GENESIS[cluster]) throw new Error('SOLANA_CLUSTER must be mainnet-beta or devnet');
  const rpc = required('SOLANA_RPC_URL');
  const memberKeys = members();
  if (new Set(memberKeys).size !== memberKeys.length) {
    throw new Error('Squads members must be distinct');
  }
  const createKey = required('SQUADS_CREATE_KEY');
  const creator = required('SQUADS_CREATOR');

  const plan = {
    mode: SEND ? 'send' : 'dry-run',
    cluster,
    rpc,
    threshold: THRESHOLD,
    timeLockSecs: TIME_LOCK_SECS,
    configAuthority: null,
    members: memberKeys,
    createKey,
    creator,
  };

  let multisig;
  try {
    multisig = require('@sqds/multisig');
  } catch {
    plan.note = 'Run npm install --prefix scripts/squads before building the create instruction.';
    console.log(JSON.stringify(plan, null, 2));
    if (SEND) process.exit(1);
    return;
  }

  const { Connection, Keypair, PublicKey } = require('@solana/web3.js');
  const connection = new Connection(rpc, 'confirmed');
  const genesis = await connection.getGenesisHash();
  if (genesis !== GENESIS[cluster]) {
    throw new Error(`RPC genesis hash does not match ${cluster}`);
  }
  const createKeyPk = new PublicKey(createKey);
  const [multisigPda] = multisig.getMultisigPda({ createKey: createKeyPk });
  const [vaultPda] = multisig.getVaultPda({ multisigPda, index: 0 });
  plan.multisigPda = multisigPda.toBase58();
  plan.vaultPda = vaultPda.toBase58();

  const programConfigPda = multisig.getProgramConfigPda({})[0];
  let programConfig;
  try {
    programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(connection, programConfigPda);
  } catch (error) {
    plan.treasuryLookup = `unavailable: ${error.message || error}`;
    console.log(JSON.stringify(plan, null, 2));
    if (SEND) throw error;
    console.log('dry-run: no transaction sent');
    return;
  }
  plan.treasury = programConfig.treasury.toBase58();

  const { Permissions } = multisig.types;
  const ix = await multisig.instructions.multisigCreateV2({
    createKey: createKeyPk,
    creator: new PublicKey(creator),
    multisigPda,
    configAuthority: null,
    timeLock: TIME_LOCK_SECS,
    members: memberKeys.map((key) => ({
      key: new PublicKey(key),
      permissions: Permissions.all(),
    })),
    threshold: THRESHOLD,
    treasury: programConfig.treasury,
    rentCollector: null,
  });
  plan.instructionAccounts = ix.keys.length;
  console.log(JSON.stringify(plan, null, 2));

  if (!SEND) {
    console.log('dry-run: no transaction sent');
    return;
  }
  if (process.env.SQUADS_ALLOW_SEND !== '1') {
    throw new Error('refusing to send: set SQUADS_ALLOW_SEND=1 and pass --send');
  }

  const creatorPath = required('SQUADS_CREATOR_KEYPAIR');
  const createKeyPath = required('SQUADS_CREATE_KEYPAIR');
  const fs = require('node:fs');
  const creatorKp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(creatorPath, 'utf8'))));
  const createKp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(createKeyPath, 'utf8'))));
  if (creatorKp.publicKey.toBase58() !== creator || createKp.publicKey.toBase58() !== createKey) {
    throw new Error('keypair pubkeys do not match SQUADS_CREATOR and SQUADS_CREATE_KEY');
  }
  const signature = await multisig.rpc.multisigCreateV2({
    connection,
    createKey: createKp,
    creator: creatorKp,
    multisigPda,
    configAuthority: null,
    timeLock: TIME_LOCK_SECS,
    members: memberKeys.map((key) => ({
      key: new PublicKey(key),
      permissions: Permissions.all(),
    })),
    threshold: THRESHOLD,
    treasury: programConfig.treasury,
    rentCollector: null,
  });
  console.log(JSON.stringify({ signature, multisigPda: plan.multisigPda, vaultPda: plan.vaultPda }));
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
