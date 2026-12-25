import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { loadKaminoPositions, resetPositionsCache } from '../app/api/kamino-positions/_lib/load.js';
import { simulateKaminoAction, resetSimulateCache } from '../app/api/kamino-simulate/_lib/simulate.js';

const WALLET = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';
const RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';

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

test('simulate succeeds when getProgramAccounts is refused with HTTP 429', { timeout: 60_000 }, async (t) => {
  const methods = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      const raw = Buffer.concat(chunks);
      let parsed = {};
      try {
        parsed = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        parsed = {};
      }
      const method = Array.isArray(parsed) ? parsed[0]?.method : parsed?.method;
      methods.push(method);
      if (method === 'getProgramAccounts') {
        response.writeHead(429, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: 429, message: '' }, id: parsed?.id ?? 1 }));
        return;
      }
      try {
        const upstream = await fetch('https://api.mainnet-beta.solana.com', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: raw,
        });
        const text = await upstream.text();
        response.writeHead(upstream.status, { 'content-type': 'application/json' });
        response.end(text);
      } catch {
        response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: 502, message: 'bad gateway' }, id: 1 }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  resetPositionsCache();
  resetSimulateCache();
  try {
    let simulate;
    try {
      simulate = await simulateKaminoAction({
        wallet: WALLET,
        action: 'deposit',
        reserve: RESERVE,
        amount: '1',
      }, [url]);
    } catch {
      t.skip('public RPC unavailable');
      return;
    }
    if (simulate?.status === 429) {
      assert.fail(`simulate stayed busy: ${simulate.error}`);
    }
    if (!simulate?.ok) {
      t.skip(`public RPC could not simulate: ${simulate?.status} ${simulate?.error}`);
      return;
    }
    assert.equal(simulate.ok, true);
    assert.equal(methods.includes('getProgramAccounts'), false, methods.join(','));
  } finally {
    server.close();
    resetPositionsCache();
    resetSimulateCache();
  }
});

test('positions load from public RPC without getProgramAccounts when the network is reachable', { timeout: 45_000 }, async (t) => {
  resetPositionsCache();
  const started = Date.now();
  let result;
  try {
    result = await loadKaminoPositions(WALLET, ['https://api.mainnet-beta.solana.com']);
  } catch {
    t.skip('public RPC unavailable');
    return;
  }
  if (!result?.ok) {
    t.skip(`public RPC could not load the market in ${Date.now() - started}ms`);
    return;
  }
  assert.equal(result.ok, true);
  assert.equal(['empty', 'ready', 'degraded'].includes(result.positionState), true);
});
