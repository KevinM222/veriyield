import assert from 'node:assert/strict';
import test from 'node:test';
import {
  address,
  generateKeyPairSigner,
  lamports,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import { suggestedComputeUnitLimit, suggestedLoadedAccountsDataSize } from '../app/solana/_lib/cuBudget.js';
import { estimatePriorityFeeForVersion, priorityFeeLamports } from '../app/solana/_lib/priorityFee.js';
import { decodeSimulationError, decodeTransactionError } from '../app/solana/_lib/txErrors.js';
import {
  blockhashExpired,
  nextConfirmAction,
  rebroadcastDelayMs,
  remainingValidBlocks,
} from '../app/solana/_lib/txExpiry.js';
import {
  buildVersionedMessage,
  compileVersionedMessage,
  readAppliedBudget,
} from '../app/solana/_lib/txMessage.js';
import { prepareSimulatedTransaction } from '../app/solana/_lib/txPipeline.js';
import { buildPreSignReview, lamportBalanceChanges, tokenBalanceChanges } from '../app/solana/_lib/txReview.js';
import { chooseSignPath } from '../app/solana/_lib/txSignPath.js';
import { chooseMessageVersion } from '../app/solana/_lib/txVersion.js';
import { detectWalletCapabilities } from '../app/solana/_lib/walletCapabilities.js';

const BLOCKHASH = '11111111111111111111111111111111';
const LOOKUP = 'AddressLookupTab1e1111111111111111111111111';

async function transferFixture() {
  const payer = await generateKeyPairSigner();
  const recipient = await generateKeyPairSigner();
  const instruction = getTransferSolInstruction({
    source: payer,
    destination: recipient.address,
    amount: lamports(1_000n),
  });
  return { payer, recipient, instruction };
}

function lifetime() {
  return { blockhash: BLOCKHASH, lastValidBlockHeight: 150n };
}

test('loaded-accounts size rounds up to the next 32 KiB page', () => {
  assert.equal(suggestedLoadedAccountsDataSize(0), 32 * 1024);
  assert.equal(suggestedLoadedAccountsDataSize(1), 32 * 1024);
  assert.equal(suggestedLoadedAccountsDataSize(32 * 1024), 32 * 1024);
  assert.equal(suggestedLoadedAccountsDataSize(32 * 1024 + 1), 64 * 1024);
  assert.equal(suggestedComputeUnitLimit(100), 115);
});

test('priority fees follow the message version rules', () => {
  const recent = [{ prioritizationFee: 1_000 }];
  const v0 = estimatePriorityFeeForVersion(0, recent, 200_000);
  assert.equal(v0.kind, 'price-per-cu');
  assert.equal(v0.microLamportsPerComputeUnit, 1_000);
  assert.equal(v0.estimatedLamports, 200);
  assert.equal(priorityFeeLamports(1_000, 200_000), 200);

  const legacy = estimatePriorityFeeForVersion('legacy', recent, 200_000);
  assert.equal(legacy.kind, 'price-per-cu');
  assert.equal(legacy.version, 'legacy');

  const v1 = estimatePriorityFeeForVersion(1, recent, 200_000);
  assert.equal(v1.kind, 'absolute-lamports');
  assert.equal(v1.priorityFeeLamports, 200);
  assert.equal(v1.estimatedLamports, 200);
  assert.equal(Object.hasOwn(v1, 'microLamportsPerComputeUnit'), false);
});

test('v0 messages compress lookup-table accounts and set a CU price', async () => {
  const { payer, recipient, instruction } = await transferFixture();
  const lookupTables = {
    [LOOKUP]: [recipient.address],
  };
  const message = buildVersionedMessage({
    version: 0,
    feePayer: payer.address,
    instructions: [instruction],
    lookupTables,
    lifetime: lifetime(),
    computeUnitLimit: 20_000,
    microLamportsPerComputeUnit: 1_000,
  });
  const budget = readAppliedBudget(message);
  assert.equal(budget.version, 0);
  assert.equal(budget.computeUnitLimit, 20_000);
  assert.equal(budget.microLamportsPerComputeUnit, 1_000n);
  assert.equal(budget.priorityFeeLamports, null);
  assert.equal(budget.lookupTables, 1);
  const compiled = compileVersionedMessage(message);
  assert.equal(typeof compiled.wire, 'string');
  assert.ok(compiled.wire.length > 20);
});

test('v1 messages set an absolute fee and explicit resource limits, and reject lookup tables', async () => {
  const { payer, instruction } = await transferFixture();
  const message = buildVersionedMessage({
    version: 1,
    feePayer: payer.address,
    instructions: [instruction],
    lifetime: lifetime(),
    computeUnitLimit: 20_000,
    loadedAccountsDataSizeLimit: 32 * 1024,
    priorityFeeLamports: 200,
  });
  const budget = readAppliedBudget(message);
  assert.equal(budget.version, 1);
  assert.equal(budget.computeUnitLimit, 20_000);
  assert.equal(budget.loadedAccountsDataSizeLimit, 32 * 1024);
  assert.equal(budget.priorityFeeLamports, 200n);
  assert.equal(budget.microLamportsPerComputeUnit, null);
  assert.equal(budget.lookupTables, 0);

  assert.throws(() => buildVersionedMessage({
    version: 1,
    feePayer: payer.address,
    instructions: [instruction],
    lookupTables: { [LOOKUP]: [address(LOOKUP)] },
    lifetime: lifetime(),
    computeUnitLimit: 20_000,
    loadedAccountsDataSizeLimit: 32 * 1024,
    priorityFeeLamports: 200,
  }), /lookup tables require a version-0 message/);
});

test('legacy messages set a CU price and reject lookup tables', async () => {
  const { payer, instruction } = await transferFixture();
  const message = buildVersionedMessage({
    version: 'legacy',
    feePayer: payer.address,
    instructions: [instruction],
    lifetime: lifetime(),
    computeUnitLimit: 10_000,
    microLamportsPerComputeUnit: 50,
  });
  const budget = readAppliedBudget(message);
  assert.equal(budget.version, 'legacy');
  assert.equal(budget.microLamportsPerComputeUnit, 50n);
  assert.throws(() => buildVersionedMessage({
    version: 'legacy',
    feePayer: payer.address,
    instructions: [instruction],
    lookupTables: { [LOOKUP]: [payer.address] },
    lifetime: lifetime(),
  }), /lookup tables require a version-0 message/);
});

test('blockhash expiry and rebroadcast stay bounded', () => {
  assert.equal(blockhashExpired(150, 150), false);
  assert.equal(blockhashExpired(151, 150), true);
  assert.equal(remainingValidBlocks(140, 150), 10);
  assert.equal(remainingValidBlocks(151, 150), 0);
  assert.equal(rebroadcastDelayMs(1), 400);
  assert.equal(rebroadcastDelayMs(2), 800);
  assert.equal(rebroadcastDelayMs(8), 4_000);
  assert.deepEqual(nextConfirmAction({ currentBlockHeight: 10, lastValidBlockHeight: 20, attempt: 0 }), {
    action: 'send',
    delayMs: 0,
  });
  assert.equal(nextConfirmAction({ currentBlockHeight: 10, lastValidBlockHeight: 20, attempt: 1 }).action, 'rebroadcast');
  assert.equal(nextConfirmAction({ currentBlockHeight: 21, lastValidBlockHeight: 20, attempt: 1 }).action, 'expired');
  assert.equal(nextConfirmAction({ currentBlockHeight: 10, lastValidBlockHeight: 20, attempt: 8 }).action, 'give-up');
  assert.equal(nextConfirmAction({ currentBlockHeight: 10, lastValidBlockHeight: 20, confirmed: true }).action, 'done');
});

test('wallet capabilities choose v0 for lookup tables and prefer signAndSend', () => {
  const both = detectWalletCapabilities({
    name: 'Both',
    features: {
      'solana:signAndSendTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0, 1],
        signAndSendTransaction() { throw new Error('must not sign'); },
      },
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: [0],
        signTransaction() { throw new Error('must not sign'); },
      },
    },
  });
  assert.deepEqual(chooseMessageVersion({ capabilities: both, needsLookupTables: true }), { ok: true, version: 0 });
  assert.deepEqual(chooseMessageVersion({ capabilities: both, preferV1: true }), { ok: true, version: 1 });
  assert.equal(chooseSignPath(both, 0).path, 'signAndSendTransaction');
  assert.equal(chooseSignPath(both, 1).path, 'signAndSendTransaction');

  const signOnly = detectWalletCapabilities({
    name: 'Sign only',
    features: {
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: [0],
        signTransaction() { throw new Error('must not sign'); },
      },
    },
  });
  assert.equal(chooseSignPath(signOnly, 0).path, 'signThenSend');
  assert.equal(chooseSignPath(signOnly, 1).ok, false);

  const v1OnlyAlt = detectWalletCapabilities({
    name: 'V1 only',
    features: {
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: [1],
        signTransaction() { throw new Error('must not sign'); },
      },
    },
  });
  assert.equal(chooseMessageVersion({ capabilities: v1OnlyAlt, needsLookupTables: true }).ok, false);
});

