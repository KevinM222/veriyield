import assert from 'node:assert/strict';
import test from 'node:test';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import { selectProducts } from '../app/solana/_lib/kaminoView.js';
import {
  WITHDRAWAL_NOTE,
  detailFromReserve,
  detailFromVault,
  detailLines,
} from '../app/solana/_lib/kaminoDetails.js';
import { buildHeldAllocation } from '../app/solana/_lib/allocation.js';
import { SOL_MINT } from '../app/solana/_lib/valuation.js';

const USDC = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');
const RESERVE = 'D6q6wuobro6MPQbGCq2w8C1z3p5s5h3k3k3k3k3k3k3k';
const VAULT = 'HJFEPR111111111111111111111111111111111111';

test('reserve details use only fields that are present', () => {
  const details = detailFromReserve({
    reserve: RESERVE,
    supplyApy: '0.04',
    borrowApy: '0.055',
    totalSupply: '170322709.10374510203',
    totalSupplyUsd: '170261021.62',
    totalBorrow: '144962806.6918',
    totalBorrowUsd: '144910304.06',
    maxLtv: '0.8',
  });
  assert.equal(details.supplyApy, '4.00%');
  assert.equal(details.borrowApy, '5.50%');
  assert.equal(details.utilization, null);
  assert.equal(details.available, null);
  assert.equal(details.maxLtv, '80.0%');
  assert.equal(details.totalSupplied, '170,322,709.1037');
  assert.equal(details.subject, 'D6q6…3k3k');
  const lines = detailLines(details);
  assert.equal(lines.find((line) => line.key === 'utilization').value, null);
  assert.equal(lines.find((line) => line.key === 'borrowApy').value, '5.50%');
  const empty = detailLines(detailFromReserve(null));
  assert.equal(empty.every((line) => line.value == null), true);
  const partial = detailFromReserve({ supplyApy: '0.01', borrowApy: null, totalSupply: '' });
  assert.equal(partial.supplyApy, '1.00%');
  assert.equal(partial.borrowApy, null);
  assert.equal(partial.totalSupplied, null);
  assert.equal(/safe|guaranteed/i.test(WITHDRAWAL_NOTE), false);
  assert.match(WITHDRAWAL_NOTE, /available liquidity/);
  assert.equal(WITHDRAWAL_NOTE, 'Withdrawals may be limited by available liquidity.');
});

test('vault details keep utilization and available liquidity and skip a missing borrow rate', () => {
  const details = detailFromVault({
    apy: { total: '0.0864' },
    utilizationRatio: '0.9221',
    holdings: {
      available: '5.295',
      availableUsd: '354.73',
      totalAumIncludingFees: '7390.8891',
      totalAumIncludingFeesUsd: '495138.73',
    },
  }, VAULT);
  assert.equal(details.supplyApy, '8.64%');
  assert.equal(details.borrowApy, null);
  assert.equal(details.utilization, '92.2%');
  assert.equal(details.available, '5.2950');
  assert.equal(details.totalBorrowed, null);
  assert.equal(detailFromVault({ apy: {} }, 'not-an-address').utilization, null);
  assert.equal(detailFromVault(null).supplyApy, null);
  const products = selectProducts([{
    reserve: RESERVE,
    liquidityTokenMint: USDC.mint,
    supplyApy: '0.04',
    borrowApy: '0.05',
    totalSupply: '1000',
    totalSupplyUsd: '1000',
    totalBorrow: '100',
    totalBorrowUsd: '100',
    maxLtv: '0.8',
  }], {
    [VAULT]: {
      token: USDC.mint,
      apy: { total: '0.08' },
      utilizationRatio: '0.5',
      holdings: { totalAumIncludingFeesUsd: '20000', available: '10', availableUsd: '10' },
    },
  }, SOLANA_TOKENS);
  assert.equal(products[0].details.borrowApy, '5.00%');
  assert.equal(products[0].details.utilization, null);
  assert.equal(products[1].details.utilization, '50.0%');
  assert.equal(products[1].details.borrowApy, null);
});

test('allocation percents use verified USD value and skip unverified or empty input', () => {
  const prices = { [SOL_MINT]: '100', usdc: '1', other: '2' };
  const result = buildHeldAllocation({
    solRaw: 2_000_000_000n,
    rows: [
      { mint: 'usdc', symbol: 'USDC', raw: 100_000_000n, decimals: 6, verified: true },
      { mint: 'dust', symbol: 'DUST', raw: 1n, decimals: 6, verified: false },
      { mint: 'air', symbol: 'AIR', raw: 5n, decimals: 6, verified: false },
      { mint: 'other', symbol: 'OTHER', raw: 50_000_000n, decimals: 6, verified: true },
    ],
    prices,
  });
  assert.equal(result.unverified, 2);
  assert.equal(result.slices.reduce((sum, slice) => sum + slice.bps, 0), 10000);
  assert.equal(result.slices.find((slice) => slice.symbol === 'SOL').usd, '$200.00');
  assert.equal(result.slices.find((slice) => slice.symbol === 'USDC').percent, '25.00%');
  assert.equal(result.slices.find((slice) => slice.symbol === 'SOL').percent, '50.00%');
  const empty = buildHeldAllocation({ solRaw: 0n, rows: [], prices });
  assert.equal(empty.empty, true);
  assert.equal(empty.totalLabel, null);
  const bad = buildHeldAllocation({
    solRaw: -1n,
    rows: [
      null,
      { mint: 'usdc', symbol: 'USDC', raw: -5n, decimals: 6, verified: true },
      { mint: 'usdc', symbol: 'USDC', raw: 1_000_000n, decimals: 6, verified: true },
    ],
    prices: {},
  });
  assert.equal(bad.empty, true);
  assert.equal(bad.unpriced, 1);
  const dust = buildHeldAllocation({
    rows: [
      { mint: 'usdc', symbol: 'USDC', raw: 1_000_000n, decimals: 6, verified: true },
      { mint: 'sol-token', symbol: 'BIG', raw: 1_000_000_000_000n, decimals: 6, verified: true },
    ],
    prices: { usdc: '1', 'sol-token': '1' },
  });
  assert.equal(dust.slices.find((slice) => slice.symbol === 'USDC').percent, '<0.01%');
  assert.equal(dust.slices.reduce((sum, slice) => sum + slice.bps, 0), 10000);
  const huge = buildHeldAllocation({
    rows: [{ mint: 'usdc', symbol: 'USDC', raw: 10n ** 24n, decimals: 6, verified: true }],
    prices: { usdc: '1' },
  });
  assert.equal(huge.slices[0].bps, 10000);
  assert.equal(huge.slices[0].percent, '100.00%');
});
