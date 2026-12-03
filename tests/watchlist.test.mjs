import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHANGE_MAX_AGE_MS,
  MAX_STORED_CHARS,
  acknowledgeWatch,
  changeFingerprint,
  emptyWatch,
  formatChangeSummary,
  formatRateChange,
  isMaterialChange,
  loadWatch,
  parseWatchStore,
  planWatchVisit,
  rateChange,
  relativeTime,
  saveWatch,
  toggleWatch,
  WATCHLIST_STORAGE_KEY,
} from '../app/solana/_lib/watchlist.js';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

function productId(index) {
  return `Watch${String(index + 11)}xxxxxxxxxxxxxxxxxxxxxxxxx`.slice(0, 32);
}

function memoryStore(initial) {
  const data = new Map(initial ? [[WATCHLIST_STORAGE_KEY, initial]] : []);
  return {
    data,
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
  };
}

test('storage keeps ten product ids and drops corrupt or oversized data', () => {
  const ids = Array.from({ length: 12 }, (_, index) => productId(index));
  const parsed = parseWatchStore(JSON.stringify({
    ids: [ids[0], 'not-an-id', ids[0], ...ids.slice(1), { id: USDC }],
    wallet: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
    seen: {
      [ids[0]]: { apy: '0.08', at: NOW },
      [ids[1]]: { apy: '-1', at: NOW },
      [ids[2]]: { apy: '0.01', at: 'yesterday' },
    },
    dismissed: 'keep',
  }));
  assert.equal(parsed.ids.length, 10);
  assert.equal(parsed.ids[0], ids[0]);
  assert.equal(parsed.ids.includes('not-an-id'), false);
  assert.deepEqual(parsed.seen[ids[0]], { apy: '0.08', at: NOW });
  assert.equal(parsed.seen[ids[1]], undefined);
  assert.equal(JSON.stringify(parsed).includes('wallet'), false);
  assert.equal(JSON.stringify(parsed).includes('9WzD'), false);
  assert.deepEqual(parseWatchStore('{'), emptyWatch());
  assert.deepEqual(parseWatchStore('x'.repeat(MAX_STORED_CHARS + 1)), emptyWatch());
  assert.equal(WATCHLIST_STORAGE_KEY.startsWith('veriyield.solana.'), true);

  const broken = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('quota'); },
  };
  assert.deepEqual(loadWatch(broken), emptyWatch());
  assert.equal(saveWatch(broken, { ids: [USDC], seen: {}, dismissed: '' }), false);
  const store = memoryStore();
  assert.equal(saveWatch(store, { ids: [USDC], seen: { [USDC]: { apy: '0.05', at: NOW } }, dismissed: '', wallet: USDT }), true);
  assert.equal(JSON.parse(store.data.get(WATCHLIST_STORAGE_KEY)).wallet, undefined);
  assert.deepEqual(loadWatch(store).ids, [USDC]);
});

test('starring adds and removes a product and stops at ten', () => {
  let state = emptyWatch();
  state = toggleWatch(state, USDC, '0.04', NOW);
  state = toggleWatch(state, USDT, '0.05', NOW);
  assert.deepEqual(state.ids, [USDC, USDT]);
  state = toggleWatch(state, USDC, '0.04', NOW);
  assert.deepEqual(state.ids, [USDT]);
  for (let index = 0; index < 12; index += 1) state = toggleWatch(state, productId(index), '0.01', NOW);
  assert.equal(state.ids.length, 10);
  assert.equal(toggleWatch(state, 'wallet-address', '0.01', NOW).ids.length, 10);
  assert.equal(toggleWatch(emptyWatch(), '', '0.01', NOW).ids.length, 0);
});

test('rate change is percentage points and hides missing or month-old readings', () => {
  const up = rateChange({ previousApy: '0.08', previousAt: NOW - (2 * 60 * 60 * 1000), currentApy: '0.0825', now: NOW });
  assert.equal(up.direction, 'up');
  assert.equal(up.points, '0.25');
  assert.equal(isMaterialChange(up), true);
  assert.equal(formatRateChange(up, NOW), 'APY up 0.25 pts since 2 hours ago. Delayed and variable.');
  const down = rateChange({ previousApy: '0.10', previousAt: NOW - 60_000, currentApy: '0.0976', now: NOW });
  assert.equal(down.direction, 'down');
  assert.equal(down.points, '0.24');
  assert.equal(isMaterialChange(down), false);
  const flat = rateChange({ previousApy: '0', previousAt: NOW, currentApy: '0.0000', now: NOW });
  assert.equal(flat.direction, 'flat');
  assert.equal(formatRateChange(flat, NOW), '');
  assert.equal(rateChange({ previousApy: '', previousAt: NOW, currentApy: '0.01', now: NOW }), null);
  assert.equal(rateChange({ previousApy: '-0.02', previousAt: NOW, currentApy: '0.01', now: NOW }), null);
  assert.equal(rateChange({ previousApy: '0.02', previousAt: NOW - CHANGE_MAX_AGE_MS, currentApy: '0.03', now: NOW })?.points, '1.00');
  assert.equal(rateChange({ previousApy: '0.02', previousAt: NOW - CHANGE_MAX_AGE_MS - 1, currentApy: '0.03', now: NOW }), null);
  const huge = rateChange({ previousApy: '0', previousAt: NOW - 86_400_000, currentApy: '1000000', now: NOW });
  assert.equal(huge.points, '100000000.00');
  assert.equal(relativeTime(NOW - 86_400_000, NOW), '1 day ago');
  assert.equal(/safe|guaranteed/i.test(formatRateChange(up, NOW)), false);
});

test('a material move stays until dismiss, and unknown ids are ignored', () => {
  const products = [
    { id: USDC, name: 'USDC lend', supplyApyDecimal: '0.0825' },
    { id: USDT, name: 'USDT earn', supplyApyDecimal: '0.051' },
  ];
  const state = {
    ids: [USDC, USDT, productId(3)],
    seen: {
      [USDC]: { apy: '0.08', at: NOW - 3_600_000 },
      [USDT]: { apy: '0.05', at: NOW - 3_600_000 },
    },
    dismissed: '',
  };
  const plan = planWatchVisit(state, products, NOW);
  assert.deepEqual(plan.next.ids, [USDC, USDT]);
  assert.equal(plan.moves.length, 1);
  assert.equal(plan.moves[0].id, USDC);
  assert.equal(plan.showSummary, true);
  assert.equal(plan.next.seen[USDC].apy, '0.08');
  assert.equal(plan.next.seen[USDT].apy, '0.051');
  assert.match(formatChangeSummary(plan.moves), /USDC lend is up 0\.25 pts/);
  assert.equal(/safe|guaranteed/i.test(formatChangeSummary(plan.moves)), false);
  const acked = acknowledgeWatch(state, products, NOW);
  assert.equal(acked.seen[USDC].apy, '0.0825');
  assert.equal(acked.dismissed, changeFingerprint(plan.moves));
  const again = planWatchVisit(acked, products, NOW);
  assert.equal(again.showSummary, false);
  assert.equal(again.changes.length, 0);
});
