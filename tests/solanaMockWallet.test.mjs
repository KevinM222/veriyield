import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendTransactionMessageInstruction,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  lamports,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import { arrangeWalletRows, pickMainnetAccount } from '../app/solana/_lib/mobileWallet.js';
import { walletsForPicker } from '../app/solana/_lib/registerMwa.js';
import { detectWalletCapabilities } from '../app/solana/_lib/walletCapabilities.js';
import { inspectSignedTransaction } from '../app/api/solana-send/_lib/inspect.js';
import { createMockSolanaWallet } from './helpers/mockSolanaWallet.mjs';

test('the mock wallet connects through the picker helpers and signs locally', async () => {
  const wallet = await createMockSolanaWallet({ name: 'Phantom' });
  const picker = walletsForPicker([wallet], { allowMwa: false });
  assert.equal(picker.length, 1);
  const rows = arrangeWalletRows(picker, { isMobile: false });
  assert.equal(rows.some((row) => row.kind === 'wallet' && row.wallet.name === 'Phantom'), true);

  const connected = await wallet.features['standard:connect'].connect({ chains: ['solana:mainnet'] });
  const account = pickMainnetAccount(connected.accounts);
  assert.equal(account.address, wallet.signer.address);

  const capabilities = detectWalletCapabilities(wallet);
  assert.equal(capabilities.signTransaction, true);
  assert.equal(capabilities.signAndSendTransaction, true);

  const recipient = await generateKeyPairSigner();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayer(wallet.signer.address, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash({
      blockhash: '11111111111111111111111111111111',
      lastValidBlockHeight: 50n,
    }, tx),
    (tx) => appendTransactionMessageInstruction(getTransferSolInstruction({
      source: wallet.signer,
      destination: recipient.address,
      amount: lamports(1n),
    }), tx),
  );
  const compiled = compileTransaction(message);
  const { getTransactionEncoder } = await import('@solana/kit');
  const unsignedBytes = new Uint8Array(getTransactionEncoder().encode({
    messageBytes: compiled.messageBytes,
    signatures: Object.fromEntries(
      Object.keys(compiled.signatures).map((key) => [key, null]),
    ),
  }));

  const signed = await wallet.features['solana:signTransaction'].signTransaction({
    account,
    chain: 'solana:mainnet',
    transaction: unsignedBytes,
  });
  const signedWire = Buffer.from(signed[0].signedTransaction).toString('base64');
  const inspected = await inspectSignedTransaction(signedWire);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.feePayer, wallet.signer.address);

  const sent = await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({
    account,
    chain: 'solana:mainnet',
    transaction: unsignedBytes,
  });
  assert.equal(sent[0].signature instanceof Uint8Array, true);
});
