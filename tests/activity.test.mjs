import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { sanitizeMemo, parseActivityTransaction, clampActivityPayload } from '../app/solana/_lib/activity.js';

const WALLET = 'Wae1tFake11111111111111111111111111111111';
const OTHER = 'Peer2Fake11111111111111111111111111111111';
const PEER = 'PeerFake1111111111111111111111111111111111';
const MINT = 'MintFake1111111111111111111111111111111111';
const UNKNOWN_MINT = 'UnkMintFake11111111111111111111111111111111';
const KAMINO = 'KmnoFake1111111111111111111111111111111111';
const SIG_A = 'SigAFake1111111111111111111111111111111111111111111111111111111111111111';
const SIG_B = 'SigBFake1111111111111111111111111111111111111111111111111111111111111111';
const TOKENS = [{ symbol: 'TEST', name: 'Test token', mint: MINT, decimals: 6 }];
const PROGRAMS = new Set([KAMINO]);

function tx(instructions, { err = null, logs = null } = {}) {
  return {
    meta: { err, logMessages: logs },
    transaction: { message: { instructions } },
  };
}

test('parser fixtures cover transfers, kamino, failures, memos, and missing decimals', () => {
  const incoming = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    blockTime: 1_700_000_000,
    transaction: tx([{
      programId: '11111111111111111111111111111111',
      parsed: { type: 'transfer', info: { source: PEER, destination: WALLET, lamports: 1_500_000_000 } },
    }]),
    tokens: TOKENS,
    kaminoPrograms: PROGRAMS,
  });
  assert.equal(incoming.label, 'SOL transfer');
  assert.equal(incoming.direction, 'in');
  assert.equal(incoming.amount, '1.5000');
  assert.equal(incoming.symbol, 'SOL');

  const outgoing = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_B,
    transaction: tx([{
      programId: '11111111111111111111111111111111',
      parsed: { type: 'transfer', info: { source: WALLET, destination: PEER, lamports: 2_000_000_000 } },
    }]),
  });
  assert.equal(outgoing.label, 'SOL transfer');
  assert.equal(outgoing.direction, 'out');

  const checked = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: tx([{
      program: 'spl-token',
      programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      parsed: {
        type: 'transferChecked',
        info: {
          authority: WALLET,
          mint: MINT,
          tokenAmount: { amount: '2500000', decimals: 6 },
        },
      },
    }]),
    tokens: TOKENS,
  });
  assert.equal(checked.label, 'Token transfer');
  assert.equal(checked.direction, 'out');
  assert.equal(checked.amount, '2.5000');
  assert.equal(checked.symbol, 'TEST');
  assert.equal(checked.unverified, false);

  const plain = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: tx([{
      program: 'spl-token-2022',
      programId: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
      parsed: { type: 'transfer', info: { destination: WALLET, mint: MINT, amount: '1000000' } },
    }]),
    tokens: TOKENS,
  });
  assert.equal(plain.label, 'Token transfer');
  assert.equal(plain.direction, 'in');
  assert.equal(plain.amount, '1.0000');

  const tokenAccount = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: {
      meta: {
        err: null,
        preTokenBalances: [],
        postTokenBalances: [{
          accountIndex: 1,
          mint: MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '1500000', decimals: 6 },
        }],
      },
      transaction: {
        message: {
          instructions: [{
            program: 'spl-token',
            programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            parsed: {
              type: 'transfer',
              info: {
                source: 'SrcAcctFake11111111111111111111111111111111',
                destination: 'TokAcctFake11111111111111111111111111111111',
                amount: '1500000',
              },
            },
          }],
        },
      },
    },
    tokens: TOKENS,
  });
  assert.equal(tokenAccount.label, 'Token transfer');
  assert.equal(tokenAccount.direction, 'in');
  assert.equal(tokenAccount.symbol, 'TEST');
  assert.equal(tokenAccount.amount, '1.5000');
  assert.equal(tokenAccount.unverified, false);

  const sentFromAccount = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: {
      meta: {
        err: null,
        preTokenBalances: [{
          accountIndex: 1,
          mint: MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '5000000', decimals: 6 },
        }],
        postTokenBalances: [{
          accountIndex: 1,
          mint: MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '2500000', decimals: 6 },
        }],
      },
      transaction: {
        message: {
          instructions: [{
            program: 'spl-token',
            programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            parsed: {
              type: 'transfer',
              info: {
                source: 'SrcAcctFake11111111111111111111111111111111',
                destination: 'TokAcctFake11111111111111111111111111111111',
                authority: WALLET,
                amount: '2500000',
              },
            },
          }],
        },
      },
    },
    tokens: TOKENS,
  });
  assert.equal(sentFromAccount.label, 'Token transfer');
  assert.equal(sentFromAccount.direction, 'out');
  assert.equal(sentFromAccount.amount, '2.5000');
  assert.equal(sentFromAccount.symbol, 'TEST');
  assert.equal(sentFromAccount.name, 'Test token');
  assert.equal(sentFromAccount.unverified, false);
  assert.equal(parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: null,
  }), null);

  const someoneElse = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: {
      meta: {
        err: null,
        preTokenBalances: [{
          accountIndex: 1,
          mint: MINT,
          owner: OTHER,
          uiTokenAmount: { amount: '5000000', decimals: 6 },
        }],
        postTokenBalances: [{
          accountIndex: 1,
          mint: MINT,
          owner: OTHER,
          uiTokenAmount: { amount: '2500000', decimals: 6 },
        }],
      },
      transaction: {
        message: {
          instructions: [{
            program: 'spl-token',
            programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            parsed: {
              type: 'transfer',
              info: {
                source: 'SrcAcctFake11111111111111111111111111111111',
                destination: 'TokAcctFake11111111111111111111111111111111',
                authority: OTHER,
                amount: '2500000',
              },
            },
          }],
        },
      },
    },
    tokens: TOKENS,
  });
  assert.equal(someoneElse.label, 'Unknown');
  assert.equal(someoneElse.direction, null);
  assert.equal(someoneElse.amount, null);
  assert.equal(someoneElse.symbol, null);
  assert.equal(someoneElse.name, null);
  assert.equal(JSON.stringify(someoneElse).includes('unscaled'), false);
  assert.equal(JSON.stringify(someoneElse).includes('Unverified'), false);

  const solAfterOther = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: tx([
      {
        program: 'spl-token',
        programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        parsed: {
          type: 'transfer',
          info: {
            source: 'SrcAcctFake11111111111111111111111111111111',
            destination: 'TokAcctFake11111111111111111111111111111111',
            authority: OTHER,
            amount: '2500000',
          },
        },
      },
      {
        programId: '11111111111111111111111111111111',
        parsed: { type: 'transfer', info: { source: WALLET, destination: PEER, lamports: 1_000_000_000 } },
      },
    ]),
  });
  assert.equal(solAfterOther.label, 'SOL transfer');
  assert.equal(solAfterOther.direction, 'out');
  assert.equal(solAfterOther.amount, '1.0000');
  assert.equal(solAfterOther.symbol, 'SOL');

  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const JITOSOL_MINT = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn';
  const splitTokens = [
    { symbol: 'USDC', name: 'USD Coin', mint: USDC_MINT, decimals: 6 },
    { symbol: 'JitoSOL', name: 'Jito Staked SOL', mint: JITOSOL_MINT, decimals: 9 },
  ];
  function owned(mint, owner, amount, decimals) {
    return { accountIndex: 1, mint, owner, uiTokenAmount: { amount, decimals } };
  }
  const splitBalances = {
    err: null,
    preTokenBalances: [
      owned(USDC_MINT, WALLET, '0', 6),
      owned(JITOSOL_MINT, WALLET, '2000000', 9),
    ],
    postTokenBalances: [
      owned(USDC_MINT, WALLET, '1500000', 6),
      owned(JITOSOL_MINT, WALLET, '0', 9),
    ],
  };
  const largerUi = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: {
      meta: splitBalances,
      transaction: {
        message: {
          instructions: [{
            program: 'spl-token',
            programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            parsed: {
              type: 'transfer',
              info: {
                source: 'SrcAcctFake11111111111111111111111111111111',
                destination: 'TokAcctFake11111111111111111111111111111111',
                amount: '1',
              },
            },
          }],
        },
      },
    },
    tokens: splitTokens,
  });
  assert.equal(largerUi.label, 'Token transfer');
  assert.equal(largerUi.direction, 'in');
  assert.equal(largerUi.amount, '1.5000');
  assert.equal(largerUi.symbol, 'USDC');
  const namedMint = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: {
      meta: splitBalances,
      transaction: {
        message: {
          instructions: [{
            program: 'spl-token',
            programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            parsed: {
              type: 'transferChecked',
              info: {
                source: 'SrcAcctFake11111111111111111111111111111111',
                destination: 'TokAcctFake11111111111111111111111111111111',
                mint: JITOSOL_MINT,
                tokenAmount: { amount: '2000000', decimals: 9 },
              },
            },
          }],
        },
      },
    },
    tokens: splitTokens,
  });
  assert.equal(namedMint.label, 'Token transfer');
  assert.equal(namedMint.direction, 'out');
  assert.equal(namedMint.amount, '0.0020');
  assert.equal(namedMint.symbol, 'JitoSOL');

  const named = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: tx([{ programId: KAMINO, parsed: { type: 'deposit', info: {} } }]),
    kaminoPrograms: PROGRAMS,
  });
  assert.equal(named.label, 'Kamino');
  assert.equal(JSON.stringify(named).includes('deposit'), false);

  const unnamed = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: tx([{ programId: KAMINO, parsed: { type: 'refreshReserves', info: {} } }]),
    kaminoPrograms: PROGRAMS,
  });
  assert.equal(unnamed.label, 'Kamino');

  const failed = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    listErr: { InstructionError: [0, 'Custom'] },
    transaction: tx([{
      program: 'spl-memo',
      parsed: 'should-not-show',
    }], { err: { InstructionError: [0, 'Custom'] }, logs: ['Program log: secret-log'] }),
  });
  assert.equal(failed.label, 'Failed');
  assert.equal(failed.memo, null);
  assert.equal(failed.amount, null);
  assert.equal(JSON.stringify(failed).includes('secret-log'), false);
  assert.equal(Object.hasOwn(failed, 'logs'), false);

  const memo = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: tx([
      {
        programId: '11111111111111111111111111111111',
        parsed: { type: 'transfer', info: { source: WALLET, destination: PEER, lamports: 1_000_000_000 } },
      },
      { program: 'spl-memo', parsed: `<b>paid</b> see ${'ht' + 'tps://'}evil.example/a` },
    ]),
  });
  assert.equal(memo.memo, null);
  assert.equal(JSON.stringify(memo).includes('ht' + 'tps://'), false);
  assert.equal(JSON.stringify(memo).includes('<'), false);
  assert.equal(sanitizeMemo('<em>hello</em>'), 'hello');
  assert.equal(sanitizeMemo('x'.repeat(90)).length, 80);

  const unknown = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: tx([{ programId: 'UnkFake1111111111111111111111111111111111', parsed: { type: 'swap', info: {} } }]),
    kaminoPrograms: PROGRAMS,
  });
  assert.equal(unknown.label, 'Unknown');

  const unscaled = parseActivityTransaction({
    wallet: WALLET,
    signature: SIG_A,
    transaction: tx([{
      program: 'spl-token',
      programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      parsed: { type: 'transfer', info: { authority: WALLET, mint: UNKNOWN_MINT, amount: '12345' } },
    }]),
    tokens: TOKENS,
  });
  assert.equal(unscaled.amount, '12345 unscaled');
  assert.equal(unscaled.name, 'Unverified token');
  assert.equal(unscaled.unverified, true);
});

