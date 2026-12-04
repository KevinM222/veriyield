import assert from 'node:assert/strict';
import test from 'node:test';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import { SOL_MINT } from '../app/solana/_lib/valuation.js';
import { buildHeldAllocation } from '../app/solana/_lib/allocation.js';
import { buildYieldSummary } from '../app/solana/_lib/yieldSummary.js';

const USDC = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');
const RESERVE = 'D6q6wuobro6MPQbGCq2w8C1z3p5s5h3k3k3k3k3k3k3k';

function usdcProduct(apyDecimal, supplyApy) {
  return {
    id: RESERVE,
    kind: 'Lend',
    symbol: 'USDC',
    decimals: 6,
    supplyApy,
    supplyApyDecimal: apyDecimal,
  };
}

function usdcPosition(amount) {
  return {
    id: `${RESERVE}:lend`,
    kind: 'Lend',
    symbol: 'USDC',
    depositedExact: amount,
  };
}

test('wallet and Kamino shares stay in one total and unread positions are counted', () => {
  const viewed = buildHeldAllocation({
    solRaw: 2_000_000_000n,
    prices: { [SOL_MINT]: '100', [USDC.mint]: '1' },
    positions: [usdcPosition('100')],
    products: [usdcProduct('0.1', '10.0%')],
    tokens: [USDC],
  });
  assert.equal(viewed.slices.reduce((sum, slice) => sum + slice.bps, 0), 10000);
  assert.equal(viewed.split.wallet.bps + viewed.split.kamino.bps, 10000);
  assert.equal(viewed.split.wallet.usd, '$200.00');
  assert.equal(viewed.split.kamino.usd, '$100.00');
  assert.equal(viewed.slices.find((slice) => slice.source === 'Kamino').symbol, 'USDC');
  const missing = buildHeldAllocation({
    solRaw: 1_000_000_000n,
    prices: { [SOL_MINT]: '100' },
    positions: [usdcPosition(''), { id: 'nope', kind: 'Lend', depositedExact: '-5' }],
    products: [usdcProduct('0.1', '10.0%')],
    tokens: [USDC],
  });
  assert.equal(missing.unvaluedPositions, 2);
  assert.equal(missing.slices.some((slice) => slice.source === 'Kamino'), false);
  assert.equal(missing.split.kamino.usd, '$0');
  const none = buildHeldAllocation({ positions: [], products: [], tokens: [] });
  assert.equal(none.empty, true);
  assert.equal(none.split, null);
});

test('weighted yield uses the planner rate and skips a missing value', () => {
  const summary = buildYieldSummary({
    positions: [usdcPosition('1000'), { ...usdcPosition('3000'), id: 'OtherReserve111111111111111111111111111111:lend' }],
    products: [
      usdcProduct('0.1', '10.0%'),
      { ...usdcProduct('0', '0.00%'), id: 'OtherReserve111111111111111111111111111111' },
    ],
    tokens: [USDC],
    prices: { [USDC.mint]: '1' },
  });
  assert.equal(summary.empty, false);
  assert.equal(summary.rows[0].yearly, '100.0000');
  assert.equal(summary.rows[0].monthly, '8.3333');
  assert.equal(summary.weightedApy, '2.50%');
  assert.equal(summary.yearlyLabel, '$100.00');
  assert.equal(summary.monthlyLabel, '$8.33');
  const unread = buildYieldSummary({
    positions: [{ id: `${RESERVE}:lend`, kind: 'Lend', depositedExact: '' }],
    products: [usdcProduct('0.1', '10.0%')],
    tokens: [USDC],
    prices: { [USDC.mint]: '1' },
  });
  assert.equal(unread.empty, true);
  assert.equal(unread.unread, 1);
  assert.equal(unread.weightedApy, null);
  assert.equal(unread.yearlyLabel, null);
  const none = buildYieldSummary({ positions: [] });
  assert.equal(none.empty, true);
  assert.equal(none.rows.length, 0);
  const huge = buildYieldSummary({
    positions: [usdcPosition('1000000000000')],
    products: [usdcProduct('0.12', '12.0%')],
    tokens: [USDC],
    prices: {},
  });
  assert.equal(typeof huge.rows[0].yearly, 'string');
  assert.equal(huge.weightedApy, null);
  const dustRate = buildYieldSummary({
    positions: [usdcPosition('1'), { ...usdcPosition('100'), id: 'OtherReserve111111111111111111111111111111:lend' }],
    products: [
      usdcProduct('0.0001', '<0.01%'),
      { ...usdcProduct('0', '0.00%'), id: 'OtherReserve111111111111111111111111111111' },
    ],
    tokens: [USDC],
    prices: { [USDC.mint]: '1' },
  });
  assert.equal(dustRate.weightedApy, '<0.01%');
  assert.equal(huge.unweighted, 1);
  assert.equal(/safe|guaranteed/i.test(`${summary.weightedApy} ${summary.rows[0].apy}`), false);
});
