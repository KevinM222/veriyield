import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import { heldTokenAmountText } from '../app/solana/_lib/tokenMeta.js';

test('the Solana dashboard renders the hand-checked token list', () => {
  const source = readFileSync(new URL('../app/solana/_components/SolanaPortfolio.js', import.meta.url), 'utf8');
  assert.match(source, /SOLANA_TOKENS\.map/);
  assert.match(source, /token\.symbol/);
  assert.match(source, /token\.name/);

  const html = renderToStaticMarkup(createElement(
    'ul',
    null,
    SOLANA_TOKENS.map((token) => createElement(
      'li',
      { key: token.mint },
      createElement('span', null, token.symbol),
      createElement('span', null, token.name),
    )),
  ));
  for (const token of SOLANA_TOKENS) {
    assert.equal(html.includes(token.symbol), true, token.symbol);
    assert.equal(html.includes(token.name), true, token.name);
  }
  assert.deepEqual(SOLANA_TOKENS.map((token) => token.symbol), [
    'USDC',
    'USDT',
    'PYUSD',
    'USD1',
    'JitoSOL',
    'mSOL',
    'JUP',
  ]);
  assert.equal(html.includes('MATIC'), false);
});

test('canned Solana tokens render an amount line without a raw balance', () => {
  for (const token of SOLANA_TOKENS) {
    assert.equal(heldTokenAmountText(token), '—');
  }
  assert.equal(heldTokenAmountText({ raw: 1_000_000n, decimals: 6 }), '1.0000');
  assert.equal(heldTokenAmountText({ raw: 1n, decimals: null }), '1 raw');
  assert.equal(heldTokenAmountText({ raw: { bad: true }, decimals: null }), 'unavailable');
});