test('the activity summary stays inside 32 KiB by dropping rows', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ label: 'Unknown', memo: 'm'.repeat(4000), n: index }));
  const clamped = clampActivityPayload({ ok: true, partial: false, rows });
  assert.equal(Buffer.byteLength(JSON.stringify(clamped)) <= 32 * 1024, true);
  assert.equal(clamped.partial, true);
  assert.equal(clamped.rows.length < rows.length, true);
});

function request(url, headers) {
  return {
    url,
    headers: {
      get(name) {
        return headers[name.toLowerCase()] ?? null;
      },
    },
  };
}

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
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
  const setCookie = response.headers.get('set-cookie') || '';
  return setCookie.split(';')[0].split('=').slice(1).join('=');
}

test('the activity route rejects bad requests and does not log or call mainnet', async () => {
  const logs = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const original = Object.fromEntries(methods.map((method) => [method, console[method]]));
  for (const method of methods) {
    console[method] = (...args) => logs.push(args.map(String).join(' '));
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1') throw new Error('unexpected host');
    return originalFetch(url, init);
  };

  const token = await sessionCookie();
  const wallet = WALLET;
  let calls = 0;
  const rpc = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    calls += 1;
    if (body.method === 'getSignaturesForAddress') {
      assert.equal(body.params[1].limit, 10);
      assert.equal(body.params[1].commitment, 'confirmed');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: [{ signature: SIG_A, blockTime: 1_700_000_000, err: null }],
      }));
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: tx([{
        programId: '11111111111111111111111111111111',
        parsed: { type: 'transfer', info: { source: wallet, destination: PEER, lamports: 1 } },
      }]),
    }));
  });

  process.env.SOLANA_RPC_URL = rpc.url;
  delete process.env.SOLANA_RPC_FALLBACK_URL;
  const { GET } = await import('../app/api/solana-activity/route.js');
  const headers = {
    host: 'veriyield.test',
    origin: 'https://veriyield.test',
    'sec-fetch-site': 'same-origin',
    cookie: `veriyield_solana_rpc=${token}`,
    'x-forwarded-for': '203.0.113.10',
  };

  try {
  const extra = await GET(request(`http://veriyield.test/api/solana-activity?address=${wallet}&limit=10`, headers));
  assert.equal(extra.status, 400);
  assert.equal((await extra.json()).error, 'invalid address');

  const shaped = await GET(request('http://veriyield.test/api/solana-activity?address=not-an-address', {
    ...headers,
    'x-forwarded-for': '203.0.113.11',
  }));
  assert.equal(shaped.status, 400);
  assert.equal(JSON.stringify(await shaped.json()).includes('not-an-address'), false);

  const cross = await GET(request(`http://veriyield.test/api/solana-activity?address=${wallet}`, {
    ...headers,
    origin: 'https://evil.test',
    'x-forwarded-for': '203.0.113.12',
  }));
  assert.equal(cross.status, 403);

  const missingCookie = await GET(request(`http://veriyield.test/api/solana-activity?address=${wallet}`, {
    ...headers,
    cookie: '',
    'x-forwarded-for': '203.0.113.13',
  }));
  assert.equal(missingCookie.status, 403);

  const ok = await GET(request(`http://veriyield.test/api/solana-activity?address=${wallet}`, headers));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'private, no-store');
  const payload = await ok.json();
  assert.equal(payload.rows[0].label, 'SOL transfer');
  assert.equal(Buffer.byteLength(JSON.stringify(payload)) <= 32 * 1024, true);
  assert.equal(JSON.stringify(payload).includes(wallet), false);
  const callsAfter = calls;
  const cached = await GET(request(`http://veriyield.test/api/solana-activity?address=${wallet}`, {
    ...headers,
    'x-forwarded-for': '203.0.113.14',
  }));
  assert.equal(cached.status, 200);
  assert.equal(calls, callsAfter);

  const joined = logs.join('\n');
  assert.equal(joined.includes(wallet), false);
  assert.equal(joined.includes(SIG_A), false);

  } finally {
    rpc.server.close();
    globalThis.fetch = originalFetch;
    for (const method of methods) console[method] = original[method];
  }
});

