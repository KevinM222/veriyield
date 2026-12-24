import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  appendTransactionMessageInstruction,
  createTransactionMessage,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import { sendRpcUrls } from '../app/api/solana-upstream.js';
import { parseSendRequest, assertAlreadySigned } from '../app/api/solana-send/_lib/send.js';
import { clientTxSigningEnabled, serverTxSigningEnabled } from '../app/solana/_lib/txSigningFlag.js';
import { signAndSendPreparedTransaction } from '../app/solana/_lib/txSendPath.js';

function request(url, headers = {}) {
  return {
    url,
    headers: {
      get(name) {
        return headers[name.toLowerCase()] ?? headers[name] ?? null;
      },
    },
  };
}

function jsonRequest(body, headers = {}) {
  const text = JSON.stringify(body);
  return {
    ...request('http://veriyield.test/api/solana-send', {
      host: 'veriyield.test',
      origin: 'https://veriyield.test',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(text)),
      ...headers,
    }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    }),
  };
}

async function sessionCookie() {
  process.env.SOLANA_RPC_PROXY_SECRET = 's'.repeat(32);
  delete process.env.VERCEL;
  process.env.VERCEL_ENV = 'development';
  const { GET } = await import('../app/api/solana-rpc/route.js');
  const response = await GET(request('http://veriyield.test/api/solana-rpc', {
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
  }));
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.some((cookie) => cookie.includes('Path=/api/solana-send')), true);
  const setCookie = cookies[0] || '';
  return setCookie.split(';')[0].split('=').slice(1).join('=');
}

async function signedTransferWire() {
  const payer = await generateKeyPairSigner();
  const recipient = await generateKeyPairSigner();
  const signed = await pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash({
      blockhash: '11111111111111111111111111111111',
      lastValidBlockHeight: 100n,
    }, tx),
    (tx) => appendTransactionMessageInstruction(getTransferSolInstruction({
      source: payer,
      destination: recipient.address,
      amount: lamports(1n),
    }), tx),
    (tx) => signTransactionMessageWithSigners(tx),
  );
  return getBase64EncodedWireTransaction(signed);
}

test('signing flags default to off when unset', () => {
  const previousServer = process.env.SOLANA_TX_SIGNING_ENABLED;
  const previousClient = process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED;
  delete process.env.SOLANA_TX_SIGNING_ENABLED;
  delete process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED;
  assert.equal(serverTxSigningEnabled(), false);
  assert.equal(clientTxSigningEnabled(), false);
  process.env.SOLANA_TX_SIGNING_ENABLED = '1';
  process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED = 'yes';
  assert.equal(serverTxSigningEnabled(), false);
  assert.equal(clientTxSigningEnabled(), false);
  if (previousServer === undefined) delete process.env.SOLANA_TX_SIGNING_ENABLED;
  else process.env.SOLANA_TX_SIGNING_ENABLED = previousServer;
  if (previousClient === undefined) delete process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED;
  else process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED = previousClient;
});

test('the send route stays unavailable while the server flag is off', async () => {
  delete process.env.SOLANA_TX_SIGNING_ENABLED;
  const token = await sessionCookie();
  const { POST } = await import('../app/api/solana-send/route.js');
  const denied = await POST(jsonRequest(
    { transaction: 'AQID' },
    { cookie: `veriyield_solana_rpc=${token}` },
  ));
  assert.equal(denied.status, 503);
  const body = await denied.json();
  assert.equal(body.ok, false);
});

test('the send route stays unavailable unless both signing flags are exactly true', async () => {
  process.env.SOLANA_TX_SIGNING_ENABLED = 'true';
  delete process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED;
  const token = await sessionCookie();
  const { POST } = await import('../app/api/solana-send/route.js');
  const denied = await POST(jsonRequest(
    { transaction: await signedTransferWire() },
    {
      cookie: `veriyield_solana_rpc=${token}`,
      'x-real-ip': '203.0.113.10',
    },
  ));
  assert.equal(denied.status, 503);
  delete process.env.SOLANA_TX_SIGNING_ENABLED;
  process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED = 'true';
  const clientOnly = await POST(jsonRequest(
    { transaction: await signedTransferWire() },
    {
      cookie: `veriyield_solana_rpc=${token}`,
      'x-real-ip': '203.0.113.11',
    },
  ));
  assert.equal(clientOnly.status, 503);
  delete process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED;
});

test('send RPC prefers SOLANA_SEND_RPC_URL and otherwise falls back', () => {
  const previous = {
    send: process.env.SOLANA_SEND_RPC_URL,
    sim: process.env.SOLANA_SIM_RPC_URL,
    primary: process.env.SOLANA_RPC_URL,
    fallback: process.env.SOLANA_RPC_FALLBACK_URL,
  };
  delete process.env.SOLANA_SEND_RPC_URL;
  delete process.env.SOLANA_SIM_RPC_URL;
  delete process.env.SOLANA_RPC_URL;
  delete process.env.SOLANA_RPC_FALLBACK_URL;
  assert.equal(sendRpcUrls().length, 1);
  process.env.SOLANA_SEND_RPC_URL = 'http://127.0.0.1:8897';
  process.env.SOLANA_RPC_URL = 'http://127.0.0.1:8898';
  const both = sendRpcUrls();
  assert.equal(both[0], 'http://127.0.0.1:8897/');
  assert.equal(both[1], 'http://127.0.0.1:8898/');
  if (previous.send === undefined) delete process.env.SOLANA_SEND_RPC_URL;
  else process.env.SOLANA_SEND_RPC_URL = previous.send;
  if (previous.sim === undefined) delete process.env.SOLANA_SIM_RPC_URL;
  else process.env.SOLANA_SIM_RPC_URL = previous.sim;
  if (previous.primary === undefined) delete process.env.SOLANA_RPC_URL;
  else process.env.SOLANA_RPC_URL = previous.primary;
  if (previous.fallback === undefined) delete process.env.SOLANA_RPC_FALLBACK_URL;
  else process.env.SOLANA_RPC_FALLBACK_URL = previous.fallback;
});

