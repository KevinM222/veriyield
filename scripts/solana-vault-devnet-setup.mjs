#!/usr/bin/env node
// Devnet setup. Dry-run by default. A send requires --send, VAULT_ALLOW_SEND=1,
// SOLANA_CLUSTER=devnet, a devnet genesis hash, and the key path. The key is
// read only after those checks. Mainnet is refused.

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  address,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  getProgramDerivedAddress,
} from '@solana/kit';
import { getCreateAccountInstruction } from '@solana-program/system';
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenInstruction,
  getInitializeMint2Instruction,
  getMintToInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import klend from '@kamino-finance/klend-sdk';
import scopeSdk from '@kamino-finance/scope-sdk';
import { getInitializeInstruction } from '../node_modules/@kamino-finance/scope-sdk/dist/@codegen/scope/instructions/initialize.js';
import { getUpdateMappingAndMetadataInstruction } from '../node_modules/@kamino-finance/scope-sdk/dist/@codegen/scope/instructions/updateMappingAndMetadata.js';
import { getRefreshPriceListInstruction } from '../node_modules/@kamino-finance/scope-sdk/dist/@codegen/scope/instructions/refreshPriceList.js';
import { assertDevnetReady, genesisHash, loadKeypairBytes } from './lib/devnetGate.mjs';

const { ORACLE_MAPPINGS_LEN, ORACLE_PRICES_LEN, ORACLE_TWAPS_LEN, TOKEN_METADATAS_LEN } = scopeSdk;

const require = createRequire(new URL('../scripts/squads/package.json', import.meta.url));
const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, TransactionMessage } = require('@solana/web3.js');
const multisig = require('@sqds/multisig');
const Decimal = require('decimal.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEND = process.argv.includes('--send');
const SCOPE_PROGRAM = '3Vw8Ngkh1MVJTPHthmUbmU2XKtFEkjYvJzMqrv2rh9yX';
const KLEND_PROGRAM = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD';
const FARMS_PROGRAM = 'FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr';
const FEED_NAME = 'vyusdc';
const KEY_DIR = join(homedir(), '.config', 'veriyield-devnet');

// Measured on public devnet from the current vault binary and Scope account sizes.
const RENT = {
  programdata: 1_142_797_875,
  buffer: 1_142_777_275,
  market: 12_339_400,
  reserve: 22_536_400,
  scopeFeed: 1_286_099_200,
  mint: 540_750,
  token: 754_475,
  vault: 1_359_600,
};

function estimate() {
  const tokenAccounts = 8;
  const accounts =
    RENT.market
    + RENT.reserve
    + RENT.scopeFeed
    + RENT.mint * 3
    + RENT.token * tokenAccounts
    + RENT.vault
    + 20_000_000;
  const deployPeak = RENT.buffer + RENT.programdata;
  const fees = 50_000_000;
  const peak = deployPeak + accounts + fees;
  const netAfterBufferClose = RENT.programdata + accounts + fees;
  return {
    deployPeakLamports: deployPeak,
    accountLamports: accounts,
    feeLamports: fees,
    peakLamports: peak,
    peakSol: peak / 1_000_000_000,
    netLamports: netAfterBufferClose,
    fiveSolLamports: 5_000_000_000,
    fiveSolEnough: peak < 5_000_000_000,
  };
}

function plan() {
  return [
    'Confirm SOLANA_CLUSTER=devnet and the RPC genesis hash before any send.',
    'Create our own devnet test USDC mint. Do not use a public Kamino devnet market.',
    'Create our own klend market and USDC reserve against that mint.',
    'Create a Scope prices account on the published devnet Scope program and point the reserve at it.',
    'Write market, reserve, mint, Scope prices, and the reserve vault accounts to programs/veriyield-vault/devnet-pins.json.',
    'Build the vault with the explicit devnet build. The release and verifiable builds refuse that feature.',
    'Deploy the vault, initialize it, and create the vault cToken account.',
    'Set up the admin Squads with a 0s time lock and the upgrade Squads with a 72h time lock.',
    'Rehearse deposit, withdraw, redeem, rebalance, and pause. Withdrawals stay open while paused.',
  ];
}

function roleFlags(role) {
  return {
    isSigner: role === 2 || role === 3,
    isWritable: role === 1 || role === 3,
  };
}

function toWeb3Ix(ix) {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: (ix.accounts || []).map((account) => ({
      pubkey: new PublicKey(account.address),
      ...roleFlags(account.role),
    })),
    data: Buffer.from(ix.data || []),
  });
}