test('an oversized upstream transaction is dropped and the rest is partial', async () => {
  const token = await sessionCookie();
  const rpc = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body.method === 'getSignaturesForAddress') {
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: [
          { signature: SIG_A, blockTime: 1, err: null },
          { signature: SIG_B, blockTime: 1, err: null },
        ],
      }));
      return;
    }
    if (body.params[0] === SIG_B) {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { pad: 'x'.repeat(300_000) } }));
      return;
    }
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        meta: { err: null },
        transaction: { message: { instructions: [] } },
      },
    }));
  });
  process.env.SOLANA_RPC_URL = rpc.url;
  const { GET } = await import('../app/api/solana-activity/route.js');
  try {
  const response = await GET(request(`http://veriyield.test/api/solana-activity?address=${OTHER}`, {
    host: 'veriyield.test',
    origin: 'https://veriyield.test',
    'sec-fetch-site': 'same-origin',
    cookie: `veriyield_solana_rpc=${token}`,
    'x-forwarded-for': '203.0.113.40',
  }));
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.partial, true);
  assert.equal(payload.rows.length, 1);
  assert.equal(Buffer.byteLength(JSON.stringify(payload)) <= 32 * 1024, true);
  } finally {
    rpc.server.close();
  }
});

test('fallback is used once after an upstream 429, and session limits stay at 6', async () => {
  const token = await sessionCookie();
  let primaryCalls = 0;
  let fallbackCalls = 0;
  const primary = await listen(async (req, res) => {
    primaryCalls += 1;
    res.writeHead(429);
    res.end('no');
  });
  const fallback = await listen(async (req, res) => {
    fallbackCalls += 1;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body.method === 'getSignaturesForAddress') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: [] }));
      return;
    }
    res.writeHead(500);
    res.end('no');
  });
  process.env.SOLANA_RPC_URL = primary.url;
  process.env.SOLANA_RPC_FALLBACK_URL = fallback.url;
  const { GET } = await import('../app/api/solana-activity/route.js');
  const address = 'Fa11backFake111111111111111111111111111111';
  try {
    const response = await GET(request(`http://veriyield.test/api/solana-activity?address=${address}`, {
      host: 'veriyield.test',
      origin: 'https://veriyield.test',
      'sec-fetch-site': 'same-origin',
      cookie: `veriyield_solana_rpc=${token}`,
      'x-forwarded-for': '203.0.113.70',
    }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, partial: false, rows: [] });
    assert.equal(primaryCalls, 1);
    assert.equal(fallbackCalls, 1);
    const limited = await sessionCookie();
    let last = 0;
    for (let index = 0; index < 7; index += 1) {
      const attempt = await GET(request(`http://veriyield.test/api/solana-activity?address=${address}`, {
        host: 'veriyield.test',
        origin: 'https://veriyield.test',
        'sec-fetch-site': 'same-origin',
        cookie: `veriyield_solana_rpc=${limited}`,
        'x-forwarded-for': `203.0.113.${80 + index}`,
      }));
      last = attempt.status;
      await attempt.json();
    }
    assert.equal(last, 429);
  } finally {
    primary.server.close();
    fallback.server.close();
  }
});

