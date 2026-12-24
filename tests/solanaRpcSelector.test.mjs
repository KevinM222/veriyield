import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dasRpcUrl,
  isDasMethod,
  publicRpcUrl,
  readRpcUrls,
  rpcUrlsForRead,
} from '../app/api/solana-rpc/_lib/selector.js';
import { rpcUrls, sendRpcUrls, simRpcUrls } from '../app/api/solana-upstream.js';

function snapshotEnv() {
  return {
    primary: process.env.SOLANA_RPC_URL,
    fallback: process.env.SOLANA_RPC_FALLBACK_URL,
    das: process.env.SOLANA_DAS_RPC_URL,
    sim: process.env.SOLANA_SIM_RPC_URL,
    send: process.env.SOLANA_SEND_RPC_URL,
  };
}

function restoreEnv(previous) {
  for (const [key, value] of Object.entries({
    SOLANA_RPC_URL: previous.primary,
    SOLANA_RPC_FALLBACK_URL: previous.fallback,
    SOLANA_DAS_RPC_URL: previous.das,
    SOLANA_SIM_RPC_URL: previous.sim,
    SOLANA_SEND_RPC_URL: previous.send,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('read RPC selector walks primary, fallback, then the public fallback', () => {
  const previous = snapshotEnv();
  try {
    delete process.env.SOLANA_RPC_URL;
    delete process.env.SOLANA_RPC_FALLBACK_URL;
    const fallbackOnly = readRpcUrls();
    assert.equal(fallbackOnly.length, 1);
    assert.equal(fallbackOnly[0], publicRpcUrl());
    assert.deepEqual(rpcUrls(), fallbackOnly);

    process.env.SOLANA_RPC_URL = 'http://127.0.0.1:8891';
    process.env.SOLANA_RPC_FALLBACK_URL = 'http://127.0.0.1:8892';
    assert.deepEqual(readRpcUrls(), [
      'http://127.0.0.1:8891/',
      'http://127.0.0.1:8892/',
    ]);

    process.env.SOLANA_RPC_URL = 'not-a-url';
    process.env.SOLANA_RPC_FALLBACK_URL = 'http://127.0.0.1:8892';
    assert.deepEqual(readRpcUrls(), ['http://127.0.0.1:8892/']);
  } finally {
    restoreEnv(previous);
  }
});

test('DAS URL is optional and never mixed into the read or write lists', () => {
  const previous = snapshotEnv();
  try {
    process.env.SOLANA_RPC_URL = 'http://127.0.0.1:8891';
    delete process.env.SOLANA_RPC_FALLBACK_URL;
    delete process.env.SOLANA_DAS_RPC_URL;
    process.env.SOLANA_SIM_RPC_URL = 'http://127.0.0.1:8893';
    process.env.SOLANA_SEND_RPC_URL = 'http://127.0.0.1:8894';
    assert.equal(dasRpcUrl(), null);
    assert.deepEqual(rpcUrlsForRead('getAssetsByOwner'), []);
    assert.equal(isDasMethod('getAssetsByOwner'), true);
    assert.equal(isDasMethod('getBalance'), false);
    assert.deepEqual(simRpcUrls(), [
      'http://127.0.0.1:8893/',
      'http://127.0.0.1:8891/',
    ]);
    assert.deepEqual(sendRpcUrls(), [
      'http://127.0.0.1:8894/',
      'http://127.0.0.1:8893/',
      'http://127.0.0.1:8891/',
    ]);

    process.env.SOLANA_DAS_RPC_URL = 'http://127.0.0.1:8895';
    assert.equal(dasRpcUrl(), 'http://127.0.0.1:8895/');
    assert.deepEqual(rpcUrlsForRead('getAssetsByOwner'), ['http://127.0.0.1:8895/']);
    assert.deepEqual(readRpcUrls(), ['http://127.0.0.1:8891/']);
    assert.equal(simRpcUrls().includes('http://127.0.0.1:8895/'), false);
    assert.equal(sendRpcUrls().includes('http://127.0.0.1:8895/'), false);
  } finally {
    restoreEnv(previous);
  }
});
