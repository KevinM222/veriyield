// Wallet Standard mock for unit tests. Uses a generated test keypair.
// signAndSendTransaction signs locally and never broadcasts.

import {
  generateKeyPairSigner,
  getTransactionDecoder,
  getTransactionEncoder,
  signTransaction,
} from '@solana/kit';
import { SOLANA_MAINNET_CHAIN } from '../../app/solana/_lib/tokens.js';

function asBytes(transaction) {
  if (transaction instanceof Uint8Array) return transaction;
  if (ArrayBuffer.isView(transaction)) {
    return new Uint8Array(transaction.buffer, transaction.byteOffset, transaction.byteLength);
  }
  return new Uint8Array(transaction || []);
}

async function signWire(keyPairSigner, transaction) {
  const decoded = getTransactionDecoder().decode(asBytes(transaction));
  const signed = await signTransaction([keyPairSigner.keyPair], decoded);
  return {
    signed,
    wire: new Uint8Array(getTransactionEncoder().encode(signed)),
  };
}

export async function createMockSolanaWallet({
  name = 'Mock Wallet',
  signer = null,
} = {}) {
  const keyPairSigner = signer || await generateKeyPairSigner();
  const account = {
    address: keyPairSigner.address,
    publicKey: keyPairSigner.address,
    chains: [SOLANA_MAINNET_CHAIN],
    features: [
      'solana:signTransaction',
      'solana:signAndSendTransaction',
    ],
    label: name,
  };

  const wallet = {
    version: '1.0.0',
    name,
    icon: '',
    chains: [SOLANA_MAINNET_CHAIN],
    accounts: [],
    features: {
      'standard:connect': {
        version: '1.0.0',
        async connect() {
          wallet.accounts = [account];
          return { accounts: wallet.accounts };
        },
      },
      'standard:disconnect': {
        version: '1.0.0',
        async disconnect() {
          wallet.accounts = [];
        },
      },
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0, 1],
        async signTransaction(...inputs) {
          const signed = [];
          for (const input of inputs) {
            const next = await signWire(keyPairSigner, input.transaction);
            signed.push({ signedTransaction: next.wire });
          }
          return signed;
        },
      },
      'solana:signAndSendTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0, 1],
        async signAndSendTransaction(...inputs) {
          const results = [];
          for (const input of inputs) {
            const next = await signWire(keyPairSigner, input.transaction);
            results.push({
              signature: next.signed.signatures?.[keyPairSigner.address] || new Uint8Array(64),
            });
          }
          return results;
        },
      },
    },
    signer: keyPairSigner,
  };

  return wallet;
}
