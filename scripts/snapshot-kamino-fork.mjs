// One-off mainnet snapshot for the Kamino LiteSVM fork tests.
// Reads SOLANA_RPC_URL. Does not send transactions. CI uses the committed fixtures.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { address, createSolanaRpc, generateKeyPairSigner } from '@solana/kit';
import { fetchAllMaybeAddressLookupTable } from '@solana-program/address-lookup-table';
import {
  KLEND_PROGRAM_ID,
  SCOPE_PROGRAM_ID,
  KAMINO_MAIN_MARKET,
} from '../app/solana/_lib/kaminoSimulateInput.js';
import { catalogPaths, resolveKaminoOrigin } from '../app/solana/_lib/kaminoSource.js';
import { prepareKaminoPreview, resetSimulateCache } from '../app/api/kamino-simulate/_lib/simulate.js';
import { resetKaminoMarketCache } from '../app/api/kamino-market.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'fixtures', 'kamino-fork');
const USDC_RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SCOPE_FEED = '3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH';
const FARMS_PROGRAM_ID = 'FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr';
const UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const PROGRAMS = [KLEND_PROGRAM_ID, SCOPE_PROGRAM_ID, FARMS_PROGRAM_ID];
const CLOCK_SYSVAR = 'SysvarC1ock11111111111111111111111111111111';
const INSTRUCTIONS_SYSVAR = 'Sysvar1nstructions1111111111111111111111111';
const RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111';

function rpcUrl() {
  const raw = process.env.SOLANA_RPC_URL;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('SOLANA_RPC_URL is required to snapshot fixtures');
  }
  return raw.trim();
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetry(fn, label) {
  let last;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      const wait = Math.min(500 * (2 ** (attempt - 1)), 8_000);
      console.error(`${label} attempt ${attempt} failed: ${error.message || error}`);
      await sleep(wait);
    }
  }
  throw last;
}

async function loadCatalog() {
  const origin = resolveKaminoOrigin(process.env.KAMINO_API_BASE);
  if (!origin) throw new Error('kamino origin');
  const url = new URL(catalogPaths()[0], origin);
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`catalog ${response.status}`);
  return response.json();
}

function addKey(set, value) {
  const key = value == null ? '' : String(value);
  if (key && key !== '11111111111111111111111111111111') set.add(key);
}

function collectInstructionKeys(instructions, into) {
  for (const ix of instructions || []) {
    addKey(into, ix.programAddress);
    for (const account of ix.accounts || []) addKey(into, account.address);
  }
}

async function fetchAccounts(rpc, keys) {
  const accounts = {};
  const list = [...keys];
  for (let i = 0; i < list.length; i += 100) {
    const batch = list.slice(i, i + 100);
    const response = await withRetry(
      () => rpc.getMultipleAccounts(batch.map((key) => address(key)), {
        commitment: 'confirmed',
        encoding: 'base64',
      }).send(),
      'getMultipleAccounts',
    );
    const values = Array.isArray(response?.value) ? response.value : [];
    for (let j = 0; j < batch.length; j += 1) {
      const value = values[j];
      if (!value) continue;
      accounts[batch[j]] = {
        lamports: String(value.lamports),
        owner: String(value.owner),
        executable: Boolean(value.executable),
        rentEpoch: value.rentEpoch != null ? String(value.rentEpoch) : '0',
        data: value.data?.[0] || '',
      };
    }
  }
  return accounts;
}

function programDataAddress(account) {
  const data = Buffer.from(account.data, 'base64');
  if (data.length < 36) throw new Error('program account too small');
  return data.subarray(4, 36);
}

function elfFromProgramData(account) {
  const data = Buffer.from(account.data, 'base64');
  if (data.length < 45) throw new Error('programdata too small');
  return data.subarray(45);
}

async function dumpProgram(rpc, programId, accounts) {
  const program = accounts[programId] || (await fetchAccounts(rpc, [programId]))[programId];
  if (!program) throw new Error(`program missing ${programId}`);
  if (program.owner !== UPGRADEABLE_LOADER) {
    throw new Error(`unexpected program owner for ${programId}`);
  }
  const { getBase58Decoder } = await import('@solana/kit');
  const programData = getBase58Decoder().decode(programDataAddress(program));
  const fetched = await fetchAccounts(rpc, [programData]);
  const programDataAccount = fetched[programData];
  if (!programDataAccount) throw new Error(`programdata missing for ${programId}`);
  accounts[programId] = program;
  accounts[programData] = {
    ...programDataAccount,
    data: '',
    elfBytes: Buffer.from(programDataAccount.data, 'base64').length,
  };
  const elf = elfFromProgramData(programDataAccount);
  const path = join(OUT, 'programs', `${programId}.so.gz`);
  writeFileSync(path, gzipSync(elf));
  return { programId, programData, elfBytes: elf.length, gzipBytes: gzipSync(elf).length };
}

