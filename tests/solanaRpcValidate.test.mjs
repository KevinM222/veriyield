import assert from 'node:assert/strict';
import test from 'node:test';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../app/solana/_lib/tokens.js';
import { normalizeCall, paramsAreValid } from '../app/api/solana-rpc/_lib/validate.js';

const OWNER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SIG = 'SigAFake1111111111111111111111111111111111111111111111111111111111111111';

function call(method, params) {
  return normalizeCall({ jsonrpc: '2.0', id: 1, method, params });
}

test('token account reads accept SPL Token and Token-2022 program ids', () => {
  assert.equal(paramsAreValid('getTokenAccountsByOwner', [OWNER, { programId: TOKEN_PROGRAM_ID }]), true);
  assert.equal(paramsAreValid('getTokenAccountsByOwner', [
    OWNER,
    { programId: TOKEN_2022_PROGRAM_ID },
    { encoding: 'jsonParsed' },
  ]), true);
  assert.equal(paramsAreValid('getTokenAccountsByOwner', [OWNER, { mint: MINT }]), true);
  assert.equal(paramsAreValid('getTokenAccountsByOwner', [OWNER, { programId: MINT }]), false);
  assert.equal(call('getTokenAccountsByOwner', [OWNER, { programId: TOKEN_2022_PROGRAM_ID }]).method, 'getTokenAccountsByOwner');
});

test('new read methods reject unsafe params and keep a small signature limit', () => {
  assert.equal(paramsAreValid('getBalance', [OWNER]), true);
  assert.equal(paramsAreValid('getBalance', ['short']), false);
  assert.equal(paramsAreValid('getMultipleAccounts', [[OWNER, MINT], { encoding: 'jsonParsed' }]), true);
  assert.equal(paramsAreValid('getMultipleAccounts', [[]]), false);
  assert.equal(paramsAreValid('getMultipleAccounts', [Array.from({ length: 21 }, () => OWNER)]), false);
  assert.equal(paramsAreValid('getAccountInfo', [MINT, { encoding: 'jsonParsed', commitment: 'confirmed' }]), true);
  assert.equal(paramsAreValid('getAccountInfo', [MINT, { encoding: 'json' }]), false);
  assert.equal(paramsAreValid('getSignaturesForAddress', [OWNER, { limit: 10, commitment: 'confirmed' }]), true);
  assert.equal(paramsAreValid('getSignaturesForAddress', [OWNER, { limit: 11 }]), false);
  assert.equal(paramsAreValid('getSignaturesForAddress', [OWNER, { before: SIG }]), true);
  assert.equal(paramsAreValid('getSignaturesForAddress', [OWNER, { before: 'nope' }]), false);
  assert.equal(call('getTransaction', [SIG]), null);
  assert.equal(call('sendTransaction', ['abc']), null);
});
