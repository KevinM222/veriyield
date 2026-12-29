// Local LiteSVM fork for Kamino Lend. Fixtures are committed; tests never
// talk to a public RPC and never sign with a real wallet.

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { FailedTransactionMetadata, LiteSVM, Clock } from 'litesvm';
import {
  address,
  compileTransaction,
  generateKeyPairSigner,
  getTransactionDecoder,
  lamports,
  signTransaction,
} from '@solana/kit';
import {
  AccountState,
  decodeToken,
  findAssociatedTokenPda,
  getTokenEncoder,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { fetchAllMaybeAddressLookupTable } from '@solana-program/address-lookup-table';
import { prepareKaminoPreview, resetSimulateCache } from '../../app/api/kamino-simulate/_lib/simulate.js';
import { resetKaminoMarketCache } from '../../app/api/kamino-market.js';
import { KAMINO_HOST, MAIN_MARKET } from '../../app/solana/_lib/kaminoSource.js';
import {
  KLEND_PROGRAM_ID,
  SCOPE_PROGRAM_ID,
} from '../../app/solana/_lib/kaminoSimulateInput.js';
import { buildVersionedMessage, simulationResourceLimits } from '../../app/solana/_lib/txMessage.js';
import { decodeTransactionError } from '../../app/solana/_lib/txErrors.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'kamino-fork');
export const USDC_RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const FARMS_PROGRAM_ID = 'FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr';
export const USDC_LIQUIDITY_VAULT = 'Bgq7trRgVMeq33yt235zM2onQ4bRDBsY5EWiTetF4qw6';
export const USDC_COLLATERAL_MINT = 'B8V6WVjPxW1UGwVDfxH2d2r8SyT4cqn7dQRK6XneVa7D';

const PROGRAMS = [KLEND_PROGRAM_ID, SCOPE_PROGRAM_ID, FARMS_PROGRAM_ID];

export function loadForkMeta() {
  return JSON.parse(readFileSync(join(ROOT, 'meta.json'), 'utf8'));
}

function loadAccounts() {
  return JSON.parse(readFileSync(join(ROOT, 'accounts.json'), 'utf8'));
}

function decodeData(value) {
  return Uint8Array.from(Buffer.from(value || '', 'base64'));
}

export function loadForkSvm() {
  const meta = loadForkMeta();
  const accounts = loadAccounts();
  const svm = new LiteSVM();
  svm.withDefaultPrograms();
  svm.withSysvars();
  for (const programId of PROGRAMS) {
    const elf = gunzipSync(readFileSync(join(ROOT, 'programs', `${programId}.so.gz`)));
    svm.addProgram(address(programId), elf);
  }
  for (const [key, account] of Object.entries(accounts)) {
    if (PROGRAMS.includes(key)) continue;
    if (account.executable) continue;
    if (!account.data) continue;
    svm.setAccount({
      address: address(key),
      data: decodeData(account.data),
      executable: false,
      lamports: lamports(BigInt(account.lamports)),
      programAddress: address(account.owner),
    });
  }
  const clock = new Clock(
    BigInt(meta.slot),
    BigInt(meta.epochStartTimestamp),
    BigInt(meta.epoch),
    BigInt(meta.leaderScheduleEpoch),
    BigInt(meta.blockTime),
  );
  svm.setClock(clock);
  return { svm, meta, accounts };
}

function rpcAccount(svm, key) {
  const account = svm.getAccount(address(key));
  if (!account || account.exists === false) return null;
  const data = account.data instanceof Uint8Array ? account.data : Uint8Array.from(account.data || []);
  return {
    data: [Buffer.from(data).toString('base64'), 'base64'],
    executable: Boolean(account.executable),
    lamports: Number(account.lamports),
    owner: String(account.programAddress),
    rentEpoch: 0,
    space: data.length,
  };
}

function simulateForkTransaction(svm, id, wire) {
  try {
    const bytes = Buffer.from(String(wire || ''), 'base64');
    const tx = getTransactionDecoder().decode(bytes);
    const simulated = svm.simulateTransaction(tx);
    if (simulated instanceof FailedTransactionMetadata) {
      return jsonRpcResult(id, {
        context: { slot: Number(svm.getClock().slot) },
        value: { err: simulated.err?.() || 'failed', logs: simulated.meta?.()?.logs?.() || [], unitsConsumed: 0 },
      });
    }
    return jsonRpcResult(id, {
      context: { slot: Number(svm.getClock().slot) },
      value: {
        err: null,
        logs: simulated.meta?.()?.logs?.() || [],
        unitsConsumed: Number(simulated.meta?.()?.computeUnitsConsumed?.() || 0),
      },
    });
  } catch (error) {
    return jsonRpcError(id, error.message || 'simulate failed');
  }
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? 1, result };
}

