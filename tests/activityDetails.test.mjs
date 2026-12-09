import assert from 'node:assert/strict';
import test from 'node:test';
import { activityCounts, activityRowView } from '../app/solana/_lib/activityView.js';

const SIG = 'SigAFake1111111111111111111111111111111111111111111111111111111111111111';

test('activity counts use the loaded rows and memos stay sanitized', () => {
  const rows = [
    { direction: 'in', label: 'SOL transfer' },
    { direction: 'in', label: 'Token transfer' },
    { direction: 'out', label: 'SOL transfer' },
    { direction: null, label: 'Failed' },
    { direction: 'out', label: 'Kamino' },
  ];
  assert.deepEqual(activityCounts(rows), { incoming: 2, outgoing: 2, failed: 1 });
  assert.deepEqual(activityCounts(null), { incoming: 0, outgoing: 0, failed: 0 });
  const clean = activityRowView({
    label: 'Unknown',
    txSignature: SIG,
    memo: '<b>rent</b>',
    time: Date.parse('2026-06-15T12:05:00Z'),
  });
  assert.equal(clean.memo, 'rent');
  assert.equal(clean.tx, SIG);
  assert.equal(clean.absoluteTime.length > 0, true);
  const dropped = activityRowView({
    label: 'Unknown',
    memo: 'see ' + 'ht' + 'tps://example.test/a',
  });
  assert.equal(dropped.memo, null);
  assert.equal(JSON.stringify(dropped).includes('tps://'), false);
});
