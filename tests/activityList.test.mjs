import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVITY_EXPLORER_HOST,
  activityExplorerUrl,
  activityRowView,
  filterActivityRows,
  formatAbsoluteLocal,
  formatActivityTime,
  activityClockOnAddressChange,
  formatRelativeTime,
  refreshCooldown,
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

test('an address change resets the activity clock', () => {
  assert.equal(activityClockOnAddressChange('WalletA', 'WalletA'), null);
  assert.deepEqual(activityClockOnAddressChange('WalletA', 'WalletB'), {
    seenBalanceAt: 0,
    lastActivityAt: 0,
  });
  assert.deepEqual(activityClockOnAddressChange(undefined, 'WalletA'), {
    seenBalanceAt: 0,
    lastActivityAt: 0,
  });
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

test('filters, relative time, and the refresh gap stay within the session limit', () => {
  const rows = [
    { label: 'SOL transfer' },
    { label: 'Token transfer' },
    { label: 'Kamino' },
    { label: 'Unknown' },
    { label: 'Failed' },
  ];
  assert.equal(filterActivityRows(rows, 'all').length, 5);
  assert.deepEqual(filterActivityRows(rows, 'sol').map((row) => row.label), ['SOL transfer']);
  assert.deepEqual(filterActivityRows(rows, 'token').map((row) => row.label), ['Token transfer']);
  assert.deepEqual(filterActivityRows(rows, 'failed').map((row) => row.label), ['Failed']);
  assert.equal(filterActivityRows(rows, 'sol').some((row) => row.label === 'Kamino'), false);
  const now = Date.parse('2026-06-15T12:05:00Z');
  assert.equal(formatRelativeTime(null, now), 'Time pending');
  assert.equal(formatRelativeTime(now - 3 * 60_000, now), '3 min ago');
  assert.equal(formatRelativeTime(now + 1000, now), 'just now');
  assert.equal(formatAbsoluteLocal(null), '');
  assert.equal(refreshCooldown(0, now).ready, true);
  assert.deepEqual(refreshCooldown(now - 4_000, now), { ready: false, secondsLeft: 6 });
  assert.equal(refreshCooldown(now - 10_000, now).ready, true);
});
