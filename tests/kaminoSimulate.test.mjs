import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { suggestedComputeUnitLimit } from '../app/solana/_lib/cuBudget.js';
import { estimatePriorityFee, percentileFee, priorityFeeLamports } from '../app/solana/_lib/priorityFee.js';
import { decodeSimulationError, summarizeLogs } from '../app/solana/_lib/txErrors.js';
import {
  KLEND_PROGRAM_ID,
  KLEND_STAGING_PROGRAM_ID,
  amountToRaw,
  isAllowedMarket,
  isAllowedProgram,
  isListedMint,
  parsePreviewRequest,
} from '../app/solana/_lib/kaminoSimulateInput.js';
import { MAIN_MARKET } from '../app/solana/_lib/kaminoSource.js';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import { simRpcUrls } from '../app/api/solana-upstream.js';

const WALLET = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';
const RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
const USDC = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');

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
    ...request('http://veriyield.test/api/kamino-simulate', {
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
  const setCookie = response.headers.getSetCookie()[0] || '';
  return setCookie.split(';')[0].split('=').slice(1).join('=');
}

test('compute-unit margin adds 15 percent and rounds up', () => {
  assert.equal(suggestedComputeUnitLimit(100), 115);
  assert.equal(suggestedComputeUnitLimit(101), 117);
  assert.equal(suggestedComputeUnitLimit(0), 0);
  assert.equal(suggestedComputeUnitLimit(1_400_000), 1_400_000);
  assert.equal(suggestedComputeUnitLimit(100n), 115);
  assert.equal(suggestedComputeUnitLimit(-1), null);
  assert.equal(suggestedComputeUnitLimit(1.5), null);
});

test('priority fee for v0 is price times limit over one million, rounded up', () => {
  assert.equal(priorityFeeLamports(1_000, 200_000), 200);
  assert.equal(priorityFeeLamports(1, 1), 1);
  assert.equal(priorityFeeLamports(0, 200_000), 0);
  assert.equal(percentileFee([{ prioritizationFee: 10 }, { prioritizationFee: 30 }, { prioritizationFee: 20 }], 75), 30);
  assert.deepEqual(estimatePriorityFee([{ prioritizationFee: 1000 }], 200_000), {
    microLamportsPerComputeUnit: 1000,
    computeUnitLimit: 200_000,
    estimatedLamports: 200,
  });
});

test('simulation errors decode to plain words', () => {
  assert.equal(
    decodeSimulationError({ InstructionError: [2, { Custom: 6008 }] }),
    'The reserve does not have enough liquidity for this amount.',
  );
  assert.equal(
    decodeSimulationError({ InstructionError: [0, { Custom: 6039 }] }),
    'The oracle price is too old.',
  );
  assert.equal(
    decodeSimulationError({ InstructionError: [1, { Custom: 1 }] }, ['Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: insufficient funds']),
    'The wallet does not have enough of this token.',
  );
  assert.equal(decodeSimulationError('InsufficientFundsForFee'), 'The wallet does not have enough SOL for fees or rent.');
  assert.equal(decodeSimulationError('InvalidAccountForFee'), 'This wallet cannot pay the transaction fee. It may have no SOL.');
  assert.equal(decodeSimulationError(null), null);
  assert.deepEqual(summarizeLogs(['Program log: first', 'Program log: ok', 'see https://rpc.example/x']), ['Program log: first', 'Program log: ok', 'see']);
  assert.equal(summarizeLogs(Array.from({ length: 12 }, (_, i) => `line ${i}`)).length, 8);
  assert.equal(summarizeLogs(Array.from({ length: 12 }, (_, i) => `line ${i}`))[0], 'line 4');
});

test('preview input validation and address allowlist reject bad requests', () => {
  assert.equal(parsePreviewRequest(null).ok, false);
  assert.equal(parsePreviewRequest({ wallet: WALLET, action: 'deposit', reserve: RESERVE }).ok, false);
  assert.equal(parsePreviewRequest({ wallet: WALLET, action: 'flash', reserve: RESERVE, amount: '1' }).error, 'invalid action');
  assert.equal(parsePreviewRequest({ wallet: 'not-an-address', action: 'deposit', reserve: RESERVE, amount: '1' }).error, 'invalid address');
  assert.equal(parsePreviewRequest({ wallet: WALLET, action: 'deposit', reserve: RESERVE, amount: '0' }).error, 'invalid amount');
  assert.equal(parsePreviewRequest({ wallet: WALLET, action: 'repay', reserve: RESERVE, amount: '1.25' }).ok, true);
  assert.equal(amountToRaw('1.25', 6), 1_250_000n);
  assert.equal(amountToRaw('1.1234567', 6), null);
  assert.equal(isAllowedMarket(MAIN_MARKET), true);
  assert.equal(isAllowedMarket(WALLET), false);
  assert.equal(isAllowedProgram(KLEND_PROGRAM_ID), true);
  assert.equal(isAllowedProgram(KLEND_STAGING_PROGRAM_ID), false);
  assert.equal(isListedMint(USDC.mint), true);
  assert.equal(isListedMint(WALLET), false);
});

test('simulation RPC falls back to the read RPC list', () => {
  const previous = {
    sim: process.env.SOLANA_SIM_RPC_URL,
    primary: process.env.SOLANA_RPC_URL,
    fallback: process.env.SOLANA_RPC_FALLBACK_URL,
  };
  delete process.env.SOLANA_SIM_RPC_URL;
  delete process.env.SOLANA_RPC_URL;
  delete process.env.SOLANA_RPC_FALLBACK_URL;
  const fallbackOnly = simRpcUrls();
  assert.equal(fallbackOnly.length, 1);
  process.env.SOLANA_SIM_RPC_URL = 'http://127.0.0.1:8899';
  process.env.SOLANA_RPC_URL = 'http://127.0.0.1:8898';
  const both = simRpcUrls();
  assert.equal(both[0], 'http://127.0.0.1:8899/');
  assert.equal(both[1], 'http://127.0.0.1:8898/');
  if (previous.sim === undefined) delete process.env.SOLANA_SIM_RPC_URL;
  else process.env.SOLANA_SIM_RPC_URL = previous.sim;
  if (previous.primary === undefined) delete process.env.SOLANA_RPC_URL;
  else process.env.SOLANA_RPC_URL = previous.primary;
  if (previous.fallback === undefined) delete process.env.SOLANA_RPC_FALLBACK_URL;
  else process.env.SOLANA_RPC_FALLBACK_URL = previous.fallback;
});

test('the simulate route rejects bad origin, cookie, and body before building', async () => {
  const token = await sessionCookie();
  const { POST } = await import('../app/api/kamino-simulate/route.js');
  const denied = await POST(jsonRequest(
    { wallet: WALLET, action: 'deposit', reserve: RESERVE, amount: '1' },
    { origin: 'https://evil.test' },
  ));
  assert.equal(denied.status, 403);

  const noCookie = await POST(jsonRequest({ wallet: WALLET, action: 'deposit', reserve: RESERVE, amount: '1' }));
  assert.equal(noCookie.status, 403);

  const badAction = await POST(jsonRequest(
    { wallet: WALLET, action: 'flash', reserve: RESERVE, amount: '1' },
    { cookie: `veriyield_solana_rpc=${token}` },
  ));
  assert.equal(badAction.status, 400);
  const badBody = await badAction.json();
  assert.equal(badBody.ok, false);
  assert.equal(JSON.stringify(badBody).includes('transaction'), false);
});

test('client Solana modules do not import klend-sdk or sign', () => {
  const roots = [
    'app/solana/_components',
    'app/solana/_lib',
  ];
  const files = [];
  for (const root of roots) {
    for (const name of readdirSync(join(process.cwd(), root))) {
      if (name.endsWith('.js')) files.push(join(root, name));
    }
  }
  files.push('app/solana/page.js');
  const gated = new Set(['app/solana/_lib/txSendPath.js']);
  for (const file of files) {
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    assert.equal(source.includes('@kamino-finance/klend-sdk'), false, file);
    if (gated.has(file)) {
      assert.equal(source.includes('clientTxSigningEnabled'), true, file);
      assert.match(source, /if \(!clientTxSigningEnabled\(\)\)/);
      continue;
    }
    assert.equal(/\bsignTransaction\s*\(/.test(source), false, file);
    assert.equal(/\bsignAndSendTransaction\s*\(/.test(source), false, file);
    assert.equal(/\bsendTransaction\s*\(/.test(source), false, file);
    assert.equal(source.includes('txSendPath'), false, file);
    assert.equal(source.includes('/api/solana-send'), false, file);
  }
  const preview = readFileSync(join(process.cwd(), 'app/solana/_components/SolanaKaminoPreview.js'), 'utf8');
  assert.equal(preview.includes('The preview is busy. Try again.'), true);
  const server = readFileSync(join(process.cwd(), 'app/api/kamino-simulate/_lib/simulate.js'), 'utf8');
  assert.equal(server.includes('getAllConfigurations'), false);
  assert.equal(server.includes('getProgramAccounts'), false);
  assert.equal(server.includes('signTransaction'), false);
  assert.equal(server.includes('sendTransaction'), false);
  assert.equal(server.includes('sigVerify: false'), true);
});
