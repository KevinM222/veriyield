import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVITY_EXPLORER_HOST,
  activityExplorerUrl,
  activityRowView,
  formatActivityTime,
} from '../app/solana/_lib/activityView.js';

const SIG = 'SigAFake1111111111111111111111111111111111111111111111111111111111111111';

test('activity rows format a short signature, time, and label', () => {
  const view = activityRowView({
    time: Date.parse('2026-06-15T12:05:00Z'),
    txSignature: SIG,
    signature: 'nope',
    direction: 'out',
    amount: '1.0000',
    symbol: 'SOL',
    name: 'SOL',
    label: 'SOL transfer',
  });
  assert.equal(view.time, 'Jun 15, 12:05 UTC');
  assert.equal(view.signature, 'SigA…1111');
  assert.equal(view.direction, 'out');
  assert.equal(view.amount, '1.0000');
  assert.equal(view.label, 'SOL transfer');
  assert.equal(view.initials, 'SO');
  assert.equal(formatActivityTime(0), '');
  assert.equal(activityRowView({ label: 'deposit', direction: 'sideways' }).label, 'Unknown');
  assert.equal(activityRowView({ label: 'Token transfer', unverified: true, symbol: 'Abcd', name: 'Ignore' }).name, 'Unverified token');
  assert.equal(activityRowView(null), null);
});

test('the explorer link uses only the Solscan host and a checked signature', () => {
  const href = activityExplorerUrl(SIG);
  assert.equal(href, `${ACTIVITY_EXPLORER_HOST}/tx/${SIG}`);
  assert.equal(href.startsWith(`${ACTIVITY_EXPLORER_HOST}/tx/`), true);
  assert.equal(activityExplorerUrl('SigA…1111'), null);
  assert.equal(activityExplorerUrl(''), null);
  assert.equal(activityExplorerUrl('not a signature'), null);
  const row = activityRowView({ label: 'Unknown', txSignature: 'not-a-signature', signature: 'abcd…wxyz' });
  assert.equal(row.href, null);
  assert.equal(row.signature, 'abcd…wxyz');
});
