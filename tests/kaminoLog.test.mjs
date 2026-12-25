import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeKaminoError } from '../app/api/kamino-log.js';

test('kamino error logs strip URLs and addresses', () => {
  const clean = sanitizeKaminoError(new Error(
    'failed https://rpc.example.test/secret HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv',
  ));
  assert.equal(clean.name, 'Error');
  assert.equal(clean.message.includes('https://'), false);
  assert.equal(clean.message.includes('HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv'), false);
  assert.equal(clean.message.includes('[url]'), true);
  assert.equal(clean.message.includes('[addr]'), true);
});
