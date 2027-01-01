#!/usr/bin/env node
// Devnet rehearsal. Dry-run by default. A send requires --send, VAULT_ALLOW_SEND=1,
// SOLANA_CLUSTER=devnet, a devnet genesis hash, and the key path.

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { address, createKeyPairSignerFromBytes } from '@solana/kit';
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { getRefreshPriceListInstruction } from '../node_modules/@kamino-finance/scope-sdk/dist/@codegen/scope/instructions/refreshPriceList.js';
import { assertDevnetReady, genesisHash, loadKeypairBytes } from './lib/devnetGate.mjs';

const require = createRequire(new URL('../scripts/squads/package.json', import.meta.url));
const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, TransactionMessage } = require('@solana/web3.js');
const multisig = require('@sqds/multisig');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEND = process.argv.includes('--send');
const SCOPE_PROGRAM = '3Vw8Ngkh1MVJTPHthmUbmU2XKtFEkjYvJzMqrv2rh9yX';

function plan() {
  return [
    'Confirm SOLANA_CLUSTER=devnet and the RPC genesis hash before any send.',
    'Deposit, withdraw, and redeem against the devnet vault.',
    'Set rehearsal rebalance limits with the devnet-only instruction, then invest and divest under the cap.',
    'Pause and confirm withdrawals stay open.',
    'Attempt a deposit above the cap and confirm it fails.',
    'Propose a keeper change and confirm the 72h delay rejects an early execute.',
  ];
}

async function confirmGenesis(rpcUrl) {
  const genesis = await genesisHash(rpcUrl);
  if (genesis !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') {
    throw new Error('RPC genesis hash is not devnet');
  }
}

function requireDevnetIdl(idl) {
  if (!idl.instructions?.some((ix) => ix.name === 'devnet_set_rebalance_limits')) {
    throw new Error('rehearsal refuses an IDL without devnet_set_rebalance_limits');
  }
}

function toWeb3Ix(ix) {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: (ix.accounts || []).map((account) => ({
      pubkey: new PublicKey(account.address),
      isSigner: account.role === 2 || account.role === 3,
      isWritable: account.role === 1 || account.role === 3,
    })),
    data: Buffer.from(ix.data || []),
  });
}

async function sendIxs(connection, rpcUrl, payer, ixs) {
  await confirmGenesis(rpcUrl);
  const tx = new Transaction();
  for (const ix of ixs) tx.add(ix instanceof TransactionInstruction ? ix : toWeb3Ix(ix));
  const signature = await connection.sendTransaction(tx, [payer], { skipPreflight: false });
  const latest = await connection.getLatestBlockhash('confirmed');
  const confirmed = await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
  if (confirmed.value.err) {
    const error = new Error(`transaction failed: ${signature}`);
    error.signature = signature;
    throw error;
  }
  return signature;
}

async function sendExpectFail(connection, rpcUrl, payer, ixs) {
  await confirmGenesis(rpcUrl);
  const tx = new Transaction();
  for (const ix of ixs) tx.add(ix instanceof TransactionInstruction ? ix : toWeb3Ix(ix));
  try {
    const signature = await connection.sendTransaction(tx, [payer], { skipPreflight: false });
    const latest = await connection.getLatestBlockhash('confirmed');
    const confirmed = await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
    if (!confirmed.value.err) throw new Error(`expected failure, landed ${signature}`);
    return { signature, failed: true };
  } catch (error) {
    if (String(error.message || error).includes('expected failure')) throw error;
    return { signature: error.signature || null, failed: true, message: String(error.message || error).slice(0, 240) };
  }
}

function u64(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value));
  return buf;
}

async function signatureFor(connection, address, instruction, which = 'newest') {
  const signatures = await connection.getSignaturesForAddress(address, { limit: 100 });
  const ordered = which === 'oldest' ? [...signatures].reverse() : signatures;
  for (const row of ordered) {
    if (row.err) continue;
    const tx = await connection.getTransaction(row.signature, { maxSupportedTransactionVersion: 0 });
    const logs = tx?.meta?.logMessages || [];
    if (logs.some((line) => line.includes(`Instruction: ${instruction}`))) return row.signature;
  }
  throw new Error(`no confirmed ${instruction} signature found for the vault`);
}

