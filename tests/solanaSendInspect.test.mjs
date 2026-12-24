import assert from 'node:assert/strict';
import test from 'node:test';
import {
  address,
  appendTransactionMessageInstruction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import {
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
} from '@solana-program/compute-budget';
import { inspectSignedTransaction, SEND_PROGRAM_ALLOWLIST } from '../app/api/solana-send/_lib/inspect.js';
import { KLEND_PROGRAM_ID, SCOPE_PROGRAM_ID } from '../app/solana/_lib/kaminoSimulateInput.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../app/solana/_lib/tokens.js';

const BLOCKHASH = '11111111111111111111111111111111';
const LOOKUP = 'AddressLookupTab1e1111111111111111111111111';
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

function klendInstruction() {
  return {
    programAddress: address(KLEND_PROGRAM_ID),
    accounts: [],
    data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
  };
}

async function signedWire({
  version = 0,
  extraInstructions = [],
  lookupTables = null,
  tamperSignature = false,
  recipient: givenRecipient = null,
  includeTransfer = true,
  includeKlend = true,
} = {}) {
  const payer = await generateKeyPairSigner();
  const recipient = givenRecipient || await generateKeyPairSigner();
  let message = pipe(
    createTransactionMessage({ version }),
    (tx) => setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash({
      blockhash: BLOCKHASH,
      lastValidBlockHeight: 100n,
    }, tx),
  );
  if (includeKlend) {
    message = appendTransactionMessageInstruction(klendInstruction(), message);
  }
  if (includeTransfer) {
    message = appendTransactionMessageInstruction(getTransferSolInstruction({
      source: payer,
      destination: recipient.address,
      amount: lamports(1n),
    }), message);
  }
  for (const instruction of extraInstructions) {
    message = appendTransactionMessageInstruction(instruction, message);
  }
  if (lookupTables) {
    message = compressTransactionMessageUsingAddressLookupTables(message, lookupTables);
  }
  const signed = await signTransactionMessageWithSigners(message);
  let wire = getBase64EncodedWireTransaction(signed);
  if (tamperSignature) {
    const bytes = Buffer.from(wire, 'base64');
    bytes[1] ^= 0xff;
    wire = bytes.toString('base64');
  }
  return { wire, payer, recipient };
}

test('the send allowlist matches the verified program ids', () => {
  assert.deepEqual([...SEND_PROGRAM_ALLOWLIST].sort(), [
    '11111111111111111111111111111111',
    'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
    'ComputeBudget111111111111111111111111111111',
    KLEND_PROGRAM_ID,
    SCOPE_PROGRAM_ID,
    TOKEN_2022_PROGRAM_ID,
    TOKEN_PROGRAM_ID,
  ].sort());
  assert.equal(TOKEN_2022_PROGRAM_ID, 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
});

test('a locally signed klend-shaped transaction is accepted', async () => {
  const { wire, payer } = await signedWire({ includeTransfer: false });
  const inspected = await inspectSignedTransaction(wire, { expectedWallet: payer.address });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.feePayer, payer.address);
});

test('a plain SOL transfer is rejected', async () => {
  const { wire, payer } = await signedWire({ includeKlend: false, includeTransfer: true });
  assert.equal((await inspectSignedTransaction(wire, { expectedWallet: payer.address })).ok, false);
});

test('a transaction with no klend instruction is rejected', async () => {
  const { wire, payer } = await signedWire({ includeKlend: false, includeTransfer: false, extraInstructions: [
    getSetComputeUnitLimitInstruction({ units: 20_000 }),
  ] });
  assert.equal((await inspectSignedTransaction(wire, { expectedWallet: payer.address })).ok, false);
});

test('inspect requires expectedWallet', async () => {
  const { wire } = await signedWire({ includeTransfer: false });
  assert.equal((await inspectSignedTransaction(wire)).ok, false);
});

test('an unsigned or undecodable wire is rejected', async () => {
  const payer = await generateKeyPairSigner();
  assert.equal((await inspectSignedTransaction('AQID', { expectedWallet: payer.address })).ok, false);
  assert.equal((await inspectSignedTransaction('not-base64', { expectedWallet: payer.address })).ok, false);
});

test('a tampered fee-payer signature is rejected', async () => {
  const { wire, payer } = await signedWire({ includeTransfer: false, tamperSignature: true });
  assert.equal((await inspectSignedTransaction(wire, { expectedWallet: payer.address })).ok, false);
});

test('a bound wallet must match the fee payer', async () => {
  const { wire, payer, recipient } = await signedWire({ includeTransfer: false });
  assert.equal((await inspectSignedTransaction(wire, { expectedWallet: payer.address })).ok, true);
  assert.equal((await inspectSignedTransaction(wire, { expectedWallet: recipient.address })).ok, false);
});

test('a disallowed program id is rejected', async () => {
  const { wire, payer } = await signedWire({
    includeTransfer: false,
    extraInstructions: [{
      programAddress: address(MEMO_PROGRAM),
      accounts: [],
      data: new Uint8Array([1, 2, 3]),
    }],
  });
  assert.equal((await inspectSignedTransaction(wire, { expectedWallet: payer.address })).ok, false);
});

test('compute-unit and priority-fee caps reject oversized budgets', async () => {
  const tooManyUnits = await signedWire({
    includeTransfer: false,
    extraInstructions: [getSetComputeUnitLimitInstruction({ units: 1_400_001 })],
  });
  assert.equal((await inspectSignedTransaction(tooManyUnits.wire, { expectedWallet: tooManyUnits.payer.address })).ok, false);

  const tooHighPrice = await signedWire({
    includeTransfer: false,
    extraInstructions: [getSetComputeUnitPriceInstruction({ microLamports: 1_000_001n })],
  });
  assert.equal((await inspectSignedTransaction(tooHighPrice.wire, { expectedWallet: tooHighPrice.payer.address })).ok, false);

  const sane = await signedWire({
    includeTransfer: false,
    extraInstructions: [
      getSetComputeUnitLimitInstruction({ units: 20_000 }),
      getSetComputeUnitPriceInstruction({ microLamports: 1_000n }),
    ],
  });
  assert.equal((await inspectSignedTransaction(sane.wire, { expectedWallet: sane.payer.address })).ok, true);
});

test('lookup tables must resolve before program ids are checked', async () => {
  const recipient = await generateKeyPairSigner();
  const { wire, payer } = await signedWire({
    includeTransfer: false,
    recipient,
    lookupTables: { [LOOKUP]: [recipient.address] },
    extraInstructions: [{
      programAddress: address(KLEND_PROGRAM_ID),
      accounts: [{ address: recipient.address, role: 1 }],
      data: new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]),
    }],
  });

  const unresolved = await inspectSignedTransaction(wire, {
    expectedWallet: payer.address,
    resolveLookupTables: async () => null,
  });
  assert.equal(unresolved.ok, false);

  const resolved = await inspectSignedTransaction(wire, {
    expectedWallet: payer.address,
    resolveLookupTables: async () => ({ [LOOKUP]: [recipient.address] }),
  });
  assert.equal(resolved.ok, true);
});
