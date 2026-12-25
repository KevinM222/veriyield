import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { address, createSolanaRpc } from '@solana/kit';
import {
  HEALTH_HEALTHY,
  HEALTH_LIQUIDATABLE,
  HEALTH_WATCH,
  healthFromStats,
  obligationFromSnapshot,
  positionsView,
} from '../app/solana/_lib/kaminoPositions.js';
import { KLEND_PROGRAM_ID, KAMINO_MAIN_MARKET } from '../app/solana/_lib/kaminoSimulateInput.js';
import { MAIN_MARKET } from '../app/solana/_lib/kaminoSource.js';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import { DEFAULT_KLEND_PROGRAM_ID } from '@kamino-finance/klend-sdk';
import { publicRpcUrl } from '../app/api/solana-rpc/_lib/selector.js';
import {
  loadKaminoPositions,
  resetPositionsCache,
  setPositionsLoaderForTests,
  snapshotFromObligation,
} from '../app/api/kamino-positions/_lib/load.js';
import { resetKaminoPositionsRouteState } from '../app/api/kamino-positions/route.js';

const WALLET = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';
const OBLIGATION = '5Rvm48nSVMsqmNJovS4kVAWUS6HX9jRiG3UsPq5VsyPV';
const USDC = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');
const SOL_MINT = 'So11111111111111111111111111111111111111112';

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

async function sessionCookie(wallet) {
  process.env.SOLANA_RPC_PROXY_SECRET = 's'.repeat(32);
  delete process.env.VERCEL;
  process.env.VERCEL_ENV = 'development';
  const { GET } = await import('../app/api/solana-rpc/route.js');
  const href = wallet
    ? `http://veriyield.test/api/solana-rpc?wallet=${encodeURIComponent(wallet)}`
    : 'http://veriyield.test/api/solana-rpc';
  const response = await GET(request(href, {
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
  }));
  const cookies = response.headers.getSetCookie();
  const match = cookies.find((cookie) => cookie.includes('Path=/api/kamino-positions')) || cookies[0] || '';
  return match.split(';')[0].split('=').slice(1).join('=');
}

const healthySnapshot = {
  address: OBLIGATION,
  deposits: [{ mint: USDC.mint, symbol: 'USDC', amount: 100, usd: 100 }],
  borrows: [{ mint: SOL_MINT, symbol: 'SOL', amount: 0.2, usd: 30 }],
  depositedUsd: 100,
  borrowedUsd: 30,
  netValueUsd: 70,
  ltv: 0.3,
  borrowLimitUsd: 75,
  liquidationLtv: 0.8,
};

