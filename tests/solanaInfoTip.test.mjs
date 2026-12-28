import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the Solana info tip is a tap and keyboard button with aria-describedby', () => {
  const source = readFileSync('app/solana/_components/SolanaInfoTip.js', 'utf8');
  assert.match(source, /export function SolanaInfoTip/);
  assert.match(source, /type="button"/);
  assert.match(source, /aria-describedby=\{/);
  assert.match(source, /aria-expanded=\{/);
  assert.match(source, /aria-label=\{/);
  assert.match(source, /\?/);
  assert.match(source, /onClick=/);
  assert.equal(source.includes('onMouseEnter'), false);
  assert.equal(/https?:\/\//.test(source), false);
  assert.match(source, /min-h-11/);
  assert.match(source, /min-w-11/);
  assert.match(source, /focus-visible:ring-2/);
  assert.match(source, /focus-visible:ring-cyan/);
});

test('portfolio and preview tip rows use block-level flex so neighboring rows do not share a line', () => {
  const portfolio = readFileSync('app/solana/_components/SolanaPortfolio.js', 'utf8');
  assert.match(portfolio, /<p className="flex flex-wrap items-center break-all text-xs text-gray-200">/);
  assert.match(portfolio, /<p className="flex flex-wrap items-center text-sm text-gray-200">\s*Token program/);
  assert.match(portfolio, /<p className="flex flex-wrap items-center text-sm text-gray-200">\s*\{token\.verified \? 'Verified' : 'Unverified'\}/);
  assert.equal(portfolio.includes('<p className="inline-flex flex-wrap items-center'), false);
  const preview = readFileSync('app/solana/_components/SolanaKaminoPreview.js', 'utf8');
  assert.equal(/<(dt|dd) className="inline-flex flex-wrap items-center/.test(preview), false);
  assert.equal((preview.match(/<(dt|dd) className="flex flex-wrap items-center/g) || []).length, 9);
  assert.match(preview, /<dl className="mt-2 grid grid-cols-1 gap-2 min-\[431px\]:grid-cols-2">/);
});