async function confirmGenesis(rpcUrl) {
  const genesis = await genesisHash(rpcUrl);
  if (genesis !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') {
    throw new Error('RPC genesis hash is not devnet');
  }
}

function resolveProgramId() {
  const programKeyPath = process.env.SOLANA_DEVNET_PROGRAM_KEYPAIR || '';
  if (!programKeyPath) {
    throw new Error('setup requires an existing SOLANA_DEVNET_PROGRAM_KEYPAIR file');
  }
  let resolvedKey;
  try {
    resolvedKey = realpathSync(programKeyPath);
  } catch {
    resolvedKey = resolve(programKeyPath);
  }
  let resolvedRoot;
  try {
    resolvedRoot = realpathSync(ROOT);
  } catch {
    resolvedRoot = resolve(ROOT);
  }
  if (resolvedKey === resolvedRoot || resolvedKey.startsWith(`${resolvedRoot}/`)) {
    throw new Error('devnet program keypair must stay outside the repo');
  }
  if (!existsSync(programKeyPath)) {
    throw new Error('setup requires an existing SOLANA_DEVNET_PROGRAM_KEYPAIR file');
  }
  const programId = Keypair.fromSecretKey(loadKeypairBytes(programKeyPath)).publicKey.toBase58();
  if (programId === 'Hg8sRWsUU5BsY2S3BJ3AwzwkesysVYjZTY6vR12QNQUL') {
    throw new Error('devnet program keypair must not use the default program id');
  }
  const expected = process.env.VAULT_DEVNET_PROGRAM_ID || programId;
  if (expected !== programId) {
    throw new Error('devnet program keypair pubkey does not match VAULT_DEVNET_PROGRAM_ID');
  }
  return { programKeyPath, programId };
}

async function sendIxs(connection, rpcUrl, payer, ixs, extraSigners = []) {
  await confirmGenesis(rpcUrl);
  const tx = new Transaction();
  for (const ix of ixs) tx.add(ix instanceof TransactionInstruction ? ix : toWeb3Ix(ix));
  const signature = await connection.sendTransaction(tx, [payer, ...extraSigners], { skipPreflight: false });
  const latest = await connection.getLatestBlockhash('confirmed');
  await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
  return signature;
}

async function rent(connection, space) {
  return connection.getMinimumBalanceForRentExemption(space);
}

function ensureMemberKey(name) {
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  const path = join(KEY_DIR, name);
  if (!spawnSync('test', ['-f', path]).status) {
    // created below
  }
  return path;
}

