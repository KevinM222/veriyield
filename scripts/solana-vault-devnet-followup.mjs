#!/usr/bin/env node
// Executes the pending devnet unpause and keeper proposals after their delays.
// Dry-run by default. A send uses the same devnet gate as the rehearsal.
// Each step reads vault state first, so a closed proposal is skipped once the
// target state is already on chain.

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { address } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { getRefreshPriceListInstruction } from '../node_modules/@kamino-finance/scope-sdk/dist/@codegen/scope/instructions/refreshPriceList.js';
import { assertDevnetReady, genesisHash } from './lib/devnetGate.mjs';

const require = createRequire(new URL('./squads/package.json', import.meta.url));
const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, TransactionMessage } = require('@solana/web3.js');
const bs58 = require('bs58');
const multisig = require('@sqds/multisig');

const SEND = process.argv.includes('--send');
export const UNPAUSE_ETA = 1799008455; // 2027-01-03T20:34:15Z
export const KEEPER_ETA = 1799094846; // 2027-01-04T20:34:06Z
const SCOPE_PROGRAM = '3Vw8Ngkh1MVJTPHthmUbmU2XKtFEkjYvJzMqrv2rh9yX';
const PAUSED_OFFSET = 8 + (32 * 6) + 8;
const KEEPER_OFFSET = PAUSED_OFFSET + 1 + 5;
const LAST_REBALANCE_OFFSET = KEEPER_OFFSET + 32 + 8 + 8 + 8 + 8;
const REBALANCE_COOLDOWN_SECS = 60 * 60;

export function decodeVaultState(data) {
  const buf = Buffer.from(data);
  if (buf.length < LAST_REBALANCE_OFFSET + 8) {
    throw new Error('vault account is too small to read pause and keeper state');
  }
  return {
    paused: Boolean(buf[PAUSED_OFFSET]),
    keeper: new PublicKey(buf.subarray(KEEPER_OFFSET, KEEPER_OFFSET + 32)).toBase58(),
    lastRebalanceTs: Number(buf.readBigInt64LE(LAST_REBALANCE_OFFSET)),
  };
}

export function planFollowUp(state) {
  const now = state.now;
  const unpauseDone = state.paused === false;
  const keeperDone = state.keeper === state.payer;
  if (!unpauseDone && !state.unpauseProposalExists) {
    return { error: 'unpause proposal is missing and the vault is still paused' };
  }
  if (!unpauseDone && now < UNPAUSE_ETA) {
    return { error: 'unpause proposal is not executable before 2027-01-03T20:34:15Z' };
  }
  if (!keeperDone && now >= KEEPER_ETA && !state.keeperProposalExists) {
    return { error: 'keeper proposal is missing and the vault keeper is not the payer' };
  }

  const steps = [];
  const sends = [];
  if (unpauseDone) steps.push('skip unpause');
  else {
    steps.push('execute unpause');
    sends.push('execute unpause');
  }

  if (!keeperDone && now < KEEPER_ETA) {
    return { steps, sends, waitKeeper: true };
  }
  if (keeperDone) steps.push('skip keeper');
  else {
    steps.push('execute keeper');
    sends.push('execute keeper');
  }

  if (state.keeperInvestDone) steps.push('skip invest');
  else {
    steps.push('keeper-signed invest');
    sends.push('keeper-signed invest');
  }
  if (state.keeperDivestDone) steps.push('skip divest');
  else {
    steps.push('keeper-signed divest');
    sends.push('keeper-signed divest');
  }
  return { steps, sends, waitKeeper: false };
}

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

function proposalPda(programId, vault, action) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('proposal'), vault.toBuffer(), Buffer.from([action])],
    programId,
  )[0];
}

function instructionData(data) {
  if (!data) return Buffer.alloc(0);
  if (typeof data === 'string') return Buffer.from(bs58.decode(data));
  return Buffer.from(data);
}

function messageKeys(message) {
  const keys = message.accountKeys || message.staticAccountKeys || [];
  return keys.map((key) => (typeof key === 'string' ? key : key.pubkey?.toBase58?.() || key.toBase58?.() || String(key)));
}

async function keeperSignedRebalances(connection, vault, payer, programId, idl) {
  const spec = idl.instructions.find((ix) => ix.name === 'keeper_rebalance');
  if (!spec) throw new Error('follow-up IDL lacks keeper_rebalance');
  const discriminator = Buffer.from(spec.discriminator);
  const signatures = await connection.getSignaturesForAddress(vault, { limit: 40 });
  let invest = false;
  let divest = false;
  for (const item of signatures) {
    if (item.err) continue;
    const landed = await connection.getTransaction(item.signature, { maxSupportedTransactionVersion: 0 });
    if (!landed || landed.meta?.err) continue;
    const message = landed.transaction.message;
    const keys = messageKeys(message);
    const instructions = [
      ...(message.instructions || message.compiledInstructions || []),
      ...((landed.meta?.innerInstructions || []).flatMap((group) => group.instructions || [])),
    ];
    for (const ix of instructions) {
      const program = keys[ix.programIdIndex];
      if (program !== programId.toBase58()) continue;
      const data = instructionData(ix.data);
      if (data.length < 9 || !data.subarray(0, 8).equals(discriminator)) continue;
      const accountIndexes = ix.accounts || ix.accountKeyIndexes || [];
      const caller = keys[accountIndexes[0]];
      if (caller !== payer.toBase58()) continue;
      if (data[8] === 0) invest = true;
      if (data[8] === 1) divest = true;
    }
  }
  return { invest, divest };
}

