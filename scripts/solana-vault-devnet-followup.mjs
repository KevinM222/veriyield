#!/usr/bin/env node
// Executes the pending devnet unpause and keeper proposals after their delays.
// Dry-run by default. A send uses the same devnet gate as the rehearsal.

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { address } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { getRefreshPriceListInstruction } from '../node_modules/@kamino-finance/scope-sdk/dist/@codegen/scope/instructions/refreshPriceList.js';
import { assertDevnetReady, genesisHash } from './lib/devnetGate.mjs';

const require = createRequire(new URL('./squads/package.json', import.meta.url));
const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, TransactionMessage } = require('@solana/web3.js');
const multisig = require('@sqds/multisig');

const SEND = process.argv.includes('--send');
const UNPAUSE_ETA = 1799008455; // 2027-01-03T20:34:15Z
const KEEPER_ETA = 1799094846; // 2027-01-04T20:34:06Z
const SCOPE_PROGRAM = '3Vw8Ngkh1MVJTPHthmUbmU2XKtFEkjYvJzMqrv2rh9yX';

function loadKey(path) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8'))));
}

function u64(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value));
  return buf;
}

async function confirmGenesis(rpc) {
  const genesis = await genesisHash(rpc);
  if (genesis !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') throw new Error('not devnet');
}

function requireDevnetIdl(idl) {
  if (!idl.instructions?.some((ix) => ix.name === 'devnet_set_rebalance_limits')) {
    throw new Error('follow-up refuses an IDL that lacks devnet_set_rebalance_limits');
  }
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
      'from 2027-01-03T20:34:15Z, execute the pending unpause proposal',
      'from 2027-01-04T20:34:06Z, execute the pending keeper proposal',
      'then send one keeper-signed invest and one keeper-signed divest within the caps',
    ],
  };
  if (!SEND) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  if (now < UNPAUSE_ETA) {
    throw new Error('unpause proposal is not executable before 2027-01-03T20:34:15Z');
  }
  const idl = JSON.parse(readFileSync(new URL('../programs/veriyield-vault/target/idl/veriyield_vault.json', import.meta.url), 'utf8'));
  requireDevnetIdl(idl);
  const connection = new Connection(gate.rpc, 'confirmed');
  const payer = loadKey(gate.keyPath);
  const member2 = loadKey(join(homedir(), '.config/veriyield-devnet/member-2.json'));
  const cfg = JSON.parse(readFileSync(join(homedir(), '.config/veriyield-devnet/devnet-rehearsal.json'), 'utf8'));
  if (idl.address !== cfg.programId) throw new Error('follow-up IDL does not match the rehearsal program');
  const programId = new PublicKey(cfg.programId);
  const vault = new PublicKey(cfg.vault);
  const results = [];

  const unpauseSig = await executeConfig(connection, gate.rpc, payer, member2, cfg, idl, programId, vault, 4);
  results.push({ step: 'execute unpause', signature: unpauseSig });

  if (now < KEEPER_ETA) {
    console.log(JSON.stringify({
      dryRun: false,
      results,
      keeperPendingUntil: '2027-01-04T20:34:06Z',
    }, null, 2));
    return;
  }

  const keeperSig = await executeConfig(connection, gate.rpc, payer, member2, cfg, idl, programId, vault, 0);
  results.push({ step: 'execute keeper', signature: keeperSig });

  const pins = cfg.pins;
  const scopeInfo = await connection.getAccountInfo(new PublicKey(pins.scopePrices));
  const mappings = new PublicKey(scopeInfo.data.subarray(8, 40));
  const keeperAccounts = {
    caller: payer.publicKey,
    vault,
    vault_authority: new PublicKey(cfg.vaultAuthority),
    vault_usdc: new PublicKey(cfg.vaultUsdc),
    vault_ctoken: new PublicKey(cfg.vaultCtoken),
    klend_program: new PublicKey(pins.klendProgram),
    reserve: new PublicKey(pins.reserve),
    lending_market: new PublicKey(pins.market),
    lending_market_authority: new PublicKey(pins.marketAuthority),
    liquidity_mint: new PublicKey(cfg.mint),
    liquidity_supply: new PublicKey(pins.liquiditySupply),
    collateral_mint: new PublicKey(pins.collateralMint),
    scope_prices: new PublicKey(pins.scopePrices),
    instructions_sysvar: new PublicKey('Sysvar1nstructions1111111111111111111111111'),
    token_program: new PublicKey(TOKEN_PROGRAM_ADDRESS),
  };
  const investSig = await sendKeeperRebalance(connection, gate.rpc, payer, idl, programId, keeperAccounts, pins, mappings, cfg.scopeTwaps, 0, 100_000n);
  results.push({ step: 'keeper-signed invest', signature: investSig });
  await new Promise((resolve) => setTimeout(resolve, 61 * 60 * 1000));
  const divestSig = await sendKeeperRebalance(connection, gate.rpc, payer, idl, programId, keeperAccounts, pins, mappings, cfg.scopeTwaps, 1, 50_000n);
  results.push({ step: 'keeper-signed divest', signature: divestSig });
  console.log(JSON.stringify({ dryRun: false, results }, null, 2));
}

