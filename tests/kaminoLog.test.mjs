import assert from 'node:assert/strict';
import test from 'node:test';
import { retryAfterMs, sanitizeKaminoError } from '../app/api/kamino-log.js';
import { withRpcRetry } from '../app/api/kamino-market.js';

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

function preview429() {
  const error = new Error('Solana error #8100002; Decode this error by running `npx @solana/errors decode -- 8100002`');
  error.name = 'SolanaError';
  error.context = {
    __code: 8100002,
    headers: new Headers(),
    message: '',
    statusCode: 429,
  };
  return error;
}

test('missing Retry-After does not collapse the retry wait to zero', () => {
  assert.equal(retryAfterMs(preview429()), null);
});

test('withRpcRetry retries the preview SolanaError 429 shape and waits between attempts', async () => {
  let attempts = 0;
  const started = Date.now();
  await assert.rejects(() => withRpcRetry(async () => {
    attempts += 1;
    throw preview429();
  }, Date.now() + 5_000, 'getProgramAccounts'));
  assert.equal(attempts, 4);
  assert.equal(Date.now() - started >= 250, true);
});

test('withRpcRetry stops at the request deadline after a 429', async () => {
  let attempts = 0;
  const started = Date.now();
  await assert.rejects(() => withRpcRetry(async () => {
    attempts += 1;
    throw preview429();
  }, Date.now() + 40, 'getSlot'));
  assert.equal(attempts, 1);
  assert.equal(Date.now() - started < 200, true);
});
