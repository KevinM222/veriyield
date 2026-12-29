import assert from 'node:assert/strict';
import test from 'node:test';
import { createVaultUser, setupVaultFork, touchScopePrices, vaultDeposit } from '../helpers/vaultFork.mjs';
import { fundEphemeralWallet } from '../helpers/kaminoFork.mjs';
import { simulateVaultAction } from '../../app/api/solana-vault-simulate/_lib/simulate.js';

test('vault deposit preview simulates on the local fork', { timeout: 180_000 }, async () => {
  const ctx = await setupVaultFork();
  touchScopePrices(ctx.svm);
  ctx.svm.withSigverify(false);
  const previous = {
    program: process.env.SOLANA_VAULT_PROGRAM_ID,
    vault: process.env.SOLANA_VAULT_ADDRESS,
    rpc: process.env.SOLANA_RPC_URL,
    sim: process.env.SOLANA_SIM_RPC_URL,
  };
  process.env.SOLANA_VAULT_PROGRAM_ID = 'Hg8sRWsUU5BsY2S3BJ3AwzwkesysVYjZTY6vR12QNQUL';
  process.env.SOLANA_VAULT_ADDRESS = ctx.pdas.vault;
  process.env.SOLANA_RPC_URL = ctx.rpc.url;
  process.env.SOLANA_SIM_RPC_URL = ctx.rpc.url;
  try {
    const user = await createVaultUser(ctx, 5_000_000n);
    const preview = await simulateVaultAction({
      wallet: user.wallet.address,
      action: 'deposit',
      amount: '1',
      raw: 1_000_000n,
    }, [ctx.rpc.url]);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.preview.blocked, '');
    assert.equal(preview.preview.success, true, JSON.stringify(preview.preview));
    assert.ok(BigInt(preview.preview.expected) > 0n);
    await vaultDeposit(ctx, user, 1_000_000n);

    const fresh = await fundEphemeralWallet(ctx.svm, 2_000_000n);
    const first = await simulateVaultAction({
      wallet: fresh.wallet.address,
      action: 'deposit',
      amount: '1',
      raw: 1_000_000n,
    }, [ctx.rpc.url]);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.preview.success, true, JSON.stringify(first.preview));
  } finally {
    for (const [key, value] of Object.entries({
      SOLANA_VAULT_PROGRAM_ID: previous.program,
      SOLANA_VAULT_ADDRESS: previous.vault,
      SOLANA_RPC_URL: previous.rpc,
      SOLANA_SIM_RPC_URL: previous.sim,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await ctx.close();
  }
});
