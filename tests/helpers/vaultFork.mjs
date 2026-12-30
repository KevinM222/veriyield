// LiteSVM helpers for the VeriYield Solana vault. Uses the committed Kamino
// fork fixtures. Tests never talk to a public RPC and never use a real key.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FailedTransactionMetadata } from 'litesvm';
import {
  AccountRole,
  address,
  compileTransaction,
  generateKeyPairSigner,
  getAddressEncoder,
  getAddressDecoder,
  getProgramDerivedAddress,
  lamports,
  signTransaction,
} from '@solana/kit';
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenInstruction,
  getTransferInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { Reserve } from '@kamino-finance/klend-sdk';
import { ctokensToLiquidity } from '../../app/solana/_lib/vaultMath.js';
import { prepareKaminoPreview, resetSimulateCache } from '../../app/api/kamino-simulate/_lib/simulate.js';
import { resetKaminoMarketCache } from '../../app/api/kamino-market.js';
import { KLEND_PROGRAM_ID, SCOPE_PROGRAM_ID } from '../../app/solana/_lib/kaminoSimulateInput.js';
import { buildVersionedMessage, simulationResourceLimits } from '../../app/solana/_lib/txMessage.js';
import {
  USDC_COLLATERAL_MINT,
  USDC_LIQUIDITY_VAULT,
  USDC_MINT,
  USDC_RESERVE,
  drainReserveLiquidity,
  fundEphemeralWallet,
  installForkFetch,
  loadForkSvm,
  setTokenAmount,
  startForkRpc,
  tokenAmount,
} from './kaminoFork.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const VAULT_PROGRAM_ID = 'Hg8sRWsUU5BsY2S3BJ3AwzwkesysVYjZTY6vR12QNQUL';
export const KAMINO_MAIN_MARKET = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
export const KAMINO_MARKET_AUTHORITY = '9DrvZvyWh1HuAoZxvYWMvkf2XCzryCpGgHqrMjyDWpmo';
export const SCOPE_PRICES = '3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH';
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111';
export const INSTRUCTIONS_SYSVAR = 'Sysvar1nstructions1111111111111111111111111';

const IDL = JSON.parse(
  readFileSync(join(ROOT, 'programs', 'veriyield-vault', 'target', 'idl', 'veriyield_vault.json'), 'utf8'),
);
const PROGRAM_SO = readFileSync(join(ROOT, 'programs', 'veriyield-vault', 'target', 'deploy', 'veriyield_vault.so'));

const IX = Object.fromEntries(IDL.instructions.map((ix) => [ix.name, ix]));
export const VAULT_ERRORS = Object.fromEntries(IDL.errors.map((err) => [err.name, err.code]));

function u64le(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value));
  return buf;
}

function pubkeyBytes(value) {
  return Buffer.from(getAddressEncoder().encode(address(value)));
}

async function pda(seeds) {
  const [addr] = await getProgramDerivedAddress({
    programAddress: address(VAULT_PROGRAM_ID),
    seeds,
  });
  return addr;
}

export async function deriveVaultAddresses() {
  const mint = pubkeyBytes(USDC_MINT);
  return {
    vault: await pda([Buffer.from('vault'), mint]),
    authority: await pda([Buffer.from('authority'), mint]),
    shareMint: await pda([Buffer.from('share-mint'), mint]),
    vaultUsdc: await pda([Buffer.from('vault-usdc'), mint]),
    vaultCtoken: await pda([Buffer.from('vault-ctoken'), mint]),
    deadShares: await pda([Buffer.from('dead-shares'), mint]),
  };
}

export const ACTION_SET_KEEPER = 0;
export const ACTION_SET_GUARDIAN = 1;
export const ACTION_INCREASE_DEPOSIT_CAP = 2;
export const ACTION_SET_REBALANCE_LIMITS = 3;
export const ACTION_UNPAUSE = 4;
export const ACTION_SET_ADMIN = 5;
export const CONFIG_DELAY_SECS = 72 * 3600;
export const DEPOSIT_DELAY_SECS = 48 * 3600;
export const SYSTEM_PROGRAM_ID = SYSTEM_PROGRAM;