function jsonRpcError(id, message) {
  return { jsonrpc: '2.0', id: id ?? 1, error: { code: -32601, message } };
}

export function startForkRpc(svm, meta) {
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let parsed = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        parsed = {};
      }
      const reply = (item) => {
        const method = item?.method;
        const id = item?.id ?? 1;
        const params = item?.params || [];
        if (method === 'getSlot') return jsonRpcResult(id, Number(svm.getClock().slot));
        if (method === 'getBlockTime') return jsonRpcResult(id, Number(svm.getClock().unixTimestamp));
        if (method === 'getEpochInfo') {
          return jsonRpcResult(id, {
            epoch: Number(svm.getClock().epoch),
            slotIndex: 0,
            slotsInEpoch: 432_000,
            absoluteSlot: Number(svm.getClock().slot),
            blockHeight: Number(svm.getClock().slot),
            transactionCount: 0,
          });
        }
        if (method === 'getLatestBlockhash') {
          return jsonRpcResult(id, {
            context: { slot: Number(svm.getClock().slot) },
            value: { blockhash: svm.latestBlockhash(), lastValidBlockHeight: Number(svm.getClock().slot) + 150 },
          });
        }
        if (method === 'getRecentPrioritizationFees') return jsonRpcResult(id, []);
        if (method === 'getMinimumBalanceForRentExemption') {
          return jsonRpcResult(id, Number(svm.minimumBalanceForRentExemption(BigInt(params[0] || 0))));
        }
        if (method === 'simulateTransaction') {
          return simulateForkTransaction(svm, id, params[0]);
        }
        if (method === 'getAccountInfo') {
          return jsonRpcResult(id, {
            context: { slot: Number(svm.getClock().slot) },
            value: rpcAccount(svm, params[0]),
          });
        }
        if (method === 'getMultipleAccounts') {
          const keys = params[0] || [];
          return jsonRpcResult(id, {
            context: { slot: Number(svm.getClock().slot) },
            value: keys.map((key) => rpcAccount(svm, key)),
          });
        }
        if (method === 'getBalance') {
          const balance = svm.getBalance(address(params[0]));
          return jsonRpcResult(id, {
            context: { slot: Number(svm.getClock().slot) },
            value: balance == null ? 0 : Number(balance),
          });
        }
        return jsonRpcError(id, `unsupported ${method}`);
      };
      const body = Array.isArray(parsed) ? parsed.map(reply) : reply(parsed);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

export function installForkFetch(meta) {
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const href = String(input);
    if (href.startsWith('data:')) return previous(input, init);
    const url = new URL(href, 'http://127.0.0.1');
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
      return previous(input, init);
    }
    if (url.hostname === KAMINO_HOST && url.pathname === `/kamino-market/${MAIN_MARKET}/reserves/metrics`) {
      return new Response(JSON.stringify(meta.catalog), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.hostname === KAMINO_HOST) {
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error('fork fixture refused an external request');
  };
  return () => {
    globalThis.fetch = previous;
  };
}