test('the send helper accepts only a signed wire and rejects extra methods', async () => {
  assert.equal(parseSendRequest({ transaction: 'AQID', method: 'getBalance' }).ok, false);
  assert.equal(parseSendRequest({ transaction: 'not base64!!' }).ok, false);
  const unsigned = parseSendRequest({ transaction: 'AQID' });
  assert.equal(unsigned.ok, true);
  assert.equal(assertAlreadySigned('AQID').ok, false);
  const wire = await signedTransferWire();
  assert.equal(assertAlreadySigned(wire).ok, true);
});

test('the gated sign path never calls the wallet while the client flag is off', async () => {
  delete process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED;
  let called = 0;
  const wallet = {
    name: 'Mock',
    features: {
      'solana:signAndSendTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: [0],
        async signAndSendTransaction() {
          called += 1;
          throw new Error('must not sign');
        },
      },
    },
  };
  const result = await signAndSendPreparedTransaction({
    wallet,
    account: { address: 'Mock1111111111111111111111111111111111111' },
    transaction: new Uint8Array([1, 2, 3]),
    messageVersion: 0,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'signing disabled');
  assert.equal(called, 0);
});

test('when both flags are on, the send route still requires a session and a signed wire', async () => {
  process.env.SOLANA_TX_SIGNING_ENABLED = 'true';
  process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED = 'true';
  const token = await sessionCookie();
  const { POST } = await import('../app/api/solana-send/route.js');
  const noCookie = await POST(jsonRequest({ transaction: await signedTransferWire() }));
  assert.equal(noCookie.status, 403);

  const unsigned = await POST(jsonRequest(
    { transaction: 'AQID' },
    {
      cookie: `veriyield_solana_rpc=${token}`,
      'x-real-ip': '203.0.113.20',
    },
  ));
  assert.equal(unsigned.status, 400);

  const previousFetch = globalThis.fetch;
  const previousSend = process.env.SOLANA_SEND_RPC_URL;
  process.env.SOLANA_SEND_RPC_URL = 'http://127.0.0.1:8897';
  globalThis.fetch = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'sig111' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  try {
    const sent = await POST(jsonRequest(
      { transaction: await signedTransferWire() },
      {
        cookie: `veriyield_solana_rpc=${token}`,
        'x-real-ip': '203.0.113.21',
      },
    ));
    assert.equal(sent.status, 200);
    const body = await sent.json();
    assert.equal(body.ok, true);
    assert.equal(body.signature, 'sig111');
  } finally {
    globalThis.fetch = previousFetch;
    if (previousSend === undefined) delete process.env.SOLANA_SEND_RPC_URL;
    else process.env.SOLANA_SEND_RPC_URL = previousSend;
    delete process.env.SOLANA_TX_SIGNING_ENABLED;
    delete process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED;
  }
});

test('when both flags are on, a transaction with a disallowed program is rejected', async () => {
  process.env.SOLANA_TX_SIGNING_ENABLED = 'true';
  process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED = 'true';
  const token = await sessionCookie();
  const { POST } = await import('../app/api/solana-send/route.js');
  const payer = await generateKeyPairSigner();
  const recipient = await generateKeyPairSigner();
  const signed = await pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash({
      blockhash: '11111111111111111111111111111111',
      lastValidBlockHeight: 100n,
    }, tx),
    (tx) => appendTransactionMessageInstruction(getTransferSolInstruction({
      source: payer,
      destination: recipient.address,
      amount: lamports(1n),
    }), tx),
    (tx) => appendTransactionMessageInstruction({
      programAddress: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
      accounts: [],
      data: new Uint8Array([1]),
    }, tx),
    (tx) => signTransactionMessageWithSigners(tx),
  );
  const denied = await POST(jsonRequest(
    { transaction: getBase64EncodedWireTransaction(signed) },
    {
      cookie: `veriyield_solana_rpc=${token}`,
      'x-real-ip': '203.0.113.30',
    },
  ));
  assert.equal(denied.status, 400);
  const body = await denied.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, 'invalid request');
  delete process.env.SOLANA_TX_SIGNING_ENABLED;
  delete process.env.NEXT_PUBLIC_SOLANA_TX_SIGNING_ENABLED;
});

test('UI files never import the gated send path', () => {
  const roots = ['app/solana/_components', 'app/solana'];
  const files = ['app/solana/page.js'];
  for (const name of readdirSync(join(process.cwd(), 'app/solana/_components'))) {
    if (name.endsWith('.js')) files.push(join('app/solana/_components', name));
  }
  for (const file of files) {
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    assert.equal(source.includes('txSendPath'), false, file);
    assert.equal(source.includes('/api/solana-send'), false, file);
    assert.equal(/\bsignAndSendPreparedTransaction\b/.test(source), false, file);
  }
  const preview = readFileSync(join(process.cwd(), 'app/solana/_components/SolanaKaminoPreview.js'), 'utf8');
  assert.equal(preview.includes('Pre-sign review'), true);
  assert.equal(preview.includes('signAndSendPreparedTransaction'), false);
  void roots;
});