export async function proposalAddress(vault, action) {
  return pda([Buffer.from('proposal'), pubkeyBytes(vault), Buffer.from([action])]);
}

export function readWindowMoved(svm, vault) {
  const data = Buffer.from(svm.getAccount(address(vault)).data);
  return data.readBigUInt64LE(270);
}

function role(writable, signer) {
  if (writable && signer) return AccountRole.WRITABLE_SIGNER;
  if (signer) return AccountRole.READONLY_SIGNER;
  if (writable) return AccountRole.WRITABLE;
  return AccountRole.READONLY;
}

function vaultIx(name, accounts, data = Buffer.alloc(0)) {
  const spec = IX[name];
  if (!spec) throw new Error(`unknown vault instruction ${name}`);
  return {
    programAddress: address(VAULT_PROGRAM_ID),
    accounts: spec.accounts.map((meta) => ({
      address: address(accounts[meta.name]),
      role: role(Boolean(meta.writable), Boolean(meta.signer)),
    })),
    data: Uint8Array.from(Buffer.concat([Buffer.from(spec.discriminator), data])),
  };
}

function litesvmError(result) {
  const err = result.err();
  const logs = result.meta()?.logs?.() || [];
  if (err && typeof err === 'object' && typeof err.index === 'number' && typeof err.err === 'function') {
    const inner = err.err();
    if (inner && typeof inner.code === 'number') {
      return { err: { InstructionError: [err.index, { Custom: inner.code }] }, logs };
    }
    return { err: { InstructionError: [err.index, String(inner)] }, logs };
  }
  return { err: String(err), logs };
}

export function customErrorCode(error) {
  const custom = error?.svmErr?.InstructionError?.[1]?.Custom;
  return typeof custom === 'number' ? custom : null;
}

export async function sendIxs(svm, payer, instructions, extraSigners = []) {
  const message = buildVersionedMessage({
    version: 0,
    feePayer: payer.address,
    instructions,
    lifetime: { blockhash: svm.latestBlockhash(), lastValidBlockHeight: Number(svm.getClock().slot) + 150 },
    ...simulationResourceLimits(0),
    computeUnitLimit: 1_400_000,
  });
  const signed = await signTransaction([payer.keyPair, ...extraSigners.map((s) => s.keyPair)], compileTransaction(message));
  const sent = svm.sendTransaction(signed);
  if (sent instanceof FailedTransactionMetadata) {
    const decoded = litesvmError(sent);
    const error = new Error(`vault transaction failed: ${JSON.stringify(decoded.err)}`);
    error.logs = decoded.logs;
    error.svmErr = decoded.err;
    svm.expireBlockhash();
    throw error;
  }
  svm.expireBlockhash();
  return sent;
}

async function scopeRefreshIx(rpcUrl, wallet) {
  resetSimulateCache();
  resetKaminoMarketCache();
  const prepared = await prepareKaminoPreview({
    wallet: wallet.address,
    action: 'deposit',
    reserve: USDC_RESERVE,
    amount: '1',
  }, [rpcUrl], Date.now() + 45_000);
  if (!prepared.ok) throw new Error(`scope refresh build failed: ${prepared.error}`);
  const index = prepared.labels.indexOf('refreshScopePrices');
  if (index < 0) throw new Error('scope refresh instruction missing');
  return prepared.instructions[index];
}

function programDataAddress(svm, programId) {
  const program = svm.getAccount(address(programId));
  return getAddressDecoder().decode(Buffer.from(program.data).subarray(4, 36));
}

function setUpgradeAuthority(svm, programId, authority) {
  const programData = programDataAddress(svm, programId);
  const encoded = svm.getAccount(programData);
  const data = Buffer.from(encoded.data);
  data[12] = 1;
  pubkeyBytes(authority).copy(data, 13);
  svm.setAccount({
    address: programData,
    data,
    executable: false,
    lamports: encoded.lamports,
    programAddress: encoded.programAddress,
    space: data.length,
  });
}