async function createSquads(connection, rpcUrl, payer, members, timeLock, label) {
  const createKey = Keypair.generate();
  const createKeyPk = createKey.publicKey;
  const [multisigPda] = multisig.getMultisigPda({ createKey: createKeyPk });
  const [vaultPda] = multisig.getVaultPda({ multisigPda, index: 0 });
  const programConfigPda = multisig.getProgramConfigPda({})[0];
  const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(connection, programConfigPda);
  await confirmGenesis(rpcUrl);
  const signature = await multisig.rpc.multisigCreateV2({
    connection,
    createKey,
    creator: payer,
    multisigPda,
    configAuthority: null,
    timeLock,
    members: members.map((key) => ({ key, permissions: multisig.types.Permissions.all() })),
    threshold: 2,
    treasury: programConfig.treasury,
    rentCollector: null,
  });
  return { label, signature, multisigPda: multisigPda.toBase58(), vaultPda: vaultPda.toBase58(), timeLock };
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
    instructions: innerIxs.map((ix) => (ix instanceof TransactionInstruction ? ix : toWeb3Ix(ix))),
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
  for (const member of members.slice(0, 2)) {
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
  signatures.push(await multisig.rpc.vaultTransactionExecute({
    connection,
    feePayer: payer,
    multisigPda,
    transactionIndex,
    member: payer.publicKey,
  }));
  return signatures;
}

async function sendSetup(gate, program) {
  const rpc = createSolanaRpc(gate.rpc);
  const connection = new Connection(gate.rpc, 'confirmed');
  const payerBytes = loadKeypairBytes(gate.keyPath);
  const payer = Keypair.fromSecretKey(payerBytes);
  const payerSigner = await createKeyPairSignerFromBytes(payerBytes);
  const signatures = {};

  const saved = await loadSavedAccounts();
  const resumed = saved.mint ? null : await resumeFromChain(connection);
  const mintAccount = saved.mint || resumed?.mint || await newSigner();
  const mintSigner = mintAccount.signer;
  const scopeAccounts = {
    mappings: saved.mappings || resumed?.mappings || await newSigner(),
    prices: saved.prices || resumed?.prices || await newSigner(),
    twaps: saved.twaps || resumed?.twaps || await newSigner(),
    metadata: saved.metadata || resumed?.metadata || await newSigner(),
  };
  const marketAccount = saved.market || await newSigner();
  const reserveAccount = saved.reserve || await newSigner();
  saveAccounts({ mint: mintAccount, ...scopeAccounts, market: marketAccount, reserve: reserveAccount });
  const mintInfo = await connection.getAccountInfo(new PublicKey(mintSigner.address));
  const scopeInfo = await connection.getAccountInfo(new PublicKey(scopeAccounts.prices.address));
  const marketInfo = await connection.getAccountInfo(new PublicKey(marketAccount.address));
  const [marketAuthority] = await klend.lendingMarketAuthPda(marketAccount.address, address(KLEND_PROGRAM));
  const reserveAccounts = await klend.reservePdas(address(KLEND_PROGRAM), reserveAccount.address);
  const pins = {
    klendProgram: KLEND_PROGRAM,
    market: marketAccount.address,
    reserve: reserveAccount.address,
    usdcMint: mintSigner.address,
    scopeProgram: SCOPE_PROGRAM,
    scopePrices: scopeAccounts.prices.address,
    farmsProgram: FARMS_PROGRAM,
    marketAuthority,
    liquiditySupply: reserveAccounts.liquiditySupplyVault,
    collateralMint: reserveAccounts.collateralMint,
  };
  writeFileSync(join(ROOT, 'programs/veriyield-vault/devnet-pins.json'), `${JSON.stringify(pins, null, 2)}\n`);
  buildDevnetVault(program);

  const mintSpace = 82;
  if (!mintInfo) signatures.mint = await sendIxs(connection, gate.rpc, payer, [
    getCreateAccountInstruction({
      payer: payerSigner,
      newAccount: mintSigner,
      lamports: await rpc.getMinimumBalanceForRentExemption(BigInt(mintSpace)).send(),
      space: mintSpace,
      programAddress: TOKEN_PROGRAM_ADDRESS,
    }),
    getInitializeMint2Instruction({
      mint: mintSigner.address,
      decimals: 6,
      mintAuthority: payerSigner.address,
    }),
  ], [mintAccount.keypair]);

  const [payerAta] = await findAssociatedTokenPda({
    owner: payerSigner.address,
    mint: mintSigner.address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const payerAtaInfo = await connection.getAccountInfo(new PublicKey(payerAta));
  if (!payerAtaInfo) {
    signatures.mintTokens = await sendIxs(connection, gate.rpc, payer, [
      getCreateAssociatedTokenInstruction({
        payer: payerSigner,
        ata: payerAta,
        owner: payerSigner.address,
        mint: mintSigner.address,
      }),
      getMintToInstruction({
        mint: mintSigner.address,
        token: payerAta,
        mintAuthority: payerSigner.address,
        amount: 1_000_000_000n,
      }),
    ]);
  }

  for (const [name, space] of [
    ['mappings', Number(ORACLE_MAPPINGS_LEN)],
    ['prices', Number(ORACLE_PRICES_LEN)],
    ['twaps', Number(ORACLE_TWAPS_LEN)],
    ['metadata', Number(TOKEN_METADATAS_LEN)],
  ]) {
    if (scopeInfo) continue;
    signatures[`scope-${name}`] = await sendIxs(connection, gate.rpc, payer, [
      getCreateAccountInstruction({
        payer: payerSigner,
        newAccount: scopeAccounts[name].signer,
        lamports: await rpc.getMinimumBalanceForRentExemption(BigInt(space)).send(),
        space,
        programAddress: address(SCOPE_PROGRAM),
      }),
    ], [scopeAccounts[name].keypair]);
  }
  const [configuration] = await getProgramDerivedAddress({
    programAddress: address(SCOPE_PROGRAM),
    seeds: [Buffer.from('conf'), Buffer.from(FEED_NAME)],
  });
  if (!scopeInfo) signatures.scopeInit = await sendIxs(connection, gate.rpc, payer, [
    getInitializeInstruction({
      admin: payerSigner,
      configuration,
      tokenMetadatas: scopeAccounts.metadata.address,
      oracleTwaps: scopeAccounts.twaps.address,
      oraclePrices: scopeAccounts.prices.address,
      oracleMappings: scopeAccounts.mappings.address,
      feedName: FEED_NAME,
    }, { programAddress: address(SCOPE_PROGRAM) }),
  ]);

  const priceBytes = Buffer.alloc(20);
  priceBytes.writeBigUInt64LE(1n, 0);
  priceBytes.writeBigUInt64LE(0n, 8);
  const scopeMapIx = toWeb3Ix(getUpdateMappingAndMetadataInstruction({
    admin: payerSigner,
    configuration,
    oracleMappings: scopeAccounts.mappings.address,
    tokensMetadata: scopeAccounts.metadata.address,
    oraclePrices: scopeAccounts.prices.address,
    oracleTwaps: scopeAccounts.twaps.address,
    feedName: FEED_NAME,
    updates: [{
      entryId: 0,
      updates: [
        { __kind: 'MappingConfig', priceType: 23, genericData: priceBytes },
        { __kind: 'MetadataName', fields: ['USDC'] },
        { __kind: 'MetadataMaxPriceAgeSlots', fields: [1_000_000n] },
      ],
    }],
  }, { programAddress: address(SCOPE_PROGRAM) }));
  // FixedPrice does not read a price account. Scope still requires the program id as that remaining account.
  scopeMapIx.keys.push({ pubkey: new PublicKey(SCOPE_PROGRAM), isSigner: false, isWritable: false });
  signatures.scopeMap = await sendIxs(connection, gate.rpc, payer, [scopeMapIx]);
  const scopeRefreshIx = toWeb3Ix(getRefreshPriceListInstruction({
    oraclePrices: scopeAccounts.prices.address,
    oracleMappings: scopeAccounts.mappings.address,
    oracleTwaps: scopeAccounts.twaps.address,
    instructionSysvarAccountInfo: address('Sysvar1nstructions1111111111111111111111111'),
    tokens: [0],
  }, { programAddress: address(SCOPE_PROGRAM) }));
  // Refresh requires one remaining account per token, even when the mapping account is unset.
  scopeRefreshIx.keys.push({ pubkey: new PublicKey(SCOPE_PROGRAM), isSigner: false, isWritable: false });
  signatures.scopeRefresh = await sendIxs(connection, gate.rpc, payer, [scopeRefreshIx]);

  const manager = new klend.KaminoManager(rpc, 400, address(KLEND_PROGRAM), undefined, undefined, address(FARMS_PROGRAM));
  const marketSize = klend.LendingMarket.layout.span + 8;
  const [marketAuthorityForInit] = await klend.lendingMarketAuthPda(marketAccount.address, address(KLEND_PROGRAM));
  if (!marketInfo) signatures.market = await sendIxs(connection, gate.rpc, payer, [
    getCreateAccountInstruction({
      payer: payerSigner,
      newAccount: marketAccount.signer,
      lamports: await rpc.getMinimumBalanceForRentExemption(BigInt(marketSize)).send(),
      space: marketSize,
      programAddress: address(KLEND_PROGRAM),
    }),
    klend.initLendingMarket(
      { quoteCurrency: Array(32).fill(0) },
      {
        lendingMarketOwner: payerSigner,
        lendingMarket: marketAccount.address,
        lendingMarketAuthority: marketAuthorityForInit,
        systemProgram: address('11111111111111111111111111111111'),
        rent: address('SysvarRent111111111111111111111111111111111'),
        instructionSysvarAccount: address('Sysvar1nstructions1111111111111111111111111'),
      },
      undefined,
      address(KLEND_PROGRAM),
    ),
  ], [marketAccount.keypair]);
  const market = { market: marketAccount.signer };

  const reserveKeypair = reserveAccount.signer;
  const assetConfig = new klend.AssetReserveConfig({
    mint: mintSigner.address,
    mintTokenProgram: TOKEN_PROGRAM_ADDRESS,
    tokenName: 'USDC',
    mintDecimals: 6,
    priceFeed: {
      scopePriceConfigAddress: scopeAccounts.prices.address,
      scopeChain: [0],
      scopeTwapChain: [],
    },
    loanToValuePct: 0,
    liquidationThresholdPct: 0,
    borrowRateCurve: new klend.BorrowRateCurve({
      points: [
        { utilizationRateBps: 0, borrowRateBps: 1 },
        ...Array(10).fill({ utilizationRateBps: 10000, borrowRateBps: 1 }),
      ],
    }),
    depositLimit: new Decimal(1_000_000),
    borrowLimit: new Decimal(0),
  });
  const reserve = await manager.addAssetToMarketIxs({
    admin: payerSigner,
    adminLiquiditySource: payerAta,
    marketAddress: market.market.address,
    assetConfig,
    reserveKeypair,
  });
  const reserveInfo = await connection.getAccountInfo(new PublicKey(reserveAccount.address));
  if (!reserveInfo) {
    signatures.reserveCreate = await sendIxs(
      connection,
      gate.rpc,
      payer,
      reserve.createReserveIxs,
      [reserveAccount.keypair],
    );
    for (const [index, update] of reserve.configUpdateIxs.entries()) {
      signatures[`reserveConfig${index}`] = await sendIxs(connection, gate.rpc, payer, [update.ix]);
    }
  }

  const reserveState = await klend.Reserve.fetch(rpc, reserve.reserveAddress, address(KLEND_PROGRAM));
  if (
    reserve.reserveAddress !== pins.reserve
    || reserveState.liquidity.supplyVault !== pins.liquiditySupply
    || reserveState.collateral.mintPubkey !== pins.collateralMint
  ) {
    throw new Error('created reserve accounts do not match the pre-build pins');
  }

  await confirmGenesis(gate.rpc);
  const programKey = program.programKeyPath;
  const programInfo = await connection.getAccountInfo(new PublicKey(program.programId));
  if (!programInfo) {
    const deployed = spawnSync('solana', [
      'program', 'deploy',
      join(ROOT, 'programs/veriyield-vault/target/deploy/veriyield_vault.so'),
      '--program-id', programKey,
      '--keypair', gate.keyPath,
      '--url', gate.rpc,
    ], { encoding: 'utf8', env: { ...process.env, PATH: `${homedir()}/.local/share/solana/install/active_release/bin:${process.env.PATH}` } });
    if (deployed.status !== 0) {
      throw new Error(deployed.stderr || deployed.stdout || 'program deploy failed');
    }
    signatures.deploy = (deployed.stdout.match(/Signature: (\S+)/) || [])[1] || 'deployed';
  } else {
    signatures.deploy = 'already-deployed';
  }

  const member2 = await loadOrCreateMember('member-2.json');
  const member3 = await loadOrCreateMember('member-3.json');
  const members = [payer, member2, member3];
  for (const member of [member2, member3]) {
    const balance = await connection.getBalance(member.publicKey);
    if (balance < 20_000_000) {
      signatures[`fund-${member.publicKey.toBase58()}`] = await sendIxs(connection, gate.rpc, payer, [
        require('@solana/web3.js').SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: member.publicKey,
          lamports: 30_000_000,
        }),
      ]);
    }
  }
  const savedSquads = loadSavedSquads();
  const adminSquad = savedSquads.admin || await createSquads(connection, gate.rpc, payer, members.map((item) => item.publicKey), 0, 'admin');
  const upgradeSquad = savedSquads.upgrade || await createSquads(connection, gate.rpc, payer, members.map((item) => item.publicKey), 72 * 60 * 60, 'upgrade');
  saveSquads({ admin: adminSquad, upgrade: upgradeSquad });
  signatures.adminSquad = adminSquad.signature || 'already-created';
  signatures.upgradeSquad = upgradeSquad.signature || 'already-created';

  const programId = new PublicKey(program.programId);
  const mint = new PublicKey(pins.usdcMint);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), mint.toBuffer()], programId);
  const [vaultAuthority] = PublicKey.findProgramAddressSync([Buffer.from('authority'), mint.toBuffer()], programId);
  const [shareMint] = PublicKey.findProgramAddressSync([Buffer.from('share-mint'), mint.toBuffer()], programId);
  const [vaultUsdc] = PublicKey.findProgramAddressSync([Buffer.from('vault-usdc'), mint.toBuffer()], programId);
  const [deadShares] = PublicKey.findProgramAddressSync([Buffer.from('dead-shares'), mint.toBuffer()], programId);
  const [vaultCtoken] = PublicKey.findProgramAddressSync([Buffer.from('vault-ctoken'), mint.toBuffer()], programId);
  const [programData] = PublicKey.findProgramAddressSync([programId.toBuffer()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'));
  const idl = JSON.parse(readFileSync(join(ROOT, 'programs/veriyield-vault/target/idl/veriyield_vault.json'), 'utf8'));
  const initDisc = Buffer.from(idl.instructions.find((ix) => ix.name === 'initialize_vault').discriminator);
  const initData = Buffer.concat([
    initDisc,
    new PublicKey(pins.market).toBuffer(),
    new PublicKey(pins.reserve).toBuffer(),
    u64(5_000_000n),
  ]);
  const vaultInfo = await connection.getAccountInfo(vault);
  if (!vaultInfo) signatures.initialize = await sendIxs(connection, gate.rpc, payer, [
    new TransactionInstruction({
      programId,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: new PublicKey(adminSquad.vaultPda), isSigner: false, isWritable: false },
        { pubkey: new PublicKey(adminSquad.multisigPda), isSigner: false, isWritable: false },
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
      data: initData,
    }),
  ]);

  const ctokenDisc = Buffer.from(idl.instructions.find((ix) => ix.name === 'init_vault_ctoken').discriminator);
  const ctokenIx = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: new PublicKey(adminSquad.vaultPda), isSigner: true, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: vaultAuthority, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(pins.reserve), isSigner: false, isWritable: false },
      { pubkey: vaultCtoken, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(pins.collateralMint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(TOKEN_PROGRAM_ADDRESS), isSigner: false, isWritable: false },
      { pubkey: new PublicKey('11111111111111111111111111111111'), isSigner: false, isWritable: false },
    ],
    data: ctokenDisc,
  });
  const adminVaultBalance = await connection.getBalance(new PublicKey(adminSquad.vaultPda));
  if (adminVaultBalance < 5_000_000) {
    signatures.fundAdminVault = await sendIxs(connection, gate.rpc, payer, [
      require('@solana/web3.js').SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: new PublicKey(adminSquad.vaultPda),
        lamports: 20_000_000,
      }),
    ]);
  }
  const ctokenInfo = await connection.getAccountInfo(vaultCtoken);
  if (!ctokenInfo) signatures.initCtoken = await squadsExecute(connection, gate.rpc, payer, members, adminSquad, [ctokenIx]);

  const rehearsal = {
    cluster: 'devnet',
    programId: programId.toBase58(),
    mint: pins.usdcMint,
    vault: vault.toBase58(),
    vaultAuthority: vaultAuthority.toBase58(),
    shareMint: shareMint.toBase58(),
    vaultUsdc: vaultUsdc.toBase58(),
    vaultCtoken: vaultCtoken.toBase58(),
    adminSquad,
    upgradeSquad,
    guardian: payer.publicKey.toBase58(),
    members: members.map((item) => item.publicKey.toBase58()),
    devnetOnlyMembers: 'The throwaway devnet key and two fresh throwaway keys stand in as the 2-of-3 members. This is devnet-only.',
    pins,
    scopeTwaps: scopeAccounts.twaps.address,
    scopeMappings: scopeAccounts.mappings.address,
  };
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(join(KEY_DIR, 'devnet-rehearsal.json'), `${JSON.stringify(rehearsal, null, 2)}\n`);
  return { signatures, pins, rehearsal };
}

