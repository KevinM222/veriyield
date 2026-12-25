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

test('kamino error logs keep the HTTP status and still strip secrets', () => {
  const error = new Error('Solana error #8100002');
  error.name = 'SolanaError';
  error.context = { statusCode: 429 };
  const clean = sanitizeKaminoError(error);
  assert.equal(clean.status, 429);
  assert.equal(clean.message.includes('429'), true);
  assert.equal(clean.message.includes('https://'), false);
});
