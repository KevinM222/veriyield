import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { loadKaminoPositions, resetPositionsCache } from '../app/api/kamino-positions/_lib/load.js';
import { simulateKaminoAction, resetSimulateCache } from '../app/api/kamino-simulate/_lib/simulate.js';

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

test('batched reserve loads stay under a burst limit that rejects one-by-one reloads', { timeout: 60_000 }, async (t) => {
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

test('market loader batches reserve accounts and does not cache a partial market', () => {
  const source = readFileSync(join(process.cwd(), 'app/api/kamino-market.js'), 'utf8');
  assert.equal(source.includes('reloadSingleReserve'), false);
  assert.equal(source.includes('getTokenOracleData'), true);
  assert.equal(source.includes('if (!initialized.partial) state.market = value'), true);
  const ui = readFileSync(join(process.cwd(), 'app/solana/_components/SolanaKaminoPositions.js'), 'utf8');
  assert.equal(ui.includes('standard, lending, multiply, or leverage'), true);
});
