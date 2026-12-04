import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMPARE_STORAGE_KEY,
  NOT_PROVIDED,
  compareColumns,
  listProducts,
  loadCompare,
  parseCompareStore,
  retainCompare,
  saveCompare,
  toggleComparePick,
} from '../app/solana/_lib/kaminoCompare.js';

const LEND = 'Lend:D6q6wuobro6MPQbGCq2w8C1z3p5s5h3k3k3k3k3k3k3k';
const EARN = 'Earn:HJFEPR111111111111111111111111111111111111';
const OTHER = 'Lend:5xXxt9obro6MPQbGCq2w8C1z3p5s5h3k3k3k3k3k3k3k';
const FOURTH = 'Earn:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

function product(key, fields) {
  const [kind, id] = key.split(':');
  return { id, kind, ...fields };
}

test('filters and sorts lend and earn together', () => {
  const products = [
    product(LEND, { name: 'USDC lend', symbol: 'USDC', supplyApyDecimal: '0.04', tvlNumber: 50 }),
    product(EARN, { name: 'USDC earn', symbol: 'USDC', supplyApyDecimal: '0.08', tvlNumber: 20 }),
    product(OTHER, { name: 'JUP lend', symbol: 'JUP', supplyApyDecimal: '0.01', tvlNumber: 5 }),
  ];
  assert.deepEqual(listProducts(products, { kind: 'Earn' }).map((row) => row.name), ['USDC earn']);
  assert.deepEqual(listProducts(products, { symbol: 'JUP' }).map((row) => row.name), ['JUP lend']);
  assert.deepEqual(listProducts(products, { sort: 'apy' }).map((row) => row.name), ['USDC earn', 'USDC lend', 'JUP lend']);
  assert.deepEqual(listProducts(products, { sort: 'tvl' }).map((row) => row.name), ['USDC lend', 'USDC earn', 'JUP lend']);
  assert.deepEqual(listProducts(products, { sort: 'name' }).map((row) => row.name), ['JUP lend', 'USDC earn', 'USDC lend']);
  assert.equal(listProducts(products, { kind: 'Earn', symbol: 'JUP' }).length, 0);
  assert.equal(listProducts(null).length, 0);
});

test('comparison keeps three valid picks and ignores bad storage', () => {
  assert.deepEqual(toggleComparePick([LEND], EARN), [LEND, EARN]);
  assert.deepEqual(toggleComparePick([LEND, EARN, OTHER], FOURTH), [LEND, EARN, OTHER]);
  assert.deepEqual(toggleComparePick([LEND, EARN], LEND), [EARN]);
  assert.deepEqual(toggleComparePick([LEND], 'wallet-address'), [LEND]);
  const parsed = parseCompareStore(JSON.stringify({
    ids: [LEND, 'not-a-key', LEND, EARN, OTHER, FOURTH],
    wallet: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
  }));
  assert.deepEqual(parsed, [LEND, EARN, OTHER]);
  assert.equal(JSON.stringify(parsed).includes('9WzD'), false);
  assert.deepEqual(parseCompareStore('{'), []);
  assert.deepEqual(parseCompareStore('x'.repeat(2000)), []);
  const broken = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('quota'); },
  };
  assert.deepEqual(loadCompare(broken), []);
  assert.equal(saveCompare(broken, [LEND]), false);
  const store = { value: '', getItem() { return this.value; }, setItem(key, value) { this.value = value; this.key = key; } };
  assert.equal(saveCompare(store, [LEND, 'bad']), true);
  assert.equal(store.key, COMPARE_STORAGE_KEY);
  assert.deepEqual(JSON.parse(store.value), [LEND]);
  assert.deepEqual(retainCompare([LEND, FOURTH], [product(LEND, { name: 'USDC lend' })]), [LEND]);
  assert.deepEqual(retainCompare([LEND], null), [LEND]);
});

test('missing detail fields stay not provided', () => {
  const columns = compareColumns({
    kind: 'Lend',
    symbol: 'USDC',
    supplyApy: '4.00%',
    tvlUsd: '$10',
    details: { supplyApy: '4.00%', borrowApy: null, utilization: null },
  });
  assert.equal(columns.find((column) => column.key === 'type').value, 'Lend');
  assert.equal(columns.find((column) => column.key === 'apy').value, '4.00%');
  assert.equal(columns.find((column) => column.key === 'borrowApy').value, NOT_PROVIDED);
  assert.equal(columns.find((column) => column.key === 'utilization').value, NOT_PROVIDED);
  assert.equal(compareColumns(null).every((column) => column.value === NOT_PROVIDED), true);
  assert.equal(/safe|guaranteed/i.test(columns.map((column) => column.value).join(' ')), false);
});