test('error mapping covers funds, compute, expiry, slippage, and wallet rejection', () => {
  assert.equal(decodeSimulationError('InsufficientFundsForFee'), 'The wallet does not have enough SOL for fees or rent.');
  assert.equal(decodeSimulationError('exceeded CUs meter'), 'The simulation ran out of compute units.');
  assert.equal(decodeSimulationError('BlockhashNotFound'), 'The recent blockhash is no longer valid.');
  assert.equal(decodeSimulationError('SlippageExceeded'), 'The price moved past the allowed slippage.');
  assert.equal(decodeTransactionError('User rejected the request.'), 'The wallet rejected the request.');
  assert.equal(decodeTransactionError('signing disabled'), 'Signing and sending are turned off.');
});

test('pre-sign review reports simulated balance changes', () => {
  const review = buildPreSignReview({
    action: 'deposit',
    amount: '1.5',
    symbol: 'USDC',
    version: 0,
    simulation: {
      err: null,
      fee: 5000,
      unitsConsumed: 100,
      preBalances: [10_000, 0],
      postBalances: [4_000, 0],
      preTokenBalances: [{ accountIndex: 1, mint: 'Mint111', owner: 'Owner111', uiTokenAmount: { amount: '0' } }],
      postTokenBalances: [{ accountIndex: 1, mint: 'Mint111', owner: 'Owner111', uiTokenAmount: { amount: '1500000' } }],
      logs: [],
    },
    unitsConsumed: 100,
    suggestedComputeUnitLimit: 115,
    lastValidBlockHeight: 99,
  });
  assert.equal(review.summary, 'deposit 1.5 USDC');
  assert.equal(review.success, true);
  assert.equal(review.signingEnabled, false);
  assert.equal(review.balanceChanges.length, 2);
  assert.deepEqual(lamportBalanceChanges([10, 1], [7, 1]), [{ index: 0, kind: 'sol', before: 10, after: 7, delta: -3 }]);
  assert.equal(tokenBalanceChanges(
    [{ accountIndex: 0, mint: 'M', owner: 'O', uiTokenAmount: { amount: '5' } }],
    [{ accountIndex: 0, mint: 'M', owner: 'O', uiTokenAmount: { amount: '2' } }],
  )[0].delta, -3);
});

test('prepareSimulatedTransaction always simulates before sizing', async () => {
  const { payer, instruction } = await transferFixture();
  const calls = [];
  const rpc = {
    getLatestBlockhash() {
      return { send: async () => ({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 88n } }) };
    },
    simulateTransaction(wire, config) {
      calls.push({ wire, config });
      return {
        send: async () => ({
          value: {
            err: null,
            fee: 5000,
            unitsConsumed: 200,
            loadedAccountsDataSize: 1000,
            logs: [],
            preBalances: [1_000_000],
            postBalances: [994_000],
            preTokenBalances: [],
            postTokenBalances: [],
          },
        }),
      };
    },
  };
  const prepared = await prepareSimulatedTransaction({
    rpc,
    feePayer: payer.address,
    instructions: [instruction],
    version: 0,
    recentFees: [{ prioritizationFee: 1000 }],
    action: 'transfer',
    amount: '0.000001',
    symbol: 'SOL',
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].config.sigVerify, false);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.review.suggestedComputeUnitLimit, 800);
  assert.equal(prepared.budget.computeUnitLimit, 800);
  assert.equal(prepared.budget.microLamportsPerComputeUnit, 1000n);
  assert.equal(prepared.review.lastValidBlockHeight, '88');
});