function buildDevnetVault(program) {
  const built = spawnSync('npm', ['run', 'build:vault:devnet'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      VAULT_DEVNET_PINS: join(ROOT, 'programs/veriyield-vault/devnet-pins.json'),
      VAULT_DEVNET_PROGRAM_ID: program.programId,
    },
  });
  if (built.status !== 0) {
    throw new Error(built.stderr || built.stdout || 'devnet vault build failed');
  }
  const builtIdl = JSON.parse(readFileSync(join(ROOT, 'programs/veriyield-vault/target/idl/veriyield_vault.json'), 'utf8'));
  if (builtIdl.address !== program.programId) {
    throw new Error('devnet build program id does not match the program keypair');
  }
  if (!builtIdl.instructions?.some((ix) => ix.name === 'devnet_set_rebalance_limits')) {
    throw new Error('devnet build IDL is missing devnet_set_rebalance_limits');
  }
}

function u64(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value));
  return buf;
}

function squadsFile() {
  return join(KEY_DIR, 'setup-squads.json');
}

function loadSavedSquads() {
  const path = squadsFile();
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8'));
}

function saveSquads(squads) {
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(squadsFile(), `${JSON.stringify(squads, null, 2)}\n`, { mode: 0o600 });
}

function accountFile() {
  return join(KEY_DIR, 'setup-accounts.json');
}

