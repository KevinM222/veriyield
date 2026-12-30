import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { VAULT_IX, buildVaultInstruction, vaultUserAccounts } from '../app/solana/_lib/vaultIx.js';

const IDL = JSON.parse(readFileSync(new URL('./fixtures/vault-user-idl.json', import.meta.url), 'utf8'));

test('vault instruction builders match the program IDL', () => {
  for (const name of ['deposit', 'withdraw', 'redeem']) {
    const spec = IDL.instructions.find((ix) => ix.name === name);
    assert.ok(spec, name);
    assert.deepEqual([...VAULT_IX[name].discriminator], spec.discriminator);
    assert.deepEqual(VAULT_IX[name].accounts.map(([key]) => key), spec.accounts.map((account) => account.name));
    assert.deepEqual(
      VAULT_IX[name].accounts.map(([, signer, writable]) => [signer, writable]),
      spec.accounts.map((account) => [Boolean(account.signer), Boolean(account.writable)]),
    );
  }
});

test('deposit instruction carries assets and min_shares_out', () => {
  const accounts = vaultUserAccounts({
    user: '11111111111111111111111111111111',
    vault: '11111111111111111111111111111112',
    authority: '11111111111111111111111111111113',
    shareMint: '11111111111111111111111111111114',
    vaultUsdc: '11111111111111111111111111111115',
    vaultCtoken: '11111111111111111111111111111116',
    userUsdc: '11111111111111111111111111111117',
    userShares: '11111111111111111111111111111118',
  });
  const ix = buildVaultInstruction({
    programId: IDL.address,
    name: 'deposit',
    accounts,
    amount: 1_000_000n,
    bound: 900_000n,
  });
  assert.equal(ix.data.length, 24);
  assert.deepEqual([...ix.data.slice(0, 8)], IDL.instructions.find((item) => item.name === 'deposit').discriminator);
  assert.equal(Buffer.from(ix.data.slice(8, 16)).readBigUInt64LE(), 1_000_000n);
  assert.equal(Buffer.from(ix.data.slice(16, 24)).readBigUInt64LE(), 900_000n);
});
