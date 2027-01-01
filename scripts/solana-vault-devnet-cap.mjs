import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { address, createKeyPairSignerFromBytes } from '@solana/kit';
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { getRefreshPriceListInstruction } from '../node_modules/@kamino-finance/scope-sdk/dist/@codegen/scope/instructions/refreshPriceList.js';
import { assertDevnetReady, genesisHash } from './lib/devnetGate.mjs';

const require = createRequire(new URL('./squads/package.json', import.meta.url));
const SEND = process.argv.includes('--send');
const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, TransactionMessage, SystemProgram } = require('@solana/web3.js');
const multisig = require('@sqds/multisig');

const ROOT = new URL('..', import.meta.url).pathname;
const PROGRAM_ID = '6Fv7QYRQxjyFfRVgyzVVHML6i6cKnB2TKySc1sTYp5U6';
const SCOPE_PROGRAM = '3Vw8Ngkh1MVJTPHthmUbmU2XKtFEkjYvJzMqrv2rh9yX';

function u64(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value));
  return buf;
}

function vaultIx(idl, programId, name, accounts, data = Buffer.alloc(0)) {
  const spec = idl.instructions.find((ix) => ix.name === name);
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

async function confirmGenesis(rpc) {
  const genesis = await genesisHash(rpc);
  if (genesis !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') throw new Error('not devnet');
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

async function simulateFail(connection, rpc, payer, ixs) {
  await confirmGenesis(rpc);
  const tx = new Transaction();
  for (const ix of ixs) tx.add(ix);
  const { blockhash } = await connection.getLatestBlockhash('confirmed');
  tx.recentBlockhash = blockhash;
  tx.feePayer = payer.publicKey;
  tx.sign(payer);
  const simulated = await connection.simulateTransaction(tx);
  const logs = simulated.value.logs || [];
  const err = simulated.value.err;
  if (!err) throw new Error('expected simulation failure');
  return { err, logs };
}

async function squadsExecute(connection, rpc, payer, members, squad, innerIxs) {
  await confirmGenesis(rpc);
  const multisigPda = new PublicKey(squad.multisigPda);
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const transactionIndex = BigInt(account.transactionIndex.toString()) + 1n;
  const message = new TransactionMessage({
    payerKey: new PublicKey(squad.vaultPda),
    recentBlockhash: (await connection.getLatestBlockhash('confirmed')).blockhash,
    instructions: innerIxs,
  });
  const signatures = [];
  const confirm = async (signature) => {
    const latest = await connection.getLatestBlockhash('confirmed');
    await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
    return signature;
  };
  signatures.push(await confirm(await multisig.rpc.vaultTransactionCreate({
    connection, feePayer: payer, multisigPda, transactionIndex, creator: payer.publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage: message,
  })));
  await confirmGenesis(rpc);
  signatures.push(await confirm(await multisig.rpc.proposalCreate({
    connection, feePayer: payer, multisigPda, transactionIndex, creator: payer,
  })));
  for (const member of members.slice(0, 2)) {
    await confirmGenesis(rpc);
    signatures.push(await confirm(await multisig.rpc.proposalApprove({
      connection, feePayer: payer, multisigPda, transactionIndex, member,
    })));
  }
  await confirmGenesis(rpc);
  signatures.push(await confirm(await multisig.rpc.vaultTransactionExecute({
    connection, feePayer: payer, multisigPda, transactionIndex, member: payer.publicKey,
  })));
  return signatures;
}

async function landFailedExecute(connection, rpc, payer, members, squad, innerIxs) {
  await confirmGenesis(rpc);
  const multisigPda = new PublicKey(squad.multisigPda);
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const transactionIndex = BigInt(account.transactionIndex.toString()) + 1n;
  const message = new TransactionMessage({
    payerKey: new PublicKey(squad.vaultPda),
    recentBlockhash: (await connection.getLatestBlockhash('confirmed')).blockhash,
    instructions: innerIxs,
  });
  const confirm = async (signature) => {
    const latest = await connection.getLatestBlockhash('confirmed');
    await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
    return signature;
  };
  await confirm(await multisig.rpc.vaultTransactionCreate({
    connection, feePayer: payer, multisigPda, transactionIndex, creator: payer.publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage: message,
  }));
  await confirmGenesis(rpc);
  await confirm(await multisig.rpc.proposalCreate({
    connection, feePayer: payer, multisigPda, transactionIndex, creator: payer,
  }));
  for (const member of members.slice(0, 2)) {
    await confirmGenesis(rpc);
    await confirm(await multisig.rpc.proposalApprove({
      connection, feePayer: payer, multisigPda, transactionIndex, member,
    }));
  }
  await confirmGenesis(rpc);
  const signature = await multisig.rpc.vaultTransactionExecute({
    connection,
    feePayer: payer,
    multisigPda,
    transactionIndex,
    member: payer.publicKey,
    sendOptions: { skipPreflight: true },
  });
  const latest = await connection.getLatestBlockhash('confirmed');
  await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
  const landed = await connection.getTransaction(signature, { maxSupportedTransactionVersion: 0 });
  return { signature, err: landed?.meta?.err || null, logs: landed?.meta?.logMessages || [] };
}

async function main() {
const gate = await assertDevnetReady({ send: SEND, label: 'cap vault' });
if (!SEND) {
  console.log(JSON.stringify({
    dryRun: true,
    programId: PROGRAM_ID,
    steps: ['initialize the unpaused cap vault', 'land an over-cap invest failure', 'land a cooldown invest failure'],
  }, null, 2));
  return;
}
const connection = new Connection(gate.rpc, 'confirmed');
const payer = Keypair.fromSecretKey(loadKey(gate.keyPath));
const member2 = Keypair.fromSecretKey(loadKey(join(homedir(), '.config/veriyield-devnet/member-2.json')));
const member3 = Keypair.fromSecretKey(loadKey(join(homedir(), '.config/veriyield-devnet/member-3.json')));
const members = [payer, member2, member3];
const cfg = JSON.parse(readFileSync(join(homedir(), '.config/veriyield-devnet/devnet-rehearsal.json'), 'utf8'));
const pins = cfg.pins;
const idl = JSON.parse(readFileSync(join(ROOT, 'programs/veriyield-vault/target/idl/veriyield_vault.json'), 'utf8'));
if (idl.address !== PROGRAM_ID) throw new Error('IDL is not the cap-test program');
const programId = new PublicKey(PROGRAM_ID);
const mint = new PublicKey(pins.usdcMint);
const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), mint.toBuffer()], programId);
const [vaultAuthority] = PublicKey.findProgramAddressSync([Buffer.from('authority'), mint.toBuffer()], programId);
const [shareMint] = PublicKey.findProgramAddressSync([Buffer.from('share-mint'), mint.toBuffer()], programId);
const [vaultUsdc] = PublicKey.findProgramAddressSync([Buffer.from('vault-usdc'), mint.toBuffer()], programId);
const [deadShares] = PublicKey.findProgramAddressSync([Buffer.from('dead-shares'), mint.toBuffer()], programId);
const [vaultCtoken] = PublicKey.findProgramAddressSync([Buffer.from('vault-ctoken'), mint.toBuffer()], programId);
const [programData] = PublicKey.findProgramAddressSync([programId.toBuffer()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'));
const results = { programId: PROGRAM_ID, vault: vault.toBase58(), steps: [] };

if (!(await connection.getAccountInfo(vault))) {
  const initDisc = Buffer.from(idl.instructions.find((ix) => ix.name === 'initialize_vault').discriminator);
  const signature = await sendIxs(connection, gate.rpc, payer, [new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: new PublicKey(cfg.adminSquad.vaultPda), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(cfg.adminSquad.multisigPda), isSigner: false, isWritable: false },
      { pubkey: payer.publicKey, isSigner: false, isWritable: false },
      { pubkey: programId, isSigner: false, isWritable: false },
      { pubkey: programData, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: vaultAuthority, isSigner: false, isWritable: false },
      { pubkey: shareMint, isSigner: false, isWritable: true },
      { pubkey: vaultUsdc, isSigner: false, isWritable: true },
      { pubkey: deadShares, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(TOKEN_PROGRAM_ADDRESS), isSigner: false, isWritable: false },
      { pubkey: new PublicKey('11111111111111111111111111111111'), isSigner: false, isWritable: false },
      { pubkey: new PublicKey('SysvarRent111111111111111111111111111111111'), isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([initDisc, new PublicKey(pins.market).toBuffer(), new PublicKey(pins.reserve).toBuffer(), u64(5_000_000n)]),
  })]);
  results.steps.push({ step: 'initialize cap vault', signature });
}

if ((await connection.getBalance(new PublicKey(cfg.adminSquad.vaultPda))) < 5_000_000) {
  const signature = await sendIxs(connection, gate.rpc, payer, [SystemProgram.transfer({
    fromPubkey: payer.publicKey,
    toPubkey: new PublicKey(cfg.adminSquad.vaultPda),
    lamports: 20_000_000,
  })]);
  results.steps.push({ step: 'fund admin vault', signature });
}

if (!(await connection.getAccountInfo(vaultCtoken))) {
  const ctokenDisc = Buffer.from(idl.instructions.find((ix) => ix.name === 'init_vault_ctoken').discriminator);
  const signatures = await squadsExecute(connection, gate.rpc, payer, members, cfg.adminSquad, [new TransactionInstruction({
    programId,
    keys: [
      { pubkey: new PublicKey(cfg.adminSquad.vaultPda), isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: vaultAuthority, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(pins.reserve), isSigner: false, isWritable: false },
      { pubkey: vaultCtoken, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(pins.collateralMint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(TOKEN_PROGRAM_ADDRESS), isSigner: false, isWritable: false },
      { pubkey: new PublicKey('11111111111111111111111111111111'), isSigner: false, isWritable: false },
    ],
    data: ctokenDisc,
  })]);
  results.steps.push({ step: 'init cap vault ctoken', signature: signatures.at(-1), signatures });
}

const payerSigner = await createKeyPairSignerFromBytes(payer.secretKey);
const [userUsdc] = await findAssociatedTokenPda({ owner: payerSigner.address, mint: address(pins.usdcMint), tokenProgram: TOKEN_PROGRAM_ADDRESS });
const [userShares] = await findAssociatedTokenPda({ owner: payerSigner.address, mint: address(shareMint.toBase58()), tokenProgram: TOKEN_PROGRAM_ADDRESS });
if (!(await connection.getAccountInfo(new PublicKey(userShares)))) {
  const ix = getCreateAssociatedTokenInstruction({ payer: payerSigner, ata: userShares, owner: payerSigner.address, mint: address(shareMint.toBase58()) });
  const signature = await sendIxs(connection, gate.rpc, payer, [new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: ix.accounts.map((account) => ({ pubkey: new PublicKey(account.address), isSigner: account.role === 2 || account.role === 3, isWritable: account.role === 1 || account.role === 3 })),
    data: Buffer.from(ix.data || []),
  })]);
  results.steps.push({ step: 'create cap vault share account', signature });
}

