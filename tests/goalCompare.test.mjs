import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGoalPlan, compareNote, toggleCompare } from '../app/solana/_lib/goalPlan.js';

test('compare keeps at most three products and describes rates as variable', () => {
  assert.equal(toggleCompare(['a'], 'a').join(','), '');
  assert.deepEqual(toggleCompare(['a', 'b'], 'c'), ['a', 'b', 'c']);
  assert.deepEqual(toggleCompare(['a', 'b', 'c'], 'd'), ['a', 'b', 'c']);
  assert.match(compareNote('Lend'), /Variable rate/);
  assert.match(compareNote('Earn'), /Earn vault, strategy managed/);
  assert.equal(/safe|guaranteed/i.test(compareNote('Lend')), false);
  assert.equal(/safe|guaranteed/i.test(compareNote('Earn')), false);
});

test('a 12 percent goal reaches the target in whole months without compounding', () => {
  const plan = buildGoalPlan({
    principalInput: '1200',
    decimals: 6,
    apyDecimal: '0.12',
    targetInput: '1236',
    horizonInput: '3',
  });
  assert.equal(plan.status, 'ok');
  assert.equal(plan.months, 3);
  assert.equal(plan.timeLabel, '3 months');
  assert.equal(plan.rows[0].balance, '1,212.0000');
  assert.equal(plan.rows[2].balance, '1,236.0000');
  assert.equal(plan.rows[2].gained, '36.0000');
});

test('goal edges cover a zero rate, a huge amount, and bad input', () => {
  const flat = buildGoalPlan({
    principalInput: '100',
    decimals: 6,
    apyDecimal: '0',
    targetInput: '150',
    horizonInput: '2',
  });
  assert.equal(flat.months, null);
  assert.match(flat.timeLabel, /0%/);
  assert.equal(flat.rows[1].balance, '100.0000');
  const already = buildGoalPlan({
    principalInput: '100',
    decimals: 6,
    apyDecimal: '0.1',
    targetInput: '100',
    horizonInput: '1',
  });
  assert.equal(already.months, 0);
  const huge = buildGoalPlan({
    principalInput: '1000000000000',
    decimals: 6,
    apyDecimal: '0.12',
    targetInput: '1000000000001',
    horizonInput: '1',
  });
  assert.equal(huge.status, 'ok');
  assert.equal(typeof huge.months, 'number');
  assert.equal(buildGoalPlan({ principalInput: '', decimals: 6, apyDecimal: '0.1', targetInput: '2', horizonInput: '1' }).status, 'empty');
  assert.equal(buildGoalPlan({ principalInput: '-5', decimals: 6, apyDecimal: '0.1', targetInput: '2', horizonInput: '1' }).status, 'invalid');
  assert.equal(buildGoalPlan({ principalInput: '10', decimals: 6, apyDecimal: '0.1', targetInput: '20', horizonInput: '0' }).status, 'invalid-horizon');
  assert.equal(buildGoalPlan({ principalInput: '10', decimals: 6, apyDecimal: '0.1', targetInput: '20', horizonInput: '37' }).status, 'invalid-horizon');
});
