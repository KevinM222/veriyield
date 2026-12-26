import assert from 'node:assert/strict';
import test from 'node:test';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import { depositReadiness, SOL_FEE_RESERVE } from '../app/solana/_lib/readiness.js';
import { isAllowedPricePath, parsePriceBook, priceReadPath, resolvePriceOrigin, PRICE_HOST } from '../app/solana/_lib/priceSource.js';
import { buildPortfolioValue, formatMicroUsd, valueMicroUsd, SOL_MINT } from '../app/solana/_lib/valuation.js';

const USDC = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');

test('USD values round small, exact, and huge token amounts', () => {
  assert.equal(valueMicroUsd(0n, 6, '1'), 0n);
  assert.equal(formatMicroUsd(0n), '$0');
  assert.equal(formatMicroUsd(1n), '<$0.01');
  const one = valueMicroUsd(1_000_000n, 6, '1.5');
  assert.equal(formatMicroUsd(one), '$1.50');
  const tiny = valueMicroUsd(1n, 6, '0.01');
  assert.equal(formatMicroUsd(tiny), '<$0.01');
  const huge = valueMicroUsd(10n ** 24n, 6, '2');
  assert.equal(formatMicroUsd(huge), '$2,000,000,000.00B');
  assert.equal(valueMicroUsd(1_000_000n, 6, null), null);
});

test('portfolio value keeps token amounts useful when a price is missing', () => {
  const valued = buildPortfolioValue({
    solRaw: 1_000_000_000n,
    holdings: [{ token: USDC, raw: 2_000_000n }],
    prices: { [SOL_MINT]: '100', [USDC.mint]: '1' },
    positions: [],
    products: [],
    tokens: SOLANA_TOKENS,
  });
  assert.equal(valued.totalLabel, '$102.00');
  assert.equal(valued.partial, false);
  assert.equal(valued.allocation.find((row) => row.symbol === 'SOL').percent, '98.04%');
  const missing = buildPortfolioValue({
    solRaw: 1_000_000_000n,
    holdings: [{ token: USDC, raw: 2_000_000n }],
    prices: { [SOL_MINT]: '100' },
    positions: [],
    products: [],
    tokens: SOLANA_TOKENS,
  });
  assert.equal(missing.partial, true);
  assert.equal(missing.lines.some((line) => line.symbol === 'USDC'), false);
  assert.equal(missing.totalLabel, '$100.00');
});

test('Kamino position yield is an estimate from the supply APY', () => {
  const valued = buildPortfolioValue({
    solRaw: 0n,
    holdings: [],
    prices: { [USDC.mint]: '1' },
    positions: [{
      id: 'vault:earn',
      kind: 'Earn',
      symbol: 'USDC',
      depositedExact: '100',
    }],
    products: [{ id: 'vault', kind: 'Earn', symbol: 'USDC', supplyApyDecimal: '0.1' }],
    tokens: SOLANA_TOKENS,
  });
  assert.equal(valued.lines[0].label, '$100.00');
  assert.equal(valued.annualLabel, '$10.00');
  const noApy = buildPortfolioValue({
    solRaw: 0n,
    holdings: [],
    prices: { [USDC.mint]: '1' },
    positions: [{ id: 'vault:earn', kind: 'Earn', symbol: 'USDC', depositedExact: '100' }],
    products: [{ id: 'vault', kind: 'Earn', symbol: 'USDC', supplyApyDecimal: null }],
    tokens: SOLANA_TOKENS,
  });
  assert.equal(noApy.annualLabel, null);
  assert.equal(noApy.partial, true);
});

test('deposit readiness covers connection, balance, amount, and the SOL fee reserve', () => {
  const ready = depositReadiness({
    connected: true,
    tokenRaw: 5_000_000n,
    amountRaw: 1_000_000n,
    solRaw: SOL_FEE_RESERVE,
  });
  assert.deepEqual(ready.map((row) => row.state), ['pass', 'pass', 'pass', 'pass']);
  const lowSol = depositReadiness({
    connected: true,
    tokenRaw: 5_000_000n,
    amountRaw: 1_000_000n,
    solRaw: SOL_FEE_RESERVE - 1n,
  });
  assert.equal(lowSol.find((row) => row.id === 'sol').state, 'warn');
  assert.match(lowSol.find((row) => row.id === 'sol').next, /0\.01 SOL/);
  const empty = depositReadiness({ connected: true, tokenRaw: 0n, amountRaw: null, solRaw: SOL_FEE_RESERVE });
  assert.equal(empty.find((row) => row.id === 'token').state, 'warn');
  assert.equal(empty.find((row) => row.id === 'amount').state, 'warn');
  const disconnected = depositReadiness({ connected: false });
  assert.deepEqual(disconnected.map((row) => row.state), ['warn', 'warn', 'warn', 'warn']);
  assert.equal(disconnected.find((row) => row.id === 'amount').next, 'Connect a wallet.');
  const unread = depositReadiness({ connected: true, tokenRaw: null, amountRaw: null, solRaw: SOL_FEE_RESERVE });
  assert.equal(unread.find((row) => row.id === 'amount').next, 'Refresh balances.');
  assert.equal(ready.find((row) => row.id === 'amount').next, 'Within wallet balance.');
});

test('the price route only accepts the fixed public read', () => {
  assert.equal(isAllowedPricePath(priceReadPath()), true);
  assert.equal(isAllowedPricePath('/price/v3?ids=not-our-list'), false);
  assert.equal(isAllowedPricePath('/swap/v1/quote'), false);
  const book = parsePriceBook({
    [SOL_MINT]: { usdPrice: 65.5, blockId: 1 },
    NotAListedMint111111111111111111111111111: { usdPrice: 9 },
    [USDC.mint]: { usdPrice: -1 },
  });
  assert.equal(book[SOL_MINT], '65.5');
  assert.equal(book[USDC.mint], undefined);
  assert.equal(Object.keys(book).length, 1);
  assert.equal(new URL(resolvePriceOrigin('')).host, PRICE_HOST);
  assert.equal(resolvePriceOrigin('https://example.com'), null);
});
