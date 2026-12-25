import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { loadKaminoPositions, resetPositionsCache } from '../app/api/kamino-positions/_lib/load.js';
import { simulateKaminoAction, resetSimulateCache } from '../app/api/kamino-simulate/_lib/simulate.js';
import { KAMINO_HOST, MAIN_MARKET } from '../app/solana/_lib/kaminoSource.js';

const WALLET = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';
const RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/kaminoSimulate.json', import.meta.url), 'utf8'));

function startRpc(methods) {
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let parsed = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        parsed = {};
      }
      const reply = (item) => {
        const method = item?.method;
        methods.push(method);
        if (method === 'getSlot') return { jsonrpc: '2.0', id: item.id, result: 1 };
        if (method === 'getProgramAccounts') {
          return { jsonrpc: '2.0', id: item.id, error: { code: -32005, message: 'GPA disabled' } };
        }
        if (method === 'getAccountInfo' || method === 'getMultipleAccounts') {
          const value = method === 'getMultipleAccounts'
            ? (item.params?.[0] || []).map(() => null)
            : null;
          return { jsonrpc: '2.0', id: item.id, result: { context: { slot: 1 }, value } };
        }
        return { jsonrpc: '2.0', id: item.id, error: { code: -32601, message: 'unsupported' } };
      };
      const body = Array.isArray(parsed) ? parsed.map(reply) : reply(parsed);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function accountResult(address) {
  return FIXTURE.accounts[address] || null;
}

function fixtureReply(item) {
  const method = item?.method;
  const id = item?.id ?? 1;
  if (method === 'getProgramAccounts') {
    return { status: 429, body: { jsonrpc: '2.0', error: { code: 429, message: '' }, id } };
  }
  if (method === 'getSlot') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: FIXTURE.slot } };
  }
  if (method === 'getBlockTime') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: FIXTURE.blockTime } };
  }
  if (method === 'getLatestBlockhash') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: FIXTURE.blockhash } };
  }
  if (method === 'simulateTransaction') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: FIXTURE.simulation } };
  }
  if (method === 'getRecentPrioritizationFees') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: [] } };
  }
  if (method === 'getAccountInfo') {
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: { context: { slot: FIXTURE.slot }, value: accountResult(item.params?.[0]) },
      },
    };
  }
  if (method === 'getMultipleAccounts') {
    const addresses = item.params?.[0] || [];
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          context: { slot: FIXTURE.slot },
          value: addresses.map((address) => accountResult(address)),
        },
      },
    };
  }
  return { status: 200, body: { jsonrpc: '2.0', id, error: { code: -32601, message: 'unsupported' } } };
}

function startFixtureRpc(methods) {
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let parsed = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        parsed = {};
      }
      const items = Array.isArray(parsed) ? parsed : [parsed];
      const replies = items.map((item) => {
        methods.push(item?.method);
        return fixtureReply(item);
      });
      const refused = replies.some((reply) => reply.status === 429);
      response.writeHead(refused ? 429 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(Array.isArray(parsed) ? replies.map((reply) => reply.body) : replies[0].body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function installOfflineFetch() {
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'http://127.0.0.1');
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
      return previous(input, init);
    }
    if (url.hostname === KAMINO_HOST && url.pathname === `/kamino-market/${MAIN_MARKET}/reserves/metrics`) {
      return new Response(JSON.stringify(FIXTURE.catalog), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.hostname === KAMINO_HOST) {
      return new Response('[]', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error('offline fixture refused an external request');
  };
  return () => {
    globalThis.fetch = previous;
  };
}

test('positions and simulate do not call getProgramAccounts when GPA is rejected', { timeout: 30_000 }, async () => {
  const methods = [];
  const rpc = await startRpc(methods);
  const url = `http://127.0.0.1:${rpc.address().port}`;
  resetPositionsCache();
  resetSimulateCache();
  try {
    const positions = await loadKaminoPositions(WALLET, [url]);
    const simulate = await simulateKaminoAction({
      wallet: WALLET,
      action: 'deposit',
      reserve: RESERVE,
      amount: '1',
    }, [url]);
    assert.equal(methods.includes('getProgramAccounts'), false, methods.join(','));
    assert.equal(methods.includes('getSlot'), true);
    assert.equal(positions.ok, false);
    assert.equal(simulate.ok, false);
  } finally {
    rpc.close();
    resetPositionsCache();
    resetSimulateCache();
  }
});

test('simulate succeeds from offline fixtures when getProgramAccounts is refused with HTTP 429', { timeout: 30_000 }, async () => {
  const methods = [];
  const server = await startFixtureRpc(methods);
  const url = `http://127.0.0.1:${server.address().port}`;
  const restoreFetch = installOfflineFetch();
  resetPositionsCache();
  resetSimulateCache();
  try {
    const simulate = await simulateKaminoAction({
      wallet: WALLET,
      action: 'deposit',
      reserve: RESERVE,
      amount: '1',
    }, [url]);
    assert.equal(simulate.ok, true, `${simulate.status} ${simulate.error || ''}`);
    assert.equal(methods.includes('getProgramAccounts'), false, methods.join(','));
    assert.equal(simulate.preview.instructions.includes('refreshScopePrices'), true, (simulate.preview.instructions || []).join(','));
    assert.equal(methods.includes('simulateTransaction'), true);
    assert.equal(methods.includes('getLatestBlockhash'), true);
    assert.equal(methods.includes('getMultipleAccounts'), true);
  } finally {
    restoreFetch();
    server.close();
    resetPositionsCache();
    resetSimulateCache();
  }
});

test('positions load from offline fixtures without getProgramAccounts', { timeout: 30_000 }, async () => {
  const methods = [];
  const server = await startFixtureRpc(methods);
  const url = `http://127.0.0.1:${server.address().port}`;
  const restoreFetch = installOfflineFetch();
  resetPositionsCache();
  resetSimulateCache();
  try {
    const positions = await loadKaminoPositions(WALLET, [url]);
    assert.equal(positions.ok, true, `${positions.status} ${positions.error || ''}`);
    assert.equal(['empty', 'ready', 'degraded'].includes(positions.positionState), true);
    assert.equal(methods.includes('getProgramAccounts'), false, methods.join(','));
  } finally {
    restoreFetch();
    server.close();
    resetPositionsCache();
    resetSimulateCache();
  }
});