function vaultIx(idl, programId, name, accounts, data = Buffer.alloc(0)) {
  const spec = idl.instructions.find((ix) => ix.name === name);
  if (!spec) throw new Error(`missing instruction ${name}`);
  return new TransactionInstruction({
    programId,
    keys: spec.accounts.map((meta) => ({
      pubkey: accounts[meta.name],
      isSigner: Boolean(meta.signer),
      isWritable: Boolean(meta.writable),
    })),
    data: Buffer.concat([Buffer.from(spec.discriminator), data]),
  });
}

async function refreshIx(prices, mappings, twaps) {
  const ix = toWeb3Ix(getRefreshPriceListInstruction({
    oraclePrices: address(prices),
    oracleMappings: address(mappings),
    oracleTwaps: address(twaps),
    instructionSysvarAccountInfo: address('Sysvar1nstructions1111111111111111111111111'),
    tokens: [0],
  }, { programAddress: address(SCOPE_PROGRAM) }));
  ix.keys.push({ pubkey: new PublicKey(SCOPE_PROGRAM), isSigner: false, isWritable: false });
  return ix;
}

async function squadsExecute(connection, rpcUrl, payer, members, squad, innerIxs) {
  await confirmGenesis(rpcUrl);
  const multisigPda = new PublicKey(squad.multisigPda);
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const currentIndex = BigInt(account.transactionIndex.toString());
  let transactionIndex = currentIndex + 1n;
  if (currentIndex > 0n) {
    const [currentProposal] = multisig.getProposalPda({ multisigPda, transactionIndex: currentIndex });
    const currentProposalInfo = await connection.getAccountInfo(currentProposal);
    if (currentProposalInfo) {
      const proposal = await multisig.accounts.Proposal.fromAccountAddress(connection, currentProposal);
      if (proposal.status.__kind === 'Active' || proposal.status.__kind === 'Draft') transactionIndex = currentIndex;
    } else {
      const [currentTx] = multisig.getTransactionPda({ multisigPda, index: currentIndex });
      if (await connection.getAccountInfo(currentTx)) transactionIndex = currentIndex;
    }
  }
  const [existingTx] = multisig.getTransactionPda({ multisigPda, index: transactionIndex });
  const [existingProposal] = multisig.getProposalPda({ multisigPda, transactionIndex });
  const txExists = Boolean(await connection.getAccountInfo(existingTx));
  const proposalExists = Boolean(await connection.getAccountInfo(existingProposal));
  const message = new TransactionMessage({
    payerKey: new PublicKey(squad.vaultPda),
    recentBlockhash: (await connection.getLatestBlockhash('confirmed')).blockhash,
    instructions: innerIxs,
  });
  const signatures = [];
  const confirmSig = async (signature) => {
    const latest = await connection.getLatestBlockhash('confirmed');
    await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
    return signature;
  };
  if (!txExists) {
    signatures.push(await confirmSig(await multisig.rpc.vaultTransactionCreate({
      connection,
      feePayer: payer,
      multisigPda,
      transactionIndex,
      creator: payer.publicKey,
      vaultIndex: 0,
      ephemeralSigners: 0,
      transactionMessage: message,
    })));
  }
  if (!proposalExists) {
    await confirmGenesis(rpcUrl);
    signatures.push(await confirmSig(await multisig.rpc.proposalCreate({
      connection,
      feePayer: payer,
      multisigPda,
      transactionIndex,
      creator: payer,
    })));
  }
  const [approveProposal] = multisig.getProposalPda({ multisigPda, transactionIndex });
  const approveState = await multisig.accounts.Proposal.fromAccountAddress(connection, approveProposal);
  for (const member of members.slice(0, 2)) {
    if (approveState.approved.some((key) => key.equals(member.publicKey))) continue;
    if (approveState.status.__kind !== 'Active' && approveState.status.__kind !== 'Draft') continue;
    await confirmGenesis(rpcUrl);
    signatures.push(await confirmSig(await multisig.rpc.proposalApprove({
      connection,
      feePayer: payer,
      multisigPda,
      transactionIndex,
      member,
    })));
  }
  await confirmGenesis(rpcUrl);
  try {
    signatures.push(await confirmSig(await multisig.rpc.vaultTransactionExecute({
      connection,
      feePayer: payer,
      multisigPda,
      transactionIndex,
      member: payer.publicKey,
    })));
  } catch (error) {
    if (!String(error.message || error).includes('Invalid proposal status')) throw error;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await confirmGenesis(rpcUrl);
    signatures.push(await confirmSig(await multisig.rpc.vaultTransactionExecute({
      connection,
      feePayer: payer,
      multisigPda,
      transactionIndex,
      member: payer.publicKey,
    })));
  }
  const [doneProposal] = multisig.getProposalPda({ multisigPda, transactionIndex });
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const proposal = await multisig.accounts.Proposal.fromAccountAddress(connection, doneProposal);
    if (proposal.status.__kind === 'Executed') break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return signatures;
}