async function executeConfig(connection, rpc, payer, member2, cfg, idl, programId, vault, action) {
  const proposal = PublicKey.findProgramAddressSync(
    [Buffer.from('proposal'), vault.toBuffer(), Buffer.from([action])],
    programId,
  )[0];
  if (!(await connection.getAccountInfo(proposal))) {
    throw new Error(action === 4 ? 'unpause proposal is already executed or missing' : 'keeper proposal is already executed or missing');
  }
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
  return executeSquad(connection, rpc, payer, [payer, member2], cfg.adminSquad, ix);
}

async function sendKeeperRebalance(connection, rpc, payer, idl, programId, accounts, pins, mappings, twaps, direction, amount) {
  await confirmGenesis(rpc);
  const built = getRefreshPriceListInstruction({
    oraclePrices: address(pins.scopePrices),
    oracleMappings: address(mappings.toBase58()),
    oracleTwaps: address(twaps),
    instructionSysvarAccountInfo: address('Sysvar1nstructions1111111111111111111111111'),
    tokens: [0],
  }, { programAddress: address(SCOPE_PROGRAM) });
  const refresh = new TransactionInstruction({
    programId: new PublicKey(built.programAddress),
    keys: built.accounts.map((account) => ({
      pubkey: new PublicKey(account.address),
      isSigner: account.role === 2 || account.role === 3,
      isWritable: account.role === 1 || account.role === 3,
    })),
    data: Buffer.from(built.data || []),
  });
  refresh.keys.push({ pubkey: new PublicKey(SCOPE_PROGRAM), isSigner: false, isWritable: false });
  const refreshSig = await sendIxs(connection, rpc, payer, [refresh]);
  void refreshSig;
  const spec = idl.instructions.find((ix) => ix.name === 'keeper_rebalance');
  const ix = new TransactionInstruction({
    programId,
    keys: spec.accounts.map((meta) => ({
      pubkey: accounts[meta.name],
      isSigner: Boolean(meta.signer),
      isWritable: Boolean(meta.writable),
    })),
    data: Buffer.concat([Buffer.from(spec.discriminator), Buffer.from([direction]), u64(amount)]),
  });
  return sendIxs(connection, rpc, payer, [ix]);
}

async function sendIxs(connection, rpc, payer, ixs) {
  await confirmGenesis(rpc);
  const tx = new Transaction();
  for (const ix of ixs) tx.add(ix);
  const signature = await connection.sendTransaction(tx, [payer], { skipPreflight: false });
  const latest = await connection.getLatestBlockhash('confirmed');
  await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
  return signature;
}

async function executeSquad(connection, rpc, payer, members, squad, ix) {
  await confirmGenesis(rpc);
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
  console.error(error.message || error);
  process.exit(1);
});