async function loadSavedAccounts() {
  const path = accountFile();
  if (!existsSync(path)) return {};
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const loaded = {};
  for (const [name, secret] of Object.entries(raw)) {
    const keypair = Keypair.fromSecretKey(Uint8Array.from(secret));
    const signer = await createKeyPairSignerFromBytes(keypair.secretKey);
    loaded[name] = { keypair, signer, address: signer.address };
  }
  return loaded;
}

function saveAccounts(accounts) {
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  const path = accountFile();
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  for (const [name, account] of Object.entries(accounts)) {
    if (account.keypair) raw[name] = Array.from(account.keypair.secretKey);
  }
  writeFileSync(path, JSON.stringify(raw), { mode: 0o600 });
}

async function resumeFromChain(connection) {
  const pinsPath = join(ROOT, 'programs/veriyield-vault/devnet-pins.json');
  if (!existsSync(pinsPath)) return null;
  const pins = JSON.parse(readFileSync(pinsPath, 'utf8'));
  const mintInfo = await connection.getAccountInfo(new PublicKey(pins.usdcMint));
  const pricesInfo = await connection.getAccountInfo(new PublicKey(pins.scopePrices));
  if (!mintInfo || !pricesInfo) return null;
  const [configuration] = await getProgramDerivedAddress({
    programAddress: address(SCOPE_PROGRAM),
    seeds: [Buffer.from('conf'), Buffer.from(FEED_NAME)],
  });
  const configInfo = await connection.getAccountInfo(new PublicKey(configuration));
  if (!configInfo) return null;
  const data = configInfo.data;
  const readKey = (offset) => new PublicKey(data.subarray(offset, offset + 32)).toBase58();
  const placeholder = (value) => ({ keypair: null, signer: { address: value }, address: value });
  return {
    mint: placeholder(pins.usdcMint),
    mappings: placeholder(readKey(8 + 32)),
    prices: placeholder(pins.scopePrices),
    metadata: placeholder(readKey(8 + 32 * 3)),
    twaps: placeholder(readKey(8 + 32 * 4)),
  };
}