async function runRehearsal(gate) {
  const connection = new Connection(gate.rpc, 'confirmed');
  const payer = Keypair.fromSecretKey(loadKeypairBytes(gate.keyPath));
  const member2 = Keypair.fromSecretKey(loadKeypairBytes(join(homedir(), '.config', 'veriyield-devnet', 'member-2.json')));
  const members = [payer, member2];
  const configDir = join(homedir(), '.config', 'veriyield-devnet');
  const config = JSON.parse(readFileSync(join(configDir, 'devnet-rehearsal.json'), 'utf8'));
  const pins = config.pins;
  const idlPath = process.env.VAULT_REHEARSAL_IDL
    || join(ROOT, 'programs/veriyield-vault/target/idl/veriyield_vault.json');
  const idl = JSON.parse(readFileSync(idlPath, 'utf8'));
  requireDevnetIdl(idl);
  if (idl.address && idl.address !== config.programId) {
    throw new Error('rehearsal IDL program id does not match the devnet config');
  }
  const programId = new PublicKey(config.programId);
  const mint = new PublicKey(config.mint);
  const scopeInfo = await connection.getAccountInfo(new PublicKey(pins.scopePrices));
  if (!scopeInfo) throw new Error('scope prices account missing');
  const mappings = new PublicKey(scopeInfo.data.subarray(8, 40));
  const twaps = new PublicKey(config.scopeTwaps || '');
  const results = [];

  const payerSigner = await createKeyPairSignerFromBytes(payer.secretKey);
  const [userUsdc] = await findAssociatedTokenPda({
    owner: payerSigner.address,
    mint: address(config.mint),
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const [userShares] = await findAssociatedTokenPda({
    owner: payerSigner.address,
    mint: address(config.shareMint),
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const userUsdcInfo = await connection.getAccountInfo(new PublicKey(userUsdc));
  if (!userUsdcInfo) {
    const created = await sendIxs(connection, gate.rpc, payer, [
      getCreateAssociatedTokenInstruction({
        payer: payerSigner,
        ata: userUsdc,
        owner: payerSigner.address,
        mint: address(config.mint),
      }),
    ]);
    results.push({ step: 'create user usdc account', ok: true, signature: created });
  }
  const shareInfo = await connection.getAccountInfo(new PublicKey(userShares));
  if (!shareInfo) {
    const created = await sendIxs(connection, gate.rpc, payer, [
      getCreateAssociatedTokenInstruction({
        payer: payerSigner,
        ata: userShares,
        owner: payerSigner.address,
        mint: address(config.shareMint),
      }),
    ]);
    results.push({ step: 'create user share account', ok: true, signature: created });
  }

  const userAccounts = {
    user: payer.publicKey,
    vault: new PublicKey(config.vault),
    vault_authority: new PublicKey(config.vaultAuthority),
    share_mint: new PublicKey(config.shareMint),
    vault_usdc: new PublicKey(config.vaultUsdc),
    vault_ctoken: new PublicKey(config.vaultCtoken),
    user_usdc: new PublicKey(userUsdc),
    user_shares: new PublicKey(userShares),
    klend_program: new PublicKey(pins.klendProgram),
    reserve: new PublicKey(pins.reserve),
    lending_market: new PublicKey(pins.market),
    lending_market_authority: new PublicKey(pins.marketAuthority),
    liquidity_mint: mint,
    liquidity_supply: new PublicKey(pins.liquiditySupply),
    collateral_mint: new PublicKey(pins.collateralMint),
    scope_prices: new PublicKey(pins.scopePrices),
    instructions_sysvar: new PublicKey('Sysvar1nstructions1111111111111111111111111'),
    token_program: new PublicKey(TOKEN_PROGRAM_ADDRESS),
  };

  // Scope mappings and twaps are read from the prices account header and the setup config.
  const setup = config;
  const refresh = await refreshIx(pins.scopePrices, mappings.toBase58(), setup.scopeTwaps);

  const shareBalance = await connection.getTokenAccountBalance(new PublicKey(userShares)).catch(() => ({ value: { amount: '0' } }));
  if (shareBalance.value.amount === '0') {
    const depositSig = await sendIxs(connection, gate.rpc, payer, [
      refresh,
      vaultIx(idl, programId, 'deposit', userAccounts, Buffer.concat([u64(2_000_000n), u64(1n)])),
    ]);
    results.push({ step: 'deposit', ok: true, signature: depositSig });

    const withdrawSig = await sendIxs(connection, gate.rpc, payer, [
      await refreshIx(pins.scopePrices, mappings.toBase58(), setup.scopeTwaps),
      vaultIx(idl, programId, 'withdraw', userAccounts, Buffer.concat([u64(500_000n), u64(2n ** 64n - 1n)])),
    ]);
    results.push({ step: 'withdraw', ok: true, signature: withdrawSig });

    const redeemSig = await sendIxs(connection, gate.rpc, payer, [
      await refreshIx(pins.scopePrices, mappings.toBase58(), setup.scopeTwaps),
      vaultIx(idl, programId, 'redeem', userAccounts, Buffer.concat([u64(100_000n), u64(1n)])),
    ]);
    results.push({ step: 'redeem', ok: true, signature: redeemSig });
  } else {
    const vaultKey = new PublicKey(config.vault);
    results.push({ step: 'deposit', ok: true, signature: await signatureFor(connection, vaultKey, 'Deposit', 'oldest') });
    results.push({ step: 'withdraw', ok: true, signature: await signatureFor(connection, vaultKey, 'Withdraw', 'oldest') });
    results.push({ step: 'redeem', ok: true, signature: await signatureFor(connection, vaultKey, 'Redeem', 'oldest') });
  }

  const limitsIx = vaultIx(
    idl,
    programId,
    'devnet_set_rebalance_limits',
    { admin: new PublicKey(config.adminSquad.vaultPda), vault: new PublicKey(config.vault) },
    Buffer.concat([u64(1_000_000n), u64(500_000n)]),
  );
  const limitSigs = await squadsExecute(connection, gate.rpc, payer, members, config.adminSquad, [limitsIx]);
  results.push({ step: 'devnet rebalance limits', ok: true, signature: limitSigs.at(-1), signatures: limitSigs });

  const adminLiquidity = {
    admin: new PublicKey(config.adminSquad.vaultPda),
    vault: new PublicKey(config.vault),
    vault_authority: new PublicKey(config.vaultAuthority),
    vault_usdc: new PublicKey(config.vaultUsdc),
    vault_ctoken: new PublicKey(config.vaultCtoken),
    klend_program: new PublicKey(pins.klendProgram),
    reserve: new PublicKey(pins.reserve),
    lending_market: new PublicKey(pins.market),
    lending_market_authority: new PublicKey(pins.marketAuthority),
    liquidity_mint: mint,
    liquidity_supply: new PublicKey(pins.liquiditySupply),
    collateral_mint: new PublicKey(pins.collateralMint),
    scope_prices: new PublicKey(pins.scopePrices),
    instructions_sysvar: new PublicKey('Sysvar1nstructions1111111111111111111111111'),
    token_program: new PublicKey(TOKEN_PROGRAM_ADDRESS),
  };
  const keeperAccounts = { caller: adminLiquidity.admin, ...adminLiquidity };
  delete keeperAccounts.admin;
  const ctokenBalance = await connection.getTokenAccountBalance(new PublicKey(config.vaultCtoken));
  if (ctokenBalance.value.amount === '0') {
    const investRefresh = await sendIxs(connection, gate.rpc, payer, [
      await refreshIx(pins.scopePrices, mappings.toBase58(), setup.scopeTwaps),
    ]);
    results.push({ step: 'refresh before invest', ok: true, signature: investRefresh });
    const investSigs = await squadsExecute(connection, gate.rpc, payer, members, config.adminSquad, [
      vaultIx(idl, programId, 'keeper_rebalance', keeperAccounts, Buffer.concat([Buffer.from([0]), u64(400_000n)])),
    ]);
    results.push({ step: 'keeper invest', ok: true, signature: investSigs.at(-1), signatures: investSigs });
  } else {
    results.push({ step: 'keeper invest', ok: true, signature: await signatureFor(connection, new PublicKey(config.vault), 'KeeperRebalance', 'oldest') });
  }

  const divestRefresh = await sendIxs(connection, gate.rpc, payer, [
    await refreshIx(pins.scopePrices, mappings.toBase58(), setup.scopeTwaps),
  ]);
  results.push({ step: 'refresh before divest', ok: true, signature: divestRefresh });
  let divestSigs;
  try {
    divestSigs = await squadsExecute(connection, gate.rpc, payer, members, config.adminSquad, [
      vaultIx(idl, programId, 'keeper_rebalance', keeperAccounts, Buffer.concat([Buffer.from([1]), u64(100_000n)])),
    ]);
  } catch (error) {
    if (!String(error.stack || error.message || error).includes('RebalanceCooldown') && !String(error.message || error).includes('Invalid mint')) {
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 61 * 60 * 1000));
    const retryRefresh = await sendIxs(connection, gate.rpc, payer, [
      await refreshIx(pins.scopePrices, mappings.toBase58(), setup.scopeTwaps),
    ]);
    results.push({ step: 'refresh before divest retry', ok: true, signature: retryRefresh });
    divestSigs = await squadsExecute(connection, gate.rpc, payer, members, config.adminSquad, [
      vaultIx(idl, programId, 'keeper_rebalance', keeperAccounts, Buffer.concat([Buffer.from([1]), u64(100_000n)])),
    ]);
  }
  results.push({ step: 'keeper divest', ok: true, signature: divestSigs.at(-1), signatures: divestSigs });

  const capFail = await sendExpectFail(connection, gate.rpc, payer, [
    await refreshIx(pins.scopePrices, mappings.toBase58(), setup.scopeTwaps),
    vaultIx(idl, programId, 'deposit', userAccounts, Buffer.concat([u64(10_000_000n), u64(1n)])),
  ]);
  results.push({ step: 'cap exceed rejected', ok: capFail.failed, signature: capFail.signature, message: capFail.message });

  const pauseSig = await sendIxs(connection, gate.rpc, payer, [
    vaultIx(idl, programId, 'pause', { guardian: payer.publicKey, vault: new PublicKey(config.vault) }),
  ]);
  results.push({ step: 'guardian pause', ok: true, signature: pauseSig });

  const pausedWithdraw = await sendIxs(connection, gate.rpc, payer, [
    await refreshIx(pins.scopePrices, mappings.toBase58(), setup.scopeTwaps),
    vaultIx(idl, programId, 'withdraw', userAccounts, Buffer.concat([u64(100_000n), u64(2n ** 64n - 1n)])),
  ]);
  results.push({ step: 'withdraw while paused', ok: true, signature: pausedWithdraw });

  const proposal = PublicKey.findProgramAddressSync(
    [Buffer.from('proposal'), new PublicKey(config.vault).toBuffer(), Buffer.from([0])],
    programId,
  )[0];
  const proposeIx = vaultIx(
    idl,
    programId,
    'propose_config',
    {
      admin: new PublicKey(config.adminSquad.vaultPda),
      vault: new PublicKey(config.vault),
      proposal,
      system_program: new PublicKey('11111111111111111111111111111111'),
    },
    Buffer.concat([Buffer.from([0]), payer.publicKey.toBuffer(), u64(0n), u64(0n)]),
  );
  const proposeSigs = await squadsExecute(connection, gate.rpc, payer, members, config.adminSquad, [proposeIx]);
  results.push({ step: 'propose keeper', ok: true, signature: proposeSigs.at(-1), signatures: proposeSigs });

  const executeIx = vaultIx(
    idl,
    programId,
    'execute_config',
    {
      admin: new PublicKey(config.adminSquad.vaultPda),
      vault: new PublicKey(config.vault),
      proposal,
      admin_multisig: new PublicKey(config.adminSquad.multisigPda),
    },
    Buffer.from([0]),
  );
  let earlyExecute;
  try {
    await squadsExecute(connection, gate.rpc, payer, members, config.adminSquad, [executeIx]);
    earlyExecute = { failed: false };
  } catch (error) {
    earlyExecute = { failed: true, message: String((error.logs || []).join(' ') || error.message || error).slice(0, 400) };
  }
  results.push({ step: 'early keeper execute rejected', ok: earlyExecute.failed, message: earlyExecute.message });

  const unpauseProposal = PublicKey.findProgramAddressSync(
    [Buffer.from('proposal'), new PublicKey(config.vault).toBuffer(), Buffer.from([4])],
    programId,
  )[0];
  const unpauseIx = vaultIx(
    idl,
    programId,
    'propose_config',
    {
      admin: new PublicKey(config.adminSquad.vaultPda),
      vault: new PublicKey(config.vault),
      proposal: unpauseProposal,
      system_program: new PublicKey('11111111111111111111111111111111'),
    },
    Buffer.concat([Buffer.from([4]), new PublicKey('11111111111111111111111111111111').toBuffer(), u64(0n), u64(0n)]),
  );
  const unpauseSigs = await squadsExecute(connection, gate.rpc, payer, members, config.adminSquad, [unpauseIx]);
  results.push({ step: 'propose unpause', ok: true, signature: unpauseSigs.at(-1), signatures: unpauseSigs });
  const executeUnpause = vaultIx(
    idl,
    programId,
    'execute_config',
    {
      admin: new PublicKey(config.adminSquad.vaultPda),
      vault: new PublicKey(config.vault),
      proposal: unpauseProposal,
      admin_multisig: new PublicKey(config.adminSquad.multisigPda),
    },
    Buffer.from([4]),
  );
  let earlyUnpause;
  try {
    await squadsExecute(connection, gate.rpc, payer, members, config.adminSquad, [executeUnpause]);
    earlyUnpause = { failed: false };
  } catch (error) {
    earlyUnpause = { failed: true, message: String((error.logs || []).join(' ') || error.message || error).slice(0, 400) };
  }
  results.push({ step: 'early unpause execute rejected', ok: earlyUnpause.failed, message: earlyUnpause.message });

  writeFileSync(join(configDir, 'devnet-rehearsal-results.json'), `${JSON.stringify(results, null, 2)}\n`);
  return results;
}

async function main() {
  const gate = await assertDevnetReady({ send: SEND, label: 'rehearsal' });
  const idlPath = process.env.VAULT_REHEARSAL_IDL
    || join(ROOT, 'programs/veriyield-vault/target/idl/veriyield_vault.json');
  if (SEND) {
    requireDevnetIdl(JSON.parse(readFileSync(idlPath, 'utf8')));
  }
  if (!SEND) {
    console.log(JSON.stringify({
      dryRun: true,
      cluster: gate.cluster,
      genesis: gate.genesis,
      keyPresent: true,
      steps: plan(),
    }, null, 2));
    return;
  }
  const results = await runRehearsal(gate);
  console.log(JSON.stringify({ dryRun: false, cluster: gate.cluster, genesis: gate.genesis, results }, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
