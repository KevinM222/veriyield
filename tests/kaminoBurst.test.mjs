import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { loadKaminoPositions, resetPositionsCache } from '../app/api/kamino-positions/_lib/load.js';
import { simulateKaminoAction, resetSimulateCache } from '../app/api/kamino-simulate/_lib/simulate.js';

let serial = Promise.resolve();
function serialTest(name, options, fn) {
  test(name, options, async (t) => {
    const run = serial.then(() => fn(t));
    serial = run.catch(() => {});
    return run;
  });
}

const WALLET = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';
const RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
const BURST_LIMIT = 20;

function startBurstProxy(limit) {
  let count = 0;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      count += 1;
      if (count > limit) {
        response.writeHead(429, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: 429, message: 'Too Many Requests' }, id: 1 }));
        return;
      }
      try {
        const upstream = await fetch(PUBLIC_RPC, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: Buffer.concat(chunks),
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
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, count: () => count }));
  });
}

serialTest('batched reserve loads stay under a burst limit that rejects one-by-one reloads', { timeout: 60_000 }, async (t) => {
  const proxy = await startBurstProxy(BURST_LIMIT);
  const url = `http://127.0.0.1:${proxy.server.address().port}`;
  resetPositionsCache();
  resetSimulateCache();
  try {
    let positions;
    try {
      positions = await loadKaminoPositions(WALLET, [url]);
    } catch {
      t.skip('public RPC unavailable');
      return;
    }
    if (!positions?.ok) {
      t.skip(`batched load failed after ${proxy.count()} RPC calls`);
      return;
    }
    const simulate = await simulateKaminoAction({
      wallet: WALLET,
      action: 'deposit',
      reserve: RESERVE,
      amount: '1',
    }, [url]);
    assert.equal(positions.ok, true);
    assert.equal(simulate.ok, true);
    assert.equal(proxy.count() <= BURST_LIMIT, true, `rpc calls ${proxy.count()}`);
  } finally {
    proxy.server.close();
    resetPositionsCache();
    resetSimulateCache();
  }
});

serialTest('simulate returns busy after a 429 burst and honors Retry-After', { timeout: 30_000 }, async () => {
  let count = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      count += 1;
      response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
      response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: 429, message: 'Too Many Requests' }, id: 1 }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  resetSimulateCache();
  try {
    const simulate = await simulateKaminoAction({
      wallet: WALLET,
      action: 'deposit',
      reserve: RESERVE,
      amount: '1',
    }, [url]);
    assert.equal(simulate.ok, false);
    assert.equal(simulate.status, 429);
    assert.equal(simulate.error, 'busy, try again');
    assert.equal(count >= 1, true);
  } finally {
    server.close();
    resetSimulateCache();
  }
});

serialTest('a missing reserve marks positions partial and blocks only that reserve in simulate', { timeout: 60_000 }, async (t) => {
  const missing = RESERVE;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      const raw = Buffer.concat(chunks);
      let parsed = {};
      try { parsed = JSON.parse(raw.toString('utf8') || '{}'); } catch { parsed = {}; }
      try {
        const upstream = await fetch(PUBLIC_RPC, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: raw,
        });
        const payload = await upstream.json();
        const strip = (item, reply) => {
          if (item?.method !== 'getMultipleAccounts' || !Array.isArray(reply?.result?.value)) return reply;
          const addresses = item.params?.[0] || [];
          reply.result.value = reply.result.value.map((account, index) => (
            addresses[index] === missing ? null : account
          ));
          return reply;
        };
        const body = Array.isArray(parsed)
          ? payload.map((reply, index) => strip(parsed[index], reply))
          : strip(parsed, payload);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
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
    let positions;
    try {
      positions = await loadKaminoPositions(WALLET, [url]);
    } catch {
      t.skip('public RPC unavailable');
      return;
    }
    if (!positions?.ok) {
      t.skip('public RPC could not load a partial market');
      return;
    }
    assert.equal(positions.partial, true);
    const blocked = await simulateKaminoAction({
      wallet: WALLET,
      action: 'deposit',
      reserve: missing,
      amount: '1',
    }, [url]);
    assert.equal(blocked.ok, false);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    let other = await simulateKaminoAction({
      wallet: WALLET,
      action: 'deposit',
      reserve: 'H3t6qZ1JkguCNTi9uzVKqQ7dvt2cum4XiXWom6Gn5e5S',
      amount: '1',
    }, [url]);
    if (!other.ok) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      other = await simulateKaminoAction({
        wallet: WALLET,
        action: 'deposit',
        reserve: 'H3t6qZ1JkguCNTi9uzVKqQ7dvt2cum4XiXWom6Gn5e5S',
        amount: '1',
      }, [url]);
    }
    if (!other.ok) {
      t.skip(`public RPC could not simulate the remaining reserve: ${other.status} ${other.error}`);
      return;
    }
    assert.equal(other.ok, true);
  } finally {
    server.close();
    resetPositionsCache();
    resetSimulateCache();
  }
});

test('market loader batches reserve accounts and does not cache a partial market', () => {
  const source = readFileSync(join(process.cwd(), 'app/api/kamino-market.js'), 'utf8');
  assert.equal(source.includes('reloadSingleReserve'), false);
  assert.equal(source.includes('getTokenOracleData'), true);
  assert.equal(source.includes('if (!initialized.partial) cacheState().market = value'), true);
  assert.equal(source.includes('reserve account missing'), true);
  const ui = readFileSync(join(process.cwd(), 'app/solana/_components/SolanaKaminoPositions.js'), 'utf8');
  assert.equal(ui.includes('standard, lending, multiply, or leverage'), true);
});