async function newSigner() {
  const keypair = Keypair.generate();
  const signer = await createKeyPairSignerFromBytes(keypair.secretKey);
  return { keypair, signer, address: signer.address };
}

async function loadOrCreateMember(name) {
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  const path = join(KEY_DIR, name);
  try {
    return Keypair.fromSecretKey(loadKeypairBytes(path));
  } catch {
    const created = Keypair.generate();
    writeFileSync(path, JSON.stringify(Array.from(created.secretKey)), { mode: 0o600 });
    return created;
  }
}

async function main() {
  const gate = await assertDevnetReady({ send: SEND, label: 'setup' });
  const program = resolveProgramId();
  const rentEstimate = estimate();
  if (!SEND) {
    console.log(JSON.stringify({
      dryRun: true,
      cluster: gate.cluster,
      genesis: gate.genesis,
      keyPresent: true,
      programId: program.programId,
      pinsFile: 'programs/veriyield-vault/devnet-pins.json',
      pinsWritten: false,
      rent: rentEstimate,
      steps: plan(),
    }, null, 2));
    return;
  }
  const result = await sendSetup(gate, program);
  console.log(JSON.stringify({
    dryRun: false,
    cluster: gate.cluster,
    genesis: gate.genesis,
    pinsWritten: true,
    signatures: result.signatures,
    programId: result.rehearsal.programId,
  }, null, 2));
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