export async function setupVaultFork({ depositCap = 50_000_000_000n, initialize = true } = {}) {
  const { svm, meta } = loadForkSvm();
  svm.addProgram(address(VAULT_PROGRAM_ID), PROGRAM_SO);
  const restoreFetch = installForkFetch(meta);
  const rpc = await startForkRpc(svm, meta);
  const admin = await generateKeyPairSigner();
  setUpgradeAuthority(svm, VAULT_PROGRAM_ID, admin.address);
  const guardian = await generateKeyPairSigner();
  svm.airdrop(admin.address, lamports(5_000_000_000n));
  svm.airdrop(guardian.address, lamports(1_000_000_000n));
  const pdas = await deriveVaultAddresses();
  if (!initialize) {
    return {
      svm,
      meta,
      rpc,
      admin,
      guardian,
      pdas,
      restoreFetch,
      async close() {
        restoreFetch();
        await rpc.close();
      },
    };
  }

  await sendIxs(svm, admin, [
    vaultIx('initialize_vault', {
      upgrade_authority: admin.address,
      admin: admin.address,
      admin_multisig: guardian.address,
      guardian: guardian.address,
      program: VAULT_PROGRAM_ID,
      program_data: programDataAddress(svm, VAULT_PROGRAM_ID),
      usdc_mint: USDC_MINT,
      vault: pdas.vault,
      vault_authority: pdas.authority,
      share_mint: pdas.shareMint,
      vault_usdc: pdas.vaultUsdc,
      dead_shares: pdas.deadShares,
      token_program: TOKEN_PROGRAM_ADDRESS,
      system_program: SYSTEM_PROGRAM,
      rent: RENT_SYSVAR,
    }, Buffer.concat([
      pubkeyBytes(KAMINO_MAIN_MARKET),
      pubkeyBytes(USDC_RESERVE),
      u64le(depositCap),
    ])),
  ]);

  await sendIxs(svm, admin, [
    vaultIx('init_vault_ctoken', {
      admin: admin.address,
      vault: pdas.vault,
      vault_authority: pdas.authority,
      reserve: USDC_RESERVE,
      vault_ctoken: pdas.vaultCtoken,
      collateral_mint: USDC_COLLATERAL_MINT,
      token_program: TOKEN_PROGRAM_ADDRESS,
      system_program: SYSTEM_PROGRAM,
    }),
  ]);

  const keeper = await generateKeyPairSigner();
  svm.airdrop(keeper.address, lamports(1_000_000_000n));
  const setupCtx = { svm, admin, guardian, pdas };
  await vaultProposeConfig(setupCtx, ACTION_SET_REBALANCE_LIMITS, SYSTEM_PROGRAM, 50_000_000_000n, 1_000_000n);
  warpClock(svm, CONFIG_DELAY_SECS);
  await vaultExecuteConfig(setupCtx, ACTION_SET_REBALANCE_LIMITS);

  return {
    svm,
    meta,
    rpc,
    admin,
    guardian,
    keeper,
    pdas,
    restoreFetch,
    async close() {
      restoreFetch();
      await rpc.close();
    },
  };
}

export async function initializeVault(ctx, upgradeAuthority = ctx.admin, admin = ctx.admin) {
  return sendIxs(ctx.svm, upgradeAuthority, [
    vaultIx('initialize_vault', {
      upgrade_authority: upgradeAuthority.address,
      admin: admin.address,
      admin_multisig: ctx.guardian.address,
      guardian: ctx.guardian.address,
      program: VAULT_PROGRAM_ID,
      program_data: programDataAddress(ctx.svm, VAULT_PROGRAM_ID),
      usdc_mint: USDC_MINT,
      vault: ctx.pdas.vault,
      vault_authority: ctx.pdas.authority,
      share_mint: ctx.pdas.shareMint,
      vault_usdc: ctx.pdas.vaultUsdc,
      dead_shares: ctx.pdas.deadShares,
      token_program: TOKEN_PROGRAM_ADDRESS,
      system_program: SYSTEM_PROGRAM,
      rent: RENT_SYSVAR,
    }, Buffer.concat([
      pubkeyBytes(KAMINO_MAIN_MARKET),
      pubkeyBytes(USDC_RESERVE),
      u64le(50_000_000_000n),
    ])),
  ]);
}