const scopeInfo = await connection.getAccountInfo(new PublicKey(pins.scopePrices));
const mappings = new PublicKey(scopeInfo.data.subarray(8, 40));
async function refresh() {
  const built = getRefreshPriceListInstruction({
    oraclePrices: address(pins.scopePrices),
    oracleMappings: address(mappings.toBase58()),
    oracleTwaps: address(cfg.scopeTwaps),
    instructionSysvarAccountInfo: address('Sysvar1nstructions1111111111111111111111111'),
    tokens: [0],
  }, { programAddress: address(SCOPE_PROGRAM) });
  const ix = new TransactionInstruction({
    programId: new PublicKey(built.programAddress),
    keys: built.accounts.map((account) => ({ pubkey: new PublicKey(account.address), isSigner: account.role === 2 || account.role === 3, isWritable: account.role === 1 || account.role === 3 })),
    data: Buffer.from(built.data || []),
  });
  ix.keys.push({ pubkey: new PublicKey(SCOPE_PROGRAM), isSigner: false, isWritable: false });
  return ix;
}

const userAccounts = {
  user: payer.publicKey,
  vault,
  vault_authority: vaultAuthority,
  share_mint: shareMint,
  vault_usdc: vaultUsdc,
  vault_ctoken: vaultCtoken,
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

const shareBalance = await connection.getTokenAccountBalance(new PublicKey(userShares)).catch(() => ({ value: { amount: '0' } }));
if (shareBalance.value.amount === '0') {
  const signature = await sendIxs(connection, gate.rpc, payer, [
    await refresh(),
    vaultIx(idl, programId, 'deposit', userAccounts, Buffer.concat([u64(4_000_000n), u64(1n)])),
  ]);
  results.steps.push({ step: 'deposit 4 USDC', signature });
}

const limitsIx = vaultIx(idl, programId, 'devnet_set_rebalance_limits', {
  admin: new PublicKey(cfg.adminSquad.vaultPda),
  vault,
}, Buffer.concat([u64(2_000_000n), u64(100_000n)]));
const limitSigs = await squadsExecute(connection, gate.rpc, payer, members, cfg.adminSquad, [limitsIx]);
results.steps.push({ step: 'set cap-test limits', signature: limitSigs.at(-1), signatures: limitSigs });

const keeperAccounts = {
  caller: new PublicKey(cfg.adminSquad.vaultPda),
  vault,
  vault_authority: vaultAuthority,
  vault_usdc: vaultUsdc,
  vault_ctoken: vaultCtoken,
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

const refreshSig = await sendIxs(connection, gate.rpc, payer, [await refresh()]);
results.steps.push({ step: 'refresh before cap checks', signature: refreshSig });

// 25% of 4 USDC is 1 USDC. 1.2 USDC is above the window cap and under the 2 USDC per-call max.
const capIx = vaultIx(idl, programId, 'keeper_rebalance', keeperAccounts, Buffer.concat([Buffer.from([0]), u64(1_200_000n)]));
const capLanded = await landFailedExecute(connection, gate.rpc, payer, members, cfg.adminSquad, [capIx]);
results.steps.push({
  step: 'invest above 25 percent cap',
  ok: Boolean(capLanded.err) && capLanded.logs.some((line) => line.includes('RebalanceCapExceeded')),
  signature: capLanded.signature,
  logs: capLanded.logs,
});

const ctokenBalance = await connection.getTokenAccountBalance(vaultCtoken);
if (ctokenBalance.value.amount === '0') {
  const smallRefresh = await sendIxs(connection, gate.rpc, payer, [await refresh()]);
  results.steps.push({ step: 'refresh before in-cap invest', signature: smallRefresh });
  const smallSigs = await squadsExecute(connection, gate.rpc, payer, members, cfg.adminSquad, [
    vaultIx(idl, programId, 'keeper_rebalance', keeperAccounts, Buffer.concat([Buffer.from([0]), u64(400_000n)])),
  ]);
  results.steps.push({ step: 'in-cap invest', ok: true, signature: smallSigs.at(-1), signatures: smallSigs });
}

const cooldownRefresh = await sendIxs(connection, gate.rpc, payer, [await refresh()]);
results.steps.push({ step: 'refresh before cooldown check', signature: cooldownRefresh });
const cooldownLanded = await landFailedExecute(connection, gate.rpc, payer, members, cfg.adminSquad, [
  vaultIx(idl, programId, 'keeper_rebalance', keeperAccounts, Buffer.concat([Buffer.from([0]), u64(100_000n)])),
]);
results.steps.push({
  step: 'invest inside 1h cooldown',
  ok: Boolean(cooldownLanded.err) && cooldownLanded.logs.some((line) => line.includes('RebalanceCooldown')),
  signature: cooldownLanded.signature,
  logs: cooldownLanded.logs,
});

writeFileSync('/tmp/devnet-cap-results.json', `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
}

function loadKey(path) {
  return Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')));
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

