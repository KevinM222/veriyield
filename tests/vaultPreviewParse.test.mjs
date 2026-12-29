import assert from 'node:assert/strict';
import test from 'node:test';
import { depositShareAtaInstruction, parseVaultPreview } from '../app/api/solana-vault-simulate/_lib/simulate.js';
import { buildVaultInstruction, vaultUserAccounts } from '../app/solana/_lib/vaultIx.js';

const wallet = '11111111111111111111111111111111';

test('preview parser rejects amounts above u64 max', () => {
  const tooBig = parseVaultPreview({ wallet, action: 'deposit', amount: '18446744073709.551616' });
  assert.equal(tooBig.ok, false);
  const ok = parseVaultPreview({ wallet, action: 'deposit', amount: '1.5' });
  assert.equal(ok.ok, true);
  assert.equal(ok.raw, 1_500_000n);
});

test('vault instruction builder rejects amounts above u64 max', () => {
  const accounts = vaultUserAccounts({
    user: wallet,
    vault: '11111111111111111111111111111112',
    authority: '11111111111111111111111111111113',
    shareMint: '11111111111111111111111111111114',
    vaultUsdc: '11111111111111111111111111111115',
    vaultCtoken: '11111111111111111111111111111116',
    userUsdc: '11111111111111111111111111111117',
    userShares: '11111111111111111111111111111118',
  });
  assert.throws(() => buildVaultInstruction({
    programId: '11111111111111111111111111111119',
    name: 'deposit',
    accounts,
    amount: 2n ** 64n,
    bound: 0n,
  }), /u64/);
});

test('deposit preview prepends an idempotent share ATA create', () => {
  const ix = depositShareAtaInstruction({
    wallet,
    shareMint: '11111111111111111111111111111114',
    shareAta: '11111111111111111111111111111118',
  });
  assert.equal(ix.programAddress, 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
  assert.equal(ix.data[0], 1);
});
