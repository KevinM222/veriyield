#!/usr/bin/env node
// Executes the pending devnet unpause and keeper proposals after their delays.
// Dry-run by default. A send uses the same devnet gate as the rehearsal.

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { assertDevnetReady } from './lib/devnetGate.mjs';

const require = createRequire(new URL('./squads/package.json', import.meta.url));
const { Connection, Keypair, PublicKey, TransactionInstruction, TransactionMessage } = require('@solana/web3.js');
const multisig = require('@sqds/multisig');

const SEND = process.argv.includes('--send');
const UNPAUSE_ETA = 1799008455; // 2027-01-03T20:34:15Z
const KEEPER_ETA = 1799094846; // 2027-01-04T20:34:06Z

function loadKey(path) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8'))));
}

async function main() {
  const gate = await assertDevnetReady({ send: SEND, label: 'follow-up' });
  const now = Math.floor(Date.now() / 1000);
  const plan = {
    dryRun: !SEND,
    unpauseExecutableAt: '2027-01-03T20:34:15Z',
    keeperExecutableAt: '2027-01-04T20:34:06Z',
    unpauseReady: now >= UNPAUSE_ETA,
    keeperReady: now >= KEEPER_ETA,
    steps: [
      'after 2027-01-03T20:34:15Z, execute the pending unpause proposal',
      'after 2027-01-04T20:34:06Z, execute the pending keeper proposal',
      'then send one keeper-signed invest and one keeper-signed divest',
    ],
  };
  if (!SEND) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  if (now < UNPAUSE_ETA) {
    throw new Error('unpause proposal is not executable before 2027-01-03T20:34:15Z');
  }
  if (now < KEEPER_ETA) {
    throw new Error('keeper proposal is not executable before 2027-01-04T20:34:06Z');
  }
  const connection = new Connection(gate.rpc, 'confirmed');
  const payer = loadKey(gate.keyPath);
  const member2 = loadKey(join(homedir(), '.config/veriyield-devnet/member-2.json'));
  const cfg = JSON.parse(readFileSync(join(homedir(), '.config/veriyield-devnet/devnet-rehearsal.json'), 'utf8'));
  const idl = JSON.parse(readFileSync(new URL('../programs/veriyield-vault/target/idl/veriyield_vault.json', import.meta.url), 'utf8'));
  if (idl.address !== cfg.programId) throw new Error('follow-up IDL does not match the rehearsal program');
  const programId = new PublicKey(cfg.programId);
  const vault = new PublicKey(cfg.vault);
  const results = [];
  for (const action of [4, 0]) {
    const proposal = PublicKey.findProgramAddressSync(
      [Buffer.from('proposal'), vault.toBuffer(), Buffer.from([action])],
      programId,
    )[0];
    const spec = idl.instructions.find((ix) => ix.name === 'execute_config');
    const accounts = {
      admin: new PublicKey(cfg.adminSquad.vaultPda),
      vault,
      proposal,
      admin_multisig: new PublicKey(cfg.adminSquad.multisigPda),
    };
    const ix = new TransactionInstruction({
      programId,
      keys: spec.accounts.map((meta) => ({
        pubkey: accounts[meta.name],
        isSigner: Boolean(meta.signer),
        isWritable: Boolean(meta.writable),
      })),
      data: Buffer.concat([Buffer.from(spec.discriminator), Buffer.from([action])]),
    });
    const signature = await executeSquad(connection, gate.rpc, payer, [payer, member2], cfg.adminSquad, ix);
    results.push({ step: action === 4 ? 'execute unpause' : 'execute keeper', signature });
  }
  console.log(JSON.stringify({ dryRun: false, results, next: 'keeper-signed invest and divest' }, null, 2));
}

async function executeSquad(connection, rpc, payer, members, squad, ix) {
  const genesis = await connection.getGenesisHash();
  if (genesis !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') throw new Error('not devnet');
  const multisigPda = new PublicKey(squad.multisigPda);
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const transactionIndex = BigInt(account.transactionIndex.toString()) + 1n;
  const message = new TransactionMessage({
    payerKey: new PublicKey(squad.vaultPda),
    recentBlockhash: (await connection.getLatestBlockhash('confirmed')).blockhash,
    instructions: [ix],
  });
  const confirm = async (signature) => {
    const latest = await connection.getLatestBlockhash('confirmed');
    await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
    return signature;
  };
  await confirm(await multisig.rpc.vaultTransactionCreate({
    connection, feePayer: payer, multisigPda, transactionIndex, creator: payer.publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage: message,
  }));
  await confirm(await multisig.rpc.proposalCreate({
    connection, feePayer: payer, multisigPda, transactionIndex, creator: payer,
  }));
  for (const member of members) {
    await confirm(await multisig.rpc.proposalApprove({
      connection, feePayer: payer, multisigPda, transactionIndex, member,
    }));
  }
  return confirm(await multisig.rpc.vaultTransactionExecute({
    connection, feePayer: payer, multisigPda, transactionIndex, member: payer.publicKey,
  }));
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