async function readFollowUpState(connection, programId, vault, payer, idl) {
  const vaultInfo = await connection.getAccountInfo(vault);
  if (!vaultInfo) throw new Error('follow-up vault account is missing');
  const decoded = decodeVaultState(vaultInfo.data);
  const unpauseProposal = proposalPda(programId, vault, 4);
  const keeperProposal = proposalPda(programId, vault, 0);
  const unpauseProposalExists = Boolean(await connection.getAccountInfo(unpauseProposal));
  const keeperProposalExists = Boolean(await connection.getAccountInfo(keeperProposal));
  let keeperInvestDone = false;
  let keeperDivestDone = false;
  if (decoded.keeper === payer.toBase58()) {
    const done = await keeperSignedRebalances(connection, vault, payer, programId, idl);
    keeperInvestDone = done.invest;
    keeperDivestDone = done.divest;
  }
  return {
    ...decoded,
    payer: payer.toBase58(),
    unpauseProposalExists,
    keeperProposalExists,
    keeperInvestDone,
    keeperDivestDone,
  };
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
  const idlPath = process.env.VAULT_FOLLOWUP_IDL
    || new URL('../programs/veriyield-vault/target/idl/veriyield_vault.json', import.meta.url);
  const idl = JSON.parse(readFileSync(idlPath, 'utf8'));
  requireDevnetIdl(idl);
  const connection = new Connection(gate.rpc, 'confirmed');
  const payer = loadKey(gate.keyPath);
  const member2 = loadKey(join(homedir(), '.config/veriyield-devnet/member-2.json'));
  const cfg = JSON.parse(readFileSync(join(homedir(), '.config/veriyield-devnet/devnet-rehearsal.json'), 'utf8'));
  if (idl.address !== cfg.programId) throw new Error('follow-up IDL does not match the rehearsal program');
  const programId = new PublicKey(cfg.programId);
  const vault = new PublicKey(cfg.vault);
  const chain = await readFollowUpState(connection, programId, vault, payer.publicKey, idl);
  const decision = planFollowUp({ ...chain, now });
  if (decision.error) throw new Error(decision.error);
  const results = [];

  if (decision.sends.includes('execute unpause')) {
    const unpauseSig = await executeConfig(connection, gate.rpc, payer, member2, cfg, idl, programId, vault, 4);
    results.push({ step: 'execute unpause', signature: unpauseSig });
  } else {
    results.push({ step: 'skip unpause', reason: 'vault is already unpaused' });
  }

  if (decision.waitKeeper) {
    console.log(JSON.stringify({
      dryRun: false,
      results,
      keeperPendingUntil: '2027-01-04T20:34:06Z',
    }, null, 2));
    return;
  }

  if (decision.sends.includes('execute keeper')) {
    const keeperSig = await executeConfig(connection, gate.rpc, payer, member2, cfg, idl, programId, vault, 0);
    results.push({ step: 'execute keeper', signature: keeperSig });
  } else {
    results.push({ step: 'skip keeper', reason: 'vault keeper already equals the payer' });
  }

  const afterKeeper = await readFollowUpState(connection, programId, vault, payer.publicKey, idl);
  if (afterKeeper.keeper !== payer.publicKey.toBase58()) {
    throw new Error('keeper execute did not set the vault keeper to the payer');
  }

  if (afterKeeper.keeperInvestDone && afterKeeper.keeperDivestDone) {
    results.push({ step: 'skip invest', reason: 'keeper-signed invest is already on chain' });
    results.push({ step: 'skip divest', reason: 'keeper-signed divest is already on chain' });
    console.log(JSON.stringify({ dryRun: false, results, sends: decision.sends }, null, 2));
    return;
  }

  const pins = cfg.pins;
  const scopeInfo = await connection.getAccountInfo(new PublicKey(pins.scopePrices));
  if (!scopeInfo) throw new Error('follow-up Scope prices account is missing');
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

  if (!afterKeeper.keeperInvestDone) {
    const investSig = await sendKeeperRebalance(connection, gate.rpc, payer, idl, programId, keeperAccounts, pins, mappings, cfg.scopeTwaps, 0, 100_000n);
    results.push({ step: 'keeper-signed invest', signature: investSig });
  } else {
    results.push({ step: 'skip invest', reason: 'keeper-signed invest is already on chain' });
  }

  if (!afterKeeper.keeperDivestDone) {
    const latest = await readFollowUpState(connection, programId, vault, payer.publicKey, idl);
    const elapsed = Math.floor(Date.now() / 1000) - latest.lastRebalanceTs;
    const waitSecs = latest.lastRebalanceTs > 0 && elapsed < REBALANCE_COOLDOWN_SECS
      ? (REBALANCE_COOLDOWN_SECS - elapsed) + 60
      : (afterKeeper.keeperInvestDone ? 0 : 61 * 60);
    if (waitSecs > 0) await new Promise((resolveWait) => setTimeout(resolveWait, waitSecs * 1000));
    const divestSig = await sendKeeperRebalance(connection, gate.rpc, payer, idl, programId, keeperAccounts, pins, mappings, cfg.scopeTwaps, 1, 50_000n);
    results.push({ step: 'keeper-signed divest', signature: divestSig });
  } else {
    results.push({ step: 'skip divest', reason: 'keeper-signed divest is already on chain' });
  }
  console.log(JSON.stringify({ dryRun: false, results, sends: decision.sends }, null, 2));
}

async function executeConfig(connection, rpc, payer, member2, cfg, idl, programId, vault, action) {
  const proposal = proposalPda(programId, vault, action);
  if (!(await connection.getAccountInfo(proposal))) {
    throw new Error(action === 4 ? 'unpause proposal is missing and the vault is still paused' : 'keeper proposal is missing and the vault keeper is not the payer');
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

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isDirectRun()) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
