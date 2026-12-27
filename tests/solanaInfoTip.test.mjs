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