export async function fundEphemeralWallet(svm, amountRaw = 25_000_000n) {
  const wallet = await generateKeyPairSigner();
  svm.airdrop(wallet.address, lamports(5_000_000_000n));
  const [ata] = await findAssociatedTokenPda({
    owner: wallet.address,
    mint: address(USDC_MINT),
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const data = getTokenEncoder().encode({
    mint: USDC_MINT,
    owner: wallet.address,
    amount: amountRaw,
    delegate: null,
    state: AccountState.Initialized,
    isNative: null,
    delegatedAmount: 0n,
    closeAuthority: null,
  });
  svm.setAccount({
    address: ata,
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    programAddress: TOKEN_PROGRAM_ADDRESS,
  });
  return { wallet, ata, amountRaw };
}

export function tokenAmount(svm, account) {
  const encoded = svm.getAccount(account);
  if (!encoded || encoded.exists === false) return 0n;
  return decodeToken(encoded).data.amount;
}

export function mintSupply(svm, mint) {
  const encoded = svm.getAccount(address(mint));
  if (!encoded || encoded.exists === false) return 0n;
  const data = encoded.data instanceof Uint8Array ? encoded.data : Uint8Array.from(encoded.data || []);
  return Buffer.from(data).readBigUInt64LE(36);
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

export async function lookupTablesFromRpc(rpc, lutAddresses) {
  const keys = [];
  for (const item of lutAddresses || []) {
    const key = String(item);
    if (key && !keys.includes(key)) keys.push(key);
  }
  const tables = {};
  if (keys.length === 0) return tables;
  const rows = await fetchAllMaybeAddressLookupTable(rpc, keys.map((key) => address(key)));
  for (let i = 0; i < keys.length; i += 1) {
    const table = rows[i];
    if (table?.exists && Array.isArray(table.data?.addresses)) tables[keys[i]] = table.data.addresses;
  }
  return tables;
}

export async function buildAndExecute(svm, rpcUrl, wallet, action, amount) {
  resetSimulateCache();
  resetKaminoMarketCache();
  const prepared = await prepareKaminoPreview({
    wallet: wallet.address,
    action,
    reserve: USDC_RESERVE,
    amount,
  }, [rpcUrl], Date.now() + 45_000);
  if (!prepared.ok) {
    throw new Error(`could not build ${action}: ${prepared.error}`);
  }
  const tables = await lookupTablesFromRpc(prepared.rpc, prepared.luts);
  const message = buildVersionedMessage({
    version: 0,
    feePayer: wallet.address,
    instructions: prepared.instructions,
    lookupTables: tables,
    lifetime: { blockhash: svm.latestBlockhash(), lastValidBlockHeight: Number(svm.getClock().slot) + 150 },
    ...simulationResourceLimits(0),
  });
  const signed = await signTransaction([wallet.keyPair], compileTransaction(message));
  const sent = svm.sendTransaction(signed);
  if (sent instanceof FailedTransactionMetadata) {
    const decoded = litesvmError(sent);
    const readable = decodeTransactionError(decoded.err, decoded.logs);
    const error = new Error(readable || 'fork transaction failed');
    error.readable = readable;
    error.logs = decoded.logs;
    error.svmErr = decoded.err;
    throw error;
  }
  svm.expireBlockhash();
  return { prepared, meta: sent, labels: prepared.labels };
}

export async function readObligationDeposit(svm, rpcUrl, walletAddress) {
  resetSimulateCache();
  resetKaminoMarketCache();
  const kit = await import('@solana/kit');
  const klend = await import('@kamino-finance/klend-sdk');
  const rpc = kit.createSolanaRpc(rpcUrl);
  const marketLoaded = await prepareKaminoPreview({
    wallet: walletAddress,
    action: 'deposit',
    reserve: USDC_RESERVE,
    amount: '1',
  }, [rpcUrl], Date.now() + 45_000);
  if (!marketLoaded.ok) return { exists: false, deposited: 0n };
  const obligationAddress = await new klend.VanillaObligation(marketLoaded.market.programId)
    .toPda(marketLoaded.market.getAddress(), kit.address(walletAddress));
  const account = svm.getAccount(obligationAddress);
  if (!account || account.exists === false) return { exists: false, deposited: 0n, address: String(obligationAddress) };
  const instant = await klend.getCurrentLedgerInstant(rpc, 'confirmed');
  const obligation = await marketLoaded.market.getObligationByAddress(obligationAddress, instant);
  if (!obligation) return { exists: true, deposited: 0n, address: String(obligationAddress) };
  const deposit = obligation.getDepositByReserve(marketLoaded.reserve.address);
  const deposited = BigInt(deposit?.amount?.floor?.().toString?.() || '0');
  return {
    exists: true,
    deposited,
    address: String(obligationAddress),
    empty: obligation.getDeposits().length === 0,
  };
}

export async function drainReserveLiquidity(svm, remainingRaw = 1n) {
  setTokenAmount(svm, USDC_LIQUIDITY_VAULT, remainingRaw);
  const reserveAddress = address(USDC_RESERVE);
  const encoded = svm.getAccount(reserveAddress);
  const data = Buffer.from(encoded.data);
  const klend = await import('@kamino-finance/klend-sdk');
  const reserve = klend.Reserve.decode(data);
  const available = BigInt(reserve.liquidity.totalAvailableAmount.toString());
  const needle = Buffer.alloc(8);
  needle.writeBigUInt64LE(available);
  const offset = data.indexOf(needle);
  if (offset < 0) throw new Error('reserve available liquidity field not found');
  data.writeBigUInt64LE(remainingRaw, offset);
  svm.setAccount({
    address: reserveAddress,
    data,
    executable: false,
    lamports: encoded.lamports,
    programAddress: encoded.programAddress,
  });
}

export function setTokenAmount(svm, accountAddress, amount) {
  const encoded = svm.getAccount(address(accountAddress));
  const decoded = decodeToken(encoded);
  const data = getTokenEncoder().encode({
    mint: decoded.data.mint,
    owner: decoded.data.owner,
    amount,
    delegate: decoded.data.delegate,
    state: decoded.data.state,
    isNative: decoded.data.isNative,
    delegatedAmount: decoded.data.delegatedAmount,
    closeAuthority: decoded.data.closeAuthority,
  });
  svm.setAccount({
    address: address(accountAddress),
    data,
    executable: false,
    lamports: encoded.lamports,
    programAddress: encoded.programAddress,
  });
}

