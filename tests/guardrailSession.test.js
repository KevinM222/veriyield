import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GUARDRAILS,
  GUARDRAIL_STORAGE_KEY,
  guardrailCardExposure,
  guardrailExposureLabel,
  guardrailSessionCopy,
  readGuardrails,
  writeGuardrails,
} from '../app/dashboard/_lib/guardrailSession.js';

function storage() {
  const map = new Map();
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
  };
}

test('a saved risk profile survives a later read in the same session', () => {
  const box = storage();
  assert.deepEqual(readGuardrails(box), DEFAULT_GUARDRAILS);
  const saved = writeGuardrails(box, { risk: 'Conservative', maxExposure: '12' });
  assert.equal(saved.ok, true);
  assert.deepEqual(readGuardrails(box), { risk: 'Conservative', maxExposure: '12' });
  assert.match(guardrailSessionCopy(saved.risk, saved.maxExposure), /browser session on this device/);
  assert.equal(guardrailExposureLabel(saved.maxExposure), 'max exposure 12%');
  assert.match(guardrailSessionCopy(saved.risk, saved.maxExposure), /max exposure 12%/);
  assert.equal(guardrailCardExposure(saved.maxExposure), 'Max exposure 12% · Preview limit (browser only, not enforced on-chain)');
  assert.equal(guardrailCardExposure(DEFAULT_GUARDRAILS.maxExposure), 'Max exposure 30% · Preview limit (browser only, not enforced on-chain)');
  assert.equal(box.getItem(GUARDRAIL_STORAGE_KEY).includes('Conservative'), true);
});

test('an out-of-range exposure is not stored', () => {
  const box = storage();
  assert.equal(writeGuardrails(box, { risk: 'Aggressive', maxExposure: '140' }).ok, false);
  assert.equal(writeGuardrails(box, { risk: 'Wild', maxExposure: '10' }).ok, false);
  assert.deepEqual(readGuardrails(box), DEFAULT_GUARDRAILS);
  box.setItem(GUARDRAIL_STORAGE_KEY, '{');
  assert.deepEqual(readGuardrails(box), DEFAULT_GUARDRAILS);
});
