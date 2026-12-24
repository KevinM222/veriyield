import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clientReadKey,
  coalesceClientRead,
  resetClientReads,
} from '../app/solana/_lib/clientReads.js';
import { nextRefreshDelay, shouldRunRefresh } from '../app/solana/_lib/refreshPolicy.js';

test('client reads coalesce identical in-flight loaders and reuse a short cache', async () => {
  resetClientReads();
  let calls = 0;
  const key = clientReadKey(['balances', 'wallet']);
  const loader = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { ok: true };
  };
  const [first, second] = await Promise.all([
    coalesceClientRead(key, loader),
    coalesceClientRead(key, loader),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(first, { ok: true });
  assert.deepEqual(second, { ok: true });
  await coalesceClientRead(key, loader);
  assert.equal(calls, 1);
  resetClientReads();
});

test('hidden tabs back off the poll interval and skip offline refreshes', () => {
  assert.equal(nextRefreshDelay({ hidden: false }), 30_000);
  assert.equal(nextRefreshDelay({ hidden: true, hiddenStreak: 0 }), 60_000);
  assert.equal(nextRefreshDelay({ hidden: true, hiddenStreak: 1 }), 120_000);
  assert.equal(nextRefreshDelay({ hidden: true, hiddenStreak: 4 }), 240_000);
  assert.equal(shouldRunRefresh({ online: false, lastAt: 0, now: 10 }), false);
  assert.equal(shouldRunRefresh({ hidden: true, lastAt: 1_000, now: 20_000, minGapMs: 30_000 }), false);
  assert.equal(shouldRunRefresh({ hidden: false, lastAt: 1_000, now: 40_000, minGapMs: 30_000 }), true);
});
