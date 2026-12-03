import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDepositPlan,
  isStale,
  parseUiToRaw,
  rawToInput,
  tokenBalanceRaw,
  viewProducts,
} from '../app/solana/_lib/kaminoPlan.js';

const USDC = { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, program: 'spl-token' };

test('amount parsing rejects empty, invalid, zero, and extra decimals', () => {
  assert.equal(parseUiToRaw('', 6).reason, 'empty');
  assert.equal(parseUiToRaw('  ', 6).reason, 'empty');
  assert.equal(parseUiToRaw('1.2.3', 6).reason, 'invalid');
  assert.equal(parseUiToRaw('-1', 6).reason, 'invalid');
  assert.equal(parseUiToRaw('01', 6).reason, 'invalid');
  assert.equal(parseUiToRaw('0.0000001', 6).reason, 'invalid');
  assert.equal(parseUiToRaw('0', 6).reason, 'zero');
  assert.equal(parseUiToRaw('0.0', 6).reason, 'zero');
  assert.equal(parseUiToRaw('1.5', 6).raw, 1_500_000n);
  assert.equal(rawToInput(1_500_000n, 6), '1.5');
  assert.equal(rawToInput(0n, 6), '0');
});

test('a 10 percent plan rounds daily, monthly, and yearly from the raw balance', () => {
  const plan = buildDepositPlan({
    input: '1000',
    decimals: 6,
    balanceRaw: 5_000_000_000n,
    apyDecimal: '0.1',
    currentExact: '1.5',
  });
  assert.equal(plan.status, 'ok');
  assert.deepEqual(plan.yields, { daily: '0.2740', monthly: '8.3333', yearly: '100.0000' });
  assert.equal(plan.current, '1.5000');
  assert.equal(plan.projected, '1,001.5000');
  const precise = buildDepositPlan({
    input: '0',
    decimals: 9,
    balanceRaw: 0n,
    apyDecimal: '0',
    currentExact: '0.100000713490145146',
  });
  assert.equal(precise.status, 'zero');
  assert.equal(precise.current, '0.1000');
});

test('zero APY, tiny amounts, huge amounts, and missing data stay exact', () => {
  const zero = buildDepositPlan({ input: '250', decimals: 6, balanceRaw: 250_000_000n, apyDecimal: '0' });
  assert.deepEqual(zero.yields, { daily: '0', monthly: '0', yearly: '0' });
  const tiny = buildDepositPlan({ input: '0.0001', decimals: 6, balanceRaw: 1_000_000n, apyDecimal: '0.1' });
  assert.equal(tiny.status, 'ok');
  assert.equal(tiny.yields.yearly, '<0.0001');
  const hugeRaw = 10n ** 24n;
  const huge = buildDepositPlan({
    input: rawToInput(hugeRaw, 6),
    decimals: 6,
    balanceRaw: hugeRaw,
    apyDecimal: '0.01',
  });
  assert.equal(huge.status, 'ok');
  assert.equal(huge.yields.yearly, '10,000,000,000,000,000.0000');
  const missing = buildDepositPlan({ input: '1', decimals: 6, balanceRaw: 2_000_000n, apyDecimal: null });
  assert.equal(missing.status, 'ok');
  assert.equal(missing.yields, null);
  assert.equal(missing.projected, '1.0000');
});

test('insufficient funds and an unknown balance do not count as ready', () => {
  const over = buildDepositPlan({ input: '1.000001', decimals: 6, balanceRaw: 1_000_000n, apyDecimal: '0.04' });
  assert.equal(over.status, 'insufficient');
  assert.equal(over.projected, null);
  const max = buildDepositPlan({ input: '1', decimals: 6, balanceRaw: 1_000_000n, apyDecimal: '0.04' });
  assert.equal(max.status, 'ok');
  const unknown = buildDepositPlan({ input: '1', decimals: 6, balanceRaw: null, apyDecimal: '0.04' });
  assert.equal(unknown.status, 'balance-unavailable');
  assert.equal(unknown.projected, null);
  assert.equal(unknown.yields.yearly, '0.0400');
});

test('token balance uses the matching token program and treats a miss as zero', () => {
  const snapshot = {
    spl: { ok: true, accounts: [] },
    token2022: { ok: false, accounts: [] },
  };
  assert.equal(tokenBalanceRaw(snapshot, USDC), 0n);
  assert.equal(tokenBalanceRaw(snapshot, { ...USDC, program: 'token-2022' }), null);
  const held = {
    spl: {
      ok: true,
      accounts: [{
        account: { data: { parsed: { info: { mint: USDC.mint, tokenAmount: { amount: '2500000' } } } } },
      }],
    },
  };
  assert.equal(tokenBalanceRaw(held, USDC), 2_500_000n);
});

test('filters and sorts products, and stale data is time based', () => {
  const products = [
    { id: 'a', kind: 'Lend', symbol: 'USDC', name: 'USDC lend', supplyApyDecimal: '0.04', tvlNumber: 100 },
    { id: 'b', kind: 'Earn', symbol: 'USDC', name: 'USDC earn', supplyApyDecimal: '0.08', tvlNumber: 50 },
    { id: 'c', kind: 'Lend', symbol: 'JUP', name: 'JUP lend', supplyApyDecimal: null, tvlNumber: 10 },
  ];
  assert.deepEqual(viewProducts(products, { kind: 'Earn' }).map((row) => row.name), ['USDC earn']);
  assert.deepEqual(viewProducts(products, { symbol: 'JUP' }).map((row) => row.name), ['JUP lend']);
  assert.deepEqual(viewProducts(products, { sort: 'apy' }).map((row) => row.name), ['USDC earn', 'USDC lend', 'JUP lend']);
  assert.deepEqual(viewProducts(products, { sort: 'tvl' }).map((row) => row.id), ['a', 'b', 'c']);
  assert.equal(viewProducts(products, { kind: 'Earn', symbol: 'JUP' }).length, 0);
  const now = 1_000_000;
  assert.equal(isStale(now - 120_000, now), false);
  assert.equal(isStale(now - 120_001, now), true);
  assert.equal(isStale(null, now), false);
});