async function main() {
  const url = rpcUrl();
  mkdirSync(join(OUT, 'programs'), { recursive: true });
  const rpc = createSolanaRpc(url);
  const slot = await withRetry(() => rpc.getSlot({ commitment: 'confirmed' }).send(), 'getSlot');
  const blockTime = await withRetry(() => rpc.getBlockTime(slot).send(), 'getBlockTime');
  const epochInfo = await withRetry(() => rpc.getEpochInfo({ commitment: 'confirmed' }).send(), 'getEpochInfo');
  const catalog = await loadCatalog();

  const wallet = (await generateKeyPairSigner()).address;
  resetSimulateCache();
  resetKaminoMarketCache();
  const deposit = await prepareKaminoPreview({
    wallet,
    action: 'deposit',
    reserve: USDC_RESERVE,
    amount: '10',
  }, [url], Date.now() + 60_000);
  if (!deposit.ok) throw new Error(`deposit build failed: ${deposit.error}`);

  resetSimulateCache();
  resetKaminoMarketCache();
  const withdraw = await prepareKaminoPreview({
    wallet,
    action: 'withdraw',
    reserve: USDC_RESERVE,
    amount: '1',
  }, [url], Date.now() + 60_000);
  if (!withdraw.ok) throw new Error(`withdraw build failed: ${withdraw.error}`);

  const keys = new Set();
  addKey(keys, KAMINO_MAIN_MARKET);
  addKey(keys, USDC_RESERVE);
  addKey(keys, USDC_MINT);
  addKey(keys, SCOPE_FEED);
  addKey(keys, CLOCK_SYSVAR);
  addKey(keys, INSTRUCTIONS_SYSVAR);
  addKey(keys, RENT_SYSVAR);
  for (const program of PROGRAMS) addKey(keys, program);
  for (const row of Array.isArray(catalog) ? catalog : []) addKey(keys, row?.reserve);
  collectInstructionKeys(deposit.instructions, keys);
  collectInstructionKeys(withdraw.instructions, keys);
  for (const lut of [...(deposit.luts || []), ...(withdraw.luts || [])]) addKey(keys, lut);

  const scope = await import('@kamino-finance/scope-sdk');
  for (const feed of ['klend', 'hubble']) {
    addKey(keys, await scope.getConfigurationPda(feed, address(SCOPE_PROGRAM_ID)));
  }
  const klend = await import('@kamino-finance/klend-sdk');
  const reserveRows = [];
  const reserveAccounts = await fetchAccounts(rpc, [...keys].filter((key) => (
    (Array.isArray(catalog) ? catalog : []).some((row) => row?.reserve === key)
  )));
  for (const [reserveAddress, account] of Object.entries(reserveAccounts)) {
    try {
      const state = klend.Reserve.decode(Buffer.from(account.data, 'base64'));
      reserveRows.push({ address: address(reserveAddress), state });
      addKey(keys, state.liquidity.mintPubkey);
      addKey(keys, state.liquidity.supplyVault);
      addKey(keys, state.liquidity.feeVault);
      addKey(keys, state.collateral.mintPubkey);
      addKey(keys, state.collateral.supplyVault);
      addKey(keys, state.farmCollateral);
      addKey(keys, state.farmDebt);
      addKey(keys, state.config.tokenInfo.scopeConfiguration.priceFeed);
      addKey(keys, state.config.tokenInfo.pythConfiguration.price);
      addKey(keys, state.config.tokenInfo.switchboardConfiguration.priceAggregator);
      addKey(keys, state.config.tokenInfo.switchboardConfiguration.twapAggregator);
    } catch (error) {
      console.error(`reserve decode ${reserveAddress}: ${error.message || error}`);
    }
  }
  if (reserveRows.length > 0) {
    const oracleRows = await klend.getTokenOracleData(rpc, reserveRows);
    for (const row of oracleRows || []) {
      const oracle = row?.[1];
      if (!oracle) continue;
      for (const value of Object.values(oracle)) {
        if (value && typeof value === 'object' && value.address) addKey(keys, value.address);
      }
    }
  }

  const market = deposit.market;
  addKey(keys, await market.getLendingMarketAuthority());
  const reserve = deposit.reserve;
  addKey(keys, reserve.getLiquidityMint());
  addKey(keys, reserve.state.liquidity.supplyVault);
  addKey(keys, reserve.state.liquidity.feeVault);
  addKey(keys, reserve.state.collateral.mintPubkey);
  addKey(keys, reserve.state.collateral.supplyVault);
  addKey(keys, reserve.state.farmCollateral);
  addKey(keys, reserve.state.farmDebt);
  addKey(keys, reserve.state.config.tokenInfo.scopeConfiguration.priceFeed);

  const lutAddresses = [...new Set([...(deposit.luts || []), ...(withdraw.luts || [])].map(String))];
  if (lutAddresses.length > 0) {
    const tables = await fetchAllMaybeAddressLookupTable(rpc, lutAddresses.map((key) => address(key)));
    for (const table of tables) {
      if (table?.exists && Array.isArray(table.data?.addresses)) {
        for (const item of table.data.addresses) addKey(keys, item);
      }
    }
  }

  const accounts = await fetchAccounts(rpc, keys);
  const programs = [];
  for (const programId of PROGRAMS) {
    programs.push(await dumpProgram(rpc, programId, accounts));
  }

  const meta = {
    slot: String(slot),
    blockTime: String(blockTime),
    epoch: String(epochInfo.epoch),
    epochStartTimestamp: String(blockTime),
    leaderScheduleEpoch: String(BigInt(epochInfo.epoch) + 1n),
    market: KAMINO_MAIN_MARKET,
    reserve: USDC_RESERVE,
    mint: USDC_MINT,
    scopeFeed: SCOPE_FEED,
    programs: PROGRAMS,
    farms: FARMS_PROGRAM_ID,
    catalog,
    depositLabels: deposit.labels,
    withdrawLabels: withdraw.labels,
    accountCount: Object.keys(accounts).length,
    dumpedPrograms: programs,
  };

  writeFileSync(join(OUT, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  writeFileSync(join(OUT, 'accounts.json'), `${JSON.stringify(accounts)}\n`);
  console.log(JSON.stringify({
    slot: meta.slot,
    accounts: meta.accountCount,
    programs,
    depositLabels: deposit.labels,
    withdrawLabels: withdraw.labels,
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
