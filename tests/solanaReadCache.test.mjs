import assert from 'node:assert/strict';
import test from 'node:test';
import { createReadCache, readCacheKey } from '../app/api/solana-rpc/_lib/readCache.js';

test('read cache keys include method and params', () => {
  assert.equal(readCacheKey('getBalance', ['Abc']), 'getBalance:["Abc"]');
  assert.notEqual(readCacheKey('getBalance', ['Abc']), readCacheKey('getBalance', ['Def']));
});

test('read cache expires after the TTL and evicts the oldest entry', async () => {
  let now = 1_000;
  const cache = createReadCache({ ttlMs: 50, maxEntries: 2, now: () => now });
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
  now = 1_060;
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.size(), 0);
});

test('identical in-flight reads share one loader call', async () => {
  const cache = createReadCache({ ttlMs: 1_000, maxEntries: 8 });
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { value: 7 };
  };
  const [first, second] = await Promise.all([
    cache.coalesce('same', loader),
    cache.coalesce('same', loader),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(first, { value: 7 });
  assert.deepEqual(second, { value: 7 });
  const third = await cache.coalesce('same', loader);
  assert.equal(calls, 1);
  assert.deepEqual(third, { value: 7 });
});
