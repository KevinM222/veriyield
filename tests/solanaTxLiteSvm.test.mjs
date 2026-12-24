import assert from 'node:assert/strict';
import test from 'node:test';
import { FailedTransactionMetadata, LiteSVM } from 'litesvm';
import {
  compileTransaction,
  generateKeyPairSigner,
  lamports,
  signTransaction,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import { computeUnitLimitForSend } from '../app/solana/_lib/cuBudget.js';
import { estimatePriorityFeeForVersion } from '../app/solana/_lib/priorityFee.js';
import { buildVersionedMessage, readAppliedBudget } from '../app/solana/_lib/txMessage.js';

test('LiteSVM simulates a v0 transfer, then sizes compute units from the result', async () => {
  const svm = new LiteSVM();
  const payer = await generateKeyPairSigner();
  const recipient = await generateKeyPairSigner();
  svm.airdrop(payer.address, lamports(2_000_000_000n));

  const instruction = getTransferSolInstruction({
    source: payer,
    destination: recipient.address,
    amount: lamports(1_000_000n),
  });
  const lifetime = {
    blockhash: svm.latestBlockhash(),
    lastValidBlockHeight: 150n,
  };

  const first = buildVersionedMessage({
    version: 0,
    feePayer: payer.address,
    instructions: [instruction],
    lifetime,
    computeUnitLimit: 1_400_000,
  });
  const firstSigned = await signTransaction([payer.keyPair], compileTransaction(first));
  const simulated = svm.simulateTransaction(firstSigned);
  assert.equal(simulated instanceof FailedTransactionMetadata, false);
  const used = Number(simulated.meta().computeUnitsConsumed());
  assert.ok(used > 0);
  const suggested = computeUnitLimitForSend(used);
  assert.ok(suggested >= used);
  assert.ok(suggested <= 1_400_000);

  const fee = estimatePriorityFeeForVersion(0, [{ prioritizationFee: 1_000 }], suggested);
  const sized = buildVersionedMessage({
    version: 0,
    feePayer: payer.address,
    instructions: [instruction],
    lifetime,
    computeUnitLimit: suggested,
    microLamportsPerComputeUnit: fee.microLamportsPerComputeUnit,
  });
  const budget = readAppliedBudget(sized);
  assert.equal(budget.computeUnitLimit, suggested);
  assert.equal(budget.microLamportsPerComputeUnit, 1_000n);

  const signed = await signTransaction([payer.keyPair], compileTransaction(sized));
  const sent = svm.sendTransaction(signed);
  if (sent instanceof FailedTransactionMetadata) {
    throw new Error(`sized transfer failed: ${String(sent.err())}`);
  }
  assert.equal(sent instanceof FailedTransactionMetadata, false);
  assert.equal(svm.getBalance(recipient.address), lamports(1_000_000n));
});

test('LiteSVM expires a blockhash so a later send cannot land', async () => {
  const svm = new LiteSVM();
  const payer = await generateKeyPairSigner();
  const recipient = await generateKeyPairSigner();
  svm.airdrop(payer.address, lamports(1_000_000_000n));
  const stale = svm.latestBlockhash();
  svm.expireBlockhash();
  assert.notEqual(svm.latestBlockhash(), stale);

  const message = buildVersionedMessage({
    version: 0,
    feePayer: payer.address,
    instructions: [getTransferSolInstruction({
      source: payer,
      destination: recipient.address,
      amount: lamports(1_000n),
    })],
    lifetime: { blockhash: stale, lastValidBlockHeight: 1n },
    computeUnitLimit: 20_000,
  });
  const signed = await signTransaction([payer.keyPair], compileTransaction(message));
  const sent = svm.sendTransaction(signed);
  assert.equal(sent instanceof FailedTransactionMetadata, true);
});
