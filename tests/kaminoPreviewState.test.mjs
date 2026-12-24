import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  previewRequestMatches,
  previewScopeKey,
  shouldApplyPreviewResult,
} from '../app/solana/_lib/kaminoPreviewState.js';

const REQUEST = {
  reserve: 'Reserve111',
  wallet: 'Wallet111',
  action: 'deposit',
  amount: '1.5',
};

test('a preview result applies only while reserve, wallet, action, and amount still match', () => {
  assert.equal(previewScopeKey({ reserve: 'Reserve111', wallet: 'Wallet111' }), 'Reserve111:Wallet111');
  assert.equal(previewRequestMatches(REQUEST, REQUEST), true);
  assert.equal(previewRequestMatches(REQUEST, { ...REQUEST, amount: '2' }), false);
  assert.equal(previewRequestMatches(REQUEST, { ...REQUEST, action: 'withdraw' }), false);
  assert.equal(previewRequestMatches(REQUEST, { ...REQUEST, reserve: 'Reserve222' }), false);
  assert.equal(previewRequestMatches(REQUEST, { ...REQUEST, wallet: 'Wallet222' }), false);
  assert.equal(shouldApplyPreviewResult({
    requestId: 2,
    activeRequestId: 2,
    request: REQUEST,
    current: REQUEST,
  }), true);
  assert.equal(shouldApplyPreviewResult({
    requestId: 1,
    activeRequestId: 2,
    request: REQUEST,
    current: REQUEST,
  }), false);
  assert.equal(shouldApplyPreviewResult({
    requestId: 2,
    activeRequestId: 2,
    request: REQUEST,
    current: { ...REQUEST, amount: '9' },
  }), false);
});

test('the Kamino preview remounts on reserve or wallet change and ignores stale responses', () => {
  const preview = readFileSync(new URL('../app/solana/_components/SolanaKaminoPreview.js', import.meta.url), 'utf8');
  const kamino = readFileSync(new URL('../app/solana/_components/SolanaKamino.js', import.meta.url), 'utf8');
  assert.match(kamino, /key=\{`\$\{selected\?\.id \|\| ''\}:\$\{address \|\| ''\}`\}/);
  assert.match(preview, /shouldApplyPreviewResult/);
  assert.match(preview, /AbortController/);
  assert.match(preview, /disabled=\{pending\}/);
  assert.match(preview, /setPreview\(null\)/);
});