test('unset RPC env uses the shared public fallback and one session secret', async () => {
  const previous = {
    url: process.env.SOLANA_RPC_URL,
    fallback: process.env.SOLANA_RPC_FALLBACK_URL,
    secret: process.env.SOLANA_RPC_PROXY_SECRET,
    vercel: process.env.VERCEL,
    env: process.env.VERCEL_ENV,
  };
  delete process.env.SOLANA_RPC_URL;
  delete process.env.SOLANA_RPC_FALLBACK_URL;
  delete process.env.SOLANA_RPC_PROXY_SECRET;
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  try {
    const { rpcUrls, proxySecret } = await import('../app/api/solana-upstream.js');
    const urls = rpcUrls();
    assert.equal(urls.length, 1);
    assert.equal(new URL(urls[0]).hostname, 'api.mainnet-beta.solana.com');
    const secret = proxySecret();
    assert.equal(proxySecret(), secret);
    assert.equal(secret.length >= 32, true);
    process.env.VERCEL = '1';
    delete process.env.VERCEL_ENV;
    assert.equal(proxySecret(), null);
  } finally {
    if (previous.url === undefined) delete process.env.SOLANA_RPC_URL;
    else process.env.SOLANA_RPC_URL = previous.url;
    if (previous.fallback === undefined) delete process.env.SOLANA_RPC_FALLBACK_URL;
    else process.env.SOLANA_RPC_FALLBACK_URL = previous.fallback;
    if (previous.secret === undefined) delete process.env.SOLANA_RPC_PROXY_SECRET;
    else process.env.SOLANA_RPC_PROXY_SECRET = previous.secret;
    if (previous.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous.vercel;
    if (previous.env === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous.env;
  }
});
