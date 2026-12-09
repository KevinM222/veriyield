import assert from 'node:assert/strict';
import test from 'node:test';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import {
  decorateHoldings,
  filterHoldings,
  knownProgram,
  sortHoldings,
  withHoldingShares,
} from '../app/solana/_lib/holdingsView.js';

const USDC = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');
const PYUSD = SOLANA_TOKENS.find((token) => token.symbol === 'PYUSD');
const JUP = SOLANA_TOKENS.find((token) => token.symbol === 'JUP');
const UNKNOWN = 'NotAListedMint111111111111111111111111111';

function row(token, raw, extra = {}) {
  return {
    mint: token.mint || token,
    symbol: token.symbol || 'unkn',
    name: token.name || 'Unverified token',
    decimals: token.decimals ?? 6,
    verified: token.verified ?? Boolean(token.symbol),
    initials: 'US',
    raw,
    ...extra,
  };
}

test('unverified holdings stay unpriced and the catalog program is the only one shown', () => {
  assert.equal(knownProgram(USDC.mint), 'SPL Token');
  assert.equal(knownProgram(PYUSD.mint), 'Token-2022');
  assert.equal(knownProgram(UNKNOWN), '');
  const [priced, hidden] = decorateHoldings([
    row(USDC, 2_000_000n),
    row({ mint: UNKNOWN, symbol: 'unkn', name: 'Unverified token', decimals: 6, verified: false }, 5_000_000n),
  ], { [USDC.mint]: '1', [UNKNOWN]: '99' });
  assert.equal(priced.usdLabel, '$2.00');
  assert.equal(priced.program, 'SPL Token');
  assert.equal(hidden.usdMicro, null);
  assert.equal(hidden.usdLabel, '');
  assert.equal(hidden.program, '');
  assert.equal(hidden.share, undefined);
});

test('value sort puts missing prices last and keeps equal values in order', () => {
  const rows = decorateHoldings([
    row(USDC, 1_000_000n),
    row(JUP, 1_000_000n),
    row(PYUSD, 3_000_000n),
    row({ mint: UNKNOWN, symbol: 'unkn', name: 'Unverified token', decimals: 6, verified: false }, 9_000_000n),
  ], { [USDC.mint]: '1', [JUP.mint]: '1', [PYUSD.mint]: '1' });
  const symbols = sortHoldings(rows, 'value').map((item) => item.symbol);
  assert.deepEqual(symbols, ['PYUSD', 'USDC', 'JUP', 'unkn']);
});

test('amount sort compares whole tokens and name sort is alphabetical', () => {
  const rows = decorateHoldings([
    row(USDC, 2_000_000n),
    row({ ...JUP, decimals: 9 }, 1_000_000_000n),
    row({ mint: UNKNOWN, symbol: 'zzzz', name: 'Zebra', decimals: null, verified: false, raw: 99n }),
  ], {});
  assert.deepEqual(sortHoldings(rows, 'amount').map((item) => item.symbol), ['USDC', 'JUP', 'zzzz']);
  const named = decorateHoldings([
    row(JUP, 1n),
    row(USDC, 1n),
    row(PYUSD, 1n),
  ], {});
  assert.deepEqual(sortHoldings(named, 'name').map((item) => item.symbol), ['JUP', 'PYUSD', 'USDC']);
});

test('filters and hide-small keep a one dollar balance and drop dust', () => {
  const rows = decorateHoldings([
    row(USDC, 1_000_000n),
    row(JUP, 500_000n),
    row({ mint: UNKNOWN, symbol: 'dust', name: 'Unverified token', decimals: 6, verified: false }, 1n),
    row({ mint: 'OtherMint111111111111111111111111111111111', symbol: 'keep', name: 'Unverified token', decimals: 6, verified: false }, 5_000_000n),
  ], { [USDC.mint]: '1', [JUP.mint]: '1' });
  assert.deepEqual(filterHoldings(rows, { filter: 'verified' }).map((item) => item.symbol), ['USDC', 'JUP']);
  assert.deepEqual(filterHoldings(rows, { filter: 'unverified' }).map((item) => item.symbol), ['dust', 'keep']);
  assert.deepEqual(filterHoldings(rows, { hideSmall: true }).map((item) => item.symbol), ['USDC', 'keep']);
  assert.deepEqual(filterHoldings(rows, { filter: 'verified', hideSmall: true }).map((item) => item.symbol), ['USDC']);
  assert.equal(filterHoldings(rows, { filter: 'verified', hideSmall: true }).length > 0, true);
  assert.equal(filterHoldings(filterHoldings(rows, { filter: 'unverified' }), { hideSmall: true }).some((item) => item.symbol === 'dust'), false);
});

test('a priced holding reports its share of the verified USD total', () => {
  const rows = withHoldingShares(decorateHoldings([
    row(USDC, 1_000_000n),
    row(PYUSD, 3_000_000n),
    row({ mint: UNKNOWN, symbol: 'unkn', name: 'Unverified token', decimals: 6, verified: false }, 9_000_000n),
  ], { [USDC.mint]: '1', [PYUSD.mint]: '1', [UNKNOWN]: '50' }));
  assert.equal(rows[0].share, '25.00%');
  assert.equal(rows[1].share, '75.00%');
  assert.equal(rows[2].share, '');
});