export async function createVaultUser(ctx, usdcAmount) {
  const funded = await fundEphemeralWallet(ctx.svm, usdcAmount);
  const [shareAta] = await findAssociatedTokenPda({
    owner: funded.wallet.address,
    mint: address(ctx.pdas.shareMint),
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  await sendIxs(ctx.svm, funded.wallet, [
    getCreateAssociatedTokenInstruction({
      payer: funded.wallet,
      ata: shareAta,
      owner: funded.wallet.address,
      mint: address(ctx.pdas.shareMint),
    }),
  ]);
  return { ...funded, shareAta };
}

function userAccounts(ctx, user) {
  return {
    user: user.wallet.address,
    vault: ctx.pdas.vault,
    vault_authority: ctx.pdas.authority,
    share_mint: ctx.pdas.shareMint,
    vault_usdc: ctx.pdas.vaultUsdc,
    vault_ctoken: ctx.pdas.vaultCtoken,
    user_usdc: user.ata,
    user_shares: user.shareAta,
    klend_program: KLEND_PROGRAM_ID,
    reserve: USDC_RESERVE,
    lending_market: KAMINO_MAIN_MARKET,
    lending_market_authority: KAMINO_MARKET_AUTHORITY,
    liquidity_mint: USDC_MINT,
    liquidity_supply: USDC_LIQUIDITY_VAULT,
    collateral_mint: USDC_COLLATERAL_MINT,
    scope_prices: SCOPE_PRICES,
    instructions_sysvar: INSTRUCTIONS_SYSVAR,
    token_program: TOKEN_PROGRAM_ADDRESS,
  };
}

function keeperRebalanceAccounts(ctx, caller, overrides = {}) {
  return {
    caller: caller.address,
    vault: ctx.pdas.vault,
    vault_authority: ctx.pdas.authority,
    vault_usdc: ctx.pdas.vaultUsdc,
    vault_ctoken: ctx.pdas.vaultCtoken,
    klend_program: KLEND_PROGRAM_ID,
    reserve: USDC_RESERVE,
    lending_market: KAMINO_MAIN_MARKET,
    lending_market_authority: KAMINO_MARKET_AUTHORITY,
    liquidity_mint: USDC_MINT,
    liquidity_supply: USDC_LIQUIDITY_VAULT,
    collateral_mint: USDC_COLLATERAL_MINT,
    scope_prices: SCOPE_PRICES,
    instructions_sysvar: INSTRUCTIONS_SYSVAR,
    token_program: TOKEN_PROGRAM_ADDRESS,
    ...overrides,
  };
}

function adminLiquidityAccounts(ctx, overrides = {}) {
  return {
    admin: ctx.admin.address,
    vault: ctx.pdas.vault,
    vault_authority: ctx.pdas.authority,
    vault_usdc: ctx.pdas.vaultUsdc,
    vault_ctoken: ctx.pdas.vaultCtoken,
    klend_program: KLEND_PROGRAM_ID,
    reserve: USDC_RESERVE,
    lending_market: KAMINO_MAIN_MARKET,
    lending_market_authority: KAMINO_MARKET_AUTHORITY,
    liquidity_mint: USDC_MINT,
    liquidity_supply: USDC_LIQUIDITY_VAULT,
    collateral_mint: USDC_COLLATERAL_MINT,
    scope_prices: SCOPE_PRICES,
    instructions_sysvar: INSTRUCTIONS_SYSVAR,
    token_program: TOKEN_PROGRAM_ADDRESS,
    ...overrides,
  };
}

export function touchScopePrices(svm) {
  const scope = address(SCOPE_PRICES);
  const encoded = svm.getAccount(scope);
  const data = Buffer.from(encoded.data);
  const clock = svm.getClock();
  for (let index = 0; index < 512; index += 1) {
    const offset = 40 + index * 56;
    if (offset + 56 > data.length) break;
    data.writeBigUInt64LE(BigInt(clock.slot), offset + 16);
    data.writeBigInt64LE(BigInt(clock.unixTimestamp), offset + 24);
  }
  svm.setAccount({
    address: scope,
    data,
    executable: false,
    lamports: encoded.lamports,
    programAddress: encoded.programAddress,
    space: data.length,
  });
}

async function withScope(ctx, wallet, ix) {
  touchScopePrices(ctx.svm);
  const refresh = await scopeRefreshIx(ctx.rpc.url, wallet);
  return [refresh, ix];
}

export async function vaultDeposit(ctx, user, assets, minSharesOut = 0n, { refreshScope = true } = {}) {
  const ix = vaultIx('deposit', userAccounts(ctx, user), Buffer.concat([u64le(assets), u64le(minSharesOut)]));
  if (!refreshScope) return sendIxs(ctx.svm, user.wallet, [ix]);
  return sendIxs(ctx.svm, user.wallet, await withScope(ctx, user.wallet, ix));
}

export function setScopePriceAge(svm, ageSecs) {
  const scope = address(SCOPE_PRICES);
  const encoded = svm.getAccount(scope);
  const data = Buffer.from(encoded.data);
  const clock = svm.getClock();
  const timestamp = BigInt(clock.unixTimestamp) - BigInt(ageSecs);
  for (let index = 0; index < 512; index += 1) {
    const offset = 40 + index * 56;
    if (offset + 56 > data.length) break;
    data.writeBigInt64LE(timestamp, offset + 24);
  }
  svm.setAccount({
    address: scope,
    data,
    executable: false,
    lamports: encoded.lamports,
    programAddress: encoded.programAddress,
    space: data.length,
  });
}

export async function vaultWithdraw(ctx, user, assets, maxSharesIn = 2n ** 64n - 1n) {
  const ix = vaultIx('withdraw', userAccounts(ctx, user), Buffer.concat([u64le(assets), u64le(maxSharesIn)]));
  return sendIxs(ctx.svm, user.wallet, await withScope(ctx, user.wallet, ix));
}

export async function patchReserveStoredAddress(svm, currentAddress, nextAddress) {
  const reserveAddress = address(USDC_RESERVE);
  const encoded = svm.getAccount(reserveAddress);
  const data = Buffer.from(encoded.data);
  const current = Buffer.from(getAddressEncoder().encode(address(currentAddress)));
  const next = Buffer.from(getAddressEncoder().encode(address(nextAddress)));
  const offset = data.indexOf(current);
  if (offset < 0) throw new Error(`reserve field ${currentAddress} not found`);
  next.copy(data, offset);
  svm.setAccount({
    address: reserveAddress,
    data,
    executable: false,
    lamports: encoded.lamports,
    programAddress: encoded.programAddress,
  });
}

export async function vaultRedeem(ctx, user, shares, minAssetsOut = 0n) {
  const ix = vaultIx('redeem', userAccounts(ctx, user), Buffer.concat([u64le(shares), u64le(minAssetsOut)]));
  return sendIxs(ctx.svm, user.wallet, await withScope(ctx, user.wallet, ix));
}

export async function vaultInvest(ctx, amount, signer = ctx.admin, overrides = {}) {
  const accounts = adminLiquidityAccounts(ctx, { admin: signer.address, ...overrides });
  const ix = vaultIx('invest_idle', accounts, u64le(amount));
  return sendIxs(ctx.svm, signer, await withScope(ctx, signer, ix));
}

export async function vaultDivest(ctx, amount) {
  const ix = vaultIx('divest', adminLiquidityAccounts(ctx), u64le(amount));
  return sendIxs(ctx.svm, ctx.admin, await withScope(ctx, ctx.admin, ix));
}

export async function vaultProposeConfig(ctx, action, pubkeyValue, u64a = 0n, u64b = 0n, signer = ctx.admin) {
  const proposal = await proposalAddress(ctx.pdas.vault, action);
  const data = Buffer.concat([
    Buffer.from([action]),
    pubkeyBytes(pubkeyValue),
    u64le(u64a),
    u64le(u64b),
  ]);
  return sendIxs(ctx.svm, signer, [
    vaultIx('propose_config', {
      admin: signer.address,
      vault: ctx.pdas.vault,
      proposal,
      system_program: SYSTEM_PROGRAM,
    }, data),
  ]);
}

export async function vaultExecuteConfig(ctx, action, signer = ctx.admin) {
  const proposal = await proposalAddress(ctx.pdas.vault, action);
  return sendIxs(ctx.svm, signer, [
    vaultIx('execute_config', {
      admin: signer.address,
      vault: ctx.pdas.vault,
      proposal,
      admin_multisig: ctx.guardian.address,
    }, Buffer.from([action])),
  ]);
}

export async function vaultCancelConfig(ctx, action, signer = ctx.admin) {
  const proposal = await proposalAddress(ctx.pdas.vault, action);
  return sendIxs(ctx.svm, signer, [
    vaultIx('cancel_config', {
      admin: signer.address,
      vault: ctx.pdas.vault,
      proposal,
    }, Buffer.from([action])),
  ]);
}

export async function vaultSetKeeper(ctx, keeperAddress) {
  await vaultProposeConfig(ctx, ACTION_SET_KEEPER, keeperAddress);
  warpClock(ctx.svm, CONFIG_DELAY_SECS);
  return vaultExecuteConfig(ctx, ACTION_SET_KEEPER);
}

export async function vaultRemoveKeeper(ctx, signer = ctx.guardian) {
  return sendIxs(ctx.svm, signer, [
    vaultIx('remove_keeper', { guardian: signer.address, vault: ctx.pdas.vault }),
  ]);
}

export async function vaultSetRebalanceLimits(ctx, maxPerCall, minIdleBuffer) {
  await vaultProposeConfig(ctx, ACTION_SET_REBALANCE_LIMITS, SYSTEM_PROGRAM, maxPerCall, minIdleBuffer);
  warpClock(ctx.svm, CONFIG_DELAY_SECS);
  return vaultExecuteConfig(ctx, ACTION_SET_REBALANCE_LIMITS);
}

export async function vaultLowerDepositCap(ctx, depositCap) {
  return sendIxs(ctx.svm, ctx.admin, [
    vaultIx('set_deposit_cap', { admin: ctx.admin.address, vault: ctx.pdas.vault }, u64le(depositCap)),
  ]);
}

export async function vaultKeeperRebalance(ctx, direction, amount, signer = ctx.keeper, overrides = {}) {
  const ix = vaultIx(
    'keeper_rebalance',
    keeperRebalanceAccounts(ctx, signer, overrides),
    Buffer.concat([Buffer.from([direction]), u64le(amount)]),
  );
  return sendIxs(ctx.svm, signer, await withScope(ctx, signer, ix));
}

export const REBALANCE_INVEST = 0;
export const REBALANCE_DIVEST = 1;

export async function vaultPause(ctx) {
  return sendIxs(ctx.svm, ctx.guardian, [
    vaultIx('pause', { guardian: ctx.guardian.address, vault: ctx.pdas.vault }),
  ]);
}

export async function vaultUnpause(ctx) {
  await vaultProposeConfig(ctx, ACTION_UNPAUSE, SYSTEM_PROGRAM);
  warpClock(ctx.svm, DEPOSIT_DELAY_SECS);
  return vaultExecuteConfig(ctx, ACTION_UNPAUSE);
}

export async function donateUsdc(ctx, user, amount) {
  return sendIxs(ctx.svm, user.wallet, [
    getTransferInstruction({
      source: user.ata,
      destination: address(ctx.pdas.vaultUsdc),
      authority: user.wallet,
      amount,
    }),
  ]);
}

// Credit the vault cToken account from outside deposit, withdraw, and
// rebalance. The app's Kamino deposit locks collateral in an obligation, so
// the fork writes the donated balance onto the vault account directly.
export async function donateCtokens(ctx, _user, ctokenAmount) {
  if (ctokenAmount <= 0n) throw new Error('cToken donation must be positive');
  const before = tokenAmount(ctx.svm, ctx.pdas.vaultCtoken);
  setTokenAmount(ctx.svm, ctx.pdas.vaultCtoken, before + ctokenAmount);
  const after = tokenAmount(ctx.svm, ctx.pdas.vaultCtoken);
  if (after !== before + ctokenAmount) throw new Error('cToken donation did not land');
  return ctokenAmount;
}

const RESERVE_BORROWED_SF_OFFSET = 232;

export function readKaminoBorrowed(svm) {
  const data = Buffer.from(svm.getAccount(address(USDC_RESERVE)).data);
  const low = data.readBigUInt64LE(RESERVE_BORROWED_SF_OFFSET);
  const high = data.readBigUInt64LE(RESERVE_BORROWED_SF_OFFSET + 8);
  return low + (high << 64n);
}

export function writeKaminoBorrowed(svm, borrowed) {
  const reserve = address(USDC_RESERVE);
  const encoded = svm.getAccount(reserve);
  const data = Buffer.from(encoded.data);
  const mask = (1n << 64n) - 1n;
  data.writeBigUInt64LE(borrowed & mask, RESERVE_BORROWED_SF_OFFSET);
  data.writeBigUInt64LE(borrowed >> 64n, RESERVE_BORROWED_SF_OFFSET + 8);
  svm.setAccount({
    address: reserve,
    data,
    executable: false,
    lamports: encoded.lamports,
    programAddress: encoded.programAddress,
    space: data.length,
  });
}

export function shiftKaminoMark(svm, direction) {
  const borrowed = readKaminoBorrowed(svm);
  const delta = borrowed / 20n + 1n;
  const next = direction === 'down'
    ? (borrowed > delta ? borrowed - delta : 1n)
    : borrowed + delta;
  writeKaminoBorrowed(svm, next);
}

export function readAccountedAssets(svm, vault) {
  return Buffer.from(svm.getAccount(address(vault)).data).readBigUInt64LE(318);
}

export function readLiveAssets(svm, pdas) {
  const idle = tokenAmount(svm, pdas.vaultUsdc);
  const ctokens = tokenAmount(svm, pdas.vaultCtoken);
  if (ctokens === 0n) return idle;
  const reserve = Reserve.decode(Buffer.from(svm.getAccount(address(USDC_RESERVE)).data));
  const available = BigInt(reserve.liquidity.totalAvailableAmount.toString());
  const borrowed = BigInt(reserve.liquidity.borrowedAmountSf.toString()) >> 60n;
  const protocol = BigInt(reserve.liquidity.accumulatedProtocolFeesSf.toString()) >> 60n;
  const referrer = BigInt(reserve.liquidity.accumulatedReferrerFeesSf.toString()) >> 60n;
  const pending = BigInt(reserve.liquidity.pendingReferrerFeesSf.toString()) >> 60n;
  const total = available + borrowed - protocol - referrer - pending;
  const supply = BigInt(reserve.collateral.mintTotalSupply.toString());
  return idle + ctokensToLiquidity(ctokens, total < 0n ? 0n : total, supply);
}

export function warpClock(svm, seconds) {
  const clock = svm.getClock();
  clock.unixTimestamp = clock.unixTimestamp + BigInt(seconds);
  clock.slot = clock.slot + BigInt(seconds) * 2n;
  svm.setClock(clock);
}

export {
  USDC_COLLATERAL_MINT,
  USDC_LIQUIDITY_VAULT,
  USDC_MINT,
  USDC_RESERVE,
  drainReserveLiquidity,
  tokenAmount,
  KLEND_PROGRAM_ID,
  SCOPE_PROGRAM_ID,
};