test('program and market ids match the klend SDK and existing Kamino constants', () => {
  assert.equal(KAMINO_MAIN_MARKET, MAIN_MARKET);
  assert.equal(KAMINO_MAIN_MARKET, '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF');
  assert.equal(KLEND_PROGRAM_ID, 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD');
  assert.equal(DEFAULT_KLEND_PROGRAM_ID, KLEND_PROGRAM_ID);
});

test('health uses LTV against liquidation LTV', () => {
  assert.deepEqual(healthFromStats(0.2, 0.8, 10), { health: HEALTH_HEALTHY, healthLabel: 'Healthy' });
  assert.deepEqual(healthFromStats(0.75, 0.8, 10), { health: HEALTH_WATCH, healthLabel: 'Watch' });
  assert.deepEqual(healthFromStats(0.81, 0.8, 10), { health: HEALTH_LIQUIDATABLE, healthLabel: 'Liquidation risk' });
  assert.deepEqual(healthFromStats(0, 0.8, 0), { health: HEALTH_HEALTHY, healthLabel: 'Healthy' });
});

test('obligation snapshots format deposits, borrows, net value, and LTV', () => {
  const view = obligationFromSnapshot(healthySnapshot);
  assert.equal(view.deposits[0].symbol, 'USDC');
  assert.equal(view.deposits[0].amount, '100.0000');
  assert.equal(view.deposits[0].usd, '$100.00');
  assert.equal(view.borrows[0].symbol, 'SOL');
  assert.equal(view.borrows[0].usd, '$30.00');
  assert.equal(view.netValueUsd, '$70.00');
  assert.equal(view.ltv, '30.0%');
  assert.equal(view.borrowLimitUsd, '$75.00');
  assert.equal(view.liquidationLtv, '80.0%');
  assert.equal(view.health, HEALTH_HEALTHY);
  assert.equal(view.partial, false);
});

test('missing USD figures mark the obligation degraded', () => {
  const view = positionsView([{
    ...healthySnapshot,
    deposits: [{ mint: USDC.mint, symbol: 'USDC', amount: 100, usd: null }],
    netValueUsd: null,
  }]);
  assert.equal(view.positionState, 'degraded');
  assert.equal(view.partial, true);
  assert.equal(view.obligations[0].deposits[0].usd, null);
});

test('an empty snapshot list is an empty position state', () => {
  assert.deepEqual(positionsView([]), { obligations: [], partial: false, positionState: 'empty' });
});

test('an obligation with no deposits and no borrows is empty, not degraded', () => {
  const view = positionsView([{
    address: OBLIGATION,
    deposits: [],
    borrows: [],
    depositedUsd: 0,
    borrowedUsd: 0,
    netValueUsd: 0,
    ltv: 0,
    borrowLimitUsd: 0,
    liquidationLtv: 0,
  }]);
  assert.deepEqual(view, { obligations: [], partial: false, positionState: 'empty' });
  const mapped = obligationFromSnapshot({
    address: OBLIGATION,
    deposits: [],
    borrows: [],
  });
  assert.equal(mapped.empty, true);
  assert.equal(mapped.partial, false);
});

test('snapshotFromObligation reads SDK-shaped deposits and stats', () => {
  const snapshot = snapshotFromObligation(
    { getReserveByAddress: () => ({ getTokenSymbol: () => 'USDC' }) },
    {
      obligationAddress: OBLIGATION,
      getDeposits: () => [{
        mintAddress: USDC.mint,
        reserveAddress: 'D6q6wuobro6MPQbGCq2w8C1z3p5s5h3k3k3k3k3k3k3k',
        amount: { toNumber: () => 100_000_000 },
        mintFactor: { toNumber: () => 1_000_000 },
        marketValueRefreshed: { toNumber: () => 100 },
      }],
      getBorrows: () => [],
      refreshedStats: {
        userTotalDeposit: { toNumber: () => 100 },
        userTotalBorrow: { toNumber: () => 0 },
        netAccountValue: { toNumber: () => 100 },
        loanToValue: { toNumber: () => 0 },
        borrowLimit: { toNumber: () => 75 },
        liquidationLtv: { toNumber: () => 0.8 },
      },
    },
  );
  assert.equal(snapshot.deposits[0].amount, 100);
  assert.equal(snapshot.deposits[0].usd, 100);
  const view = obligationFromSnapshot(snapshot);
  assert.equal(view.deposits[0].amount, '100.0000');
  assert.equal(view.healthLabel, 'Healthy');
});

test('the positions route rejects bad origin, cookie, and wallet before loading', async () => {
  resetKaminoPositionsRouteState();
  resetPositionsCache();
  const token = await sessionCookie(WALLET);
  const { GET } = await import('../app/api/kamino-positions/route.js');
  const denied = await GET(request(`http://veriyield.test/api/kamino-positions?wallet=${WALLET}`, {
    host: 'veriyield.test',
    origin: 'https://evil.test',
    cookie: `veriyield_solana_rpc=${token}`,
  }));
  assert.equal(denied.status, 403);

  const noCookie = await GET(request(`http://veriyield.test/api/kamino-positions?wallet=${WALLET}`, {
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
  }));
  assert.equal(noCookie.status, 403);

  const badWallet = await GET(request('http://veriyield.test/api/kamino-positions?wallet=not-a-wallet', {
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
    cookie: `veriyield_solana_rpc=${token}`,
  }));
  assert.equal(badWallet.status, 400);
});

test('the positions route serves a cached mocked obligation view', async () => {
  resetKaminoPositionsRouteState();
  resetPositionsCache();
  let loads = 0;
  setPositionsLoaderForTests(async (wallet) => {
    loads += 1;
    assert.equal(wallet, WALLET);
    return {
      ok: true,
      partial: false,
      positionState: 'ready',
      obligations: [obligationFromSnapshot(healthySnapshot)],
      market: MAIN_MARKET,
      program: KLEND_PROGRAM_ID,
    };
  });
  const token = await sessionCookie(WALLET);
  const { GET } = await import('../app/api/kamino-positions/route.js');
  const headers = {
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
    cookie: `veriyield_solana_rpc=${token}`,
  };
  const first = await GET(request(`http://veriyield.test/api/kamino-positions?wallet=${WALLET}`, headers));
  assert.equal(first.status, 200);
  const body = await first.json();
  assert.equal(body.ok, true);
  assert.equal(body.positionState, 'ready');
  assert.equal(body.obligations[0].netValueUsd, '$70.00');
  assert.equal(body.market, MAIN_MARKET);
  const second = await GET(request(`http://veriyield.test/api/kamino-positions?wallet=${WALLET}`, headers));
  assert.equal(second.status, 200);
  assert.equal(loads, 1);
  resetPositionsCache();
  resetKaminoPositionsRouteState();
});

test('the positions route reports empty and degraded mocked states', async () => {
  resetKaminoPositionsRouteState();
  resetPositionsCache();
  const token = await sessionCookie(WALLET);
  const { GET } = await import('../app/api/kamino-positions/route.js');
  const headers = {
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
    cookie: `veriyield_solana_rpc=${token}`,
  };

  setPositionsLoaderForTests(async () => ({
    ok: true,
    partial: false,
    positionState: 'empty',
    obligations: [],
    market: MAIN_MARKET,
    program: KLEND_PROGRAM_ID,
  }));
  const empty = await GET(request(`http://veriyield.test/api/kamino-positions?wallet=${WALLET}`, headers));
  assert.equal((await empty.json()).positionState, 'empty');

  resetKaminoPositionsRouteState();
  setPositionsLoaderForTests(async () => ({
    ok: true,
    partial: true,
    positionState: 'degraded',
    obligations: [obligationFromSnapshot({ ...healthySnapshot, ltv: null })],
    market: MAIN_MARKET,
    program: KLEND_PROGRAM_ID,
  }));
  const degraded = await GET(request(`http://veriyield.test/api/kamino-positions?wallet=${WALLET}`, headers));
  const degradedBody = await degraded.json();
  assert.equal(degradedBody.positionState, 'degraded');
  assert.equal(degradedBody.partial, true);

  resetKaminoPositionsRouteState();
  setPositionsLoaderForTests(async () => ({ ok: false, status: 503, error: 'unavailable' }));
  const failed = await GET(request(`http://veriyield.test/api/kamino-positions?wallet=${WALLET}`, headers));
  assert.equal(failed.status, 503);
  resetPositionsCache();
  resetKaminoPositionsRouteState();
});

test('client Solana modules do not import klend-sdk', () => {
  const roots = ['app/solana/_components', 'app/solana/_lib'];
  const files = [];
  for (const root of roots) {
    for (const name of readdirSync(join(process.cwd(), root))) {
      if (name.endsWith('.js')) files.push(join(root, name));
    }
  }
  files.push('app/solana/page.js');
  for (const file of files) {
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    assert.equal(source.includes('@kamino-finance/klend-sdk'), false, file);
  }
  const server = readFileSync(join(process.cwd(), 'app/api/kamino-positions/_lib/load.js'), 'utf8');
  const market = readFileSync(join(process.cwd(), 'app/api/kamino-market.js'), 'utf8');
  assert.equal(market.includes('@kamino-finance/klend-sdk'), true);
  assert.equal(market.includes('getProgramAccounts'), false);
  assert.equal(server.includes('signTransaction'), false);
  assert.equal(server.includes('sendTransaction'), false);
  assert.equal(market.includes('signTransaction'), false);
  assert.equal(market.includes('sendTransaction'), false);
});

test('klend program and main market accounts match onchain when RPC is reachable', async (t) => {
  const rpc = createSolanaRpc(publicRpcUrl());
  let program;
  let market;
  try {
    program = await rpc.getAccountInfo(address(KLEND_PROGRAM_ID), { encoding: 'base64', commitment: 'confirmed' }).send({
      abortSignal: AbortSignal.timeout(8_000),
    });
    market = await rpc.getAccountInfo(address(MAIN_MARKET), { encoding: 'base64', commitment: 'confirmed' }).send({
      abortSignal: AbortSignal.timeout(8_000),
    });
  } catch {
    t.skip('public RPC unavailable');
    return;
  }
  if (!program?.value || !market?.value) {
    t.skip('public RPC returned no account data');
    return;
  }
  assert.equal(program.value.executable, true);
  assert.equal(String(market.value.owner), KLEND_PROGRAM_ID);
});

test('loadKaminoPositions uses the test loader override', async () => {
  resetPositionsCache();
  setPositionsLoaderForTests(async () => ({ ok: true, positionState: 'empty', obligations: [], partial: false }));
  const result = await loadKaminoPositions(WALLET, ['http://127.0.0.1:8899']);
  assert.equal(result.ok, true);
  resetPositionsCache();
});
