import assert from 'node:assert/strict';
import test from 'node:test';
import { address } from '@solana/kit';
import { convertToAssets } from '../../app/solana/_lib/vaultMath.js';
import { mintSupply } from '../helpers/kaminoFork.mjs';
import {
  ACTION_UNPAUSE,
  REBALANCE_DIVEST,
  REBALANCE_INVEST,
  createVaultUser,
  donateUsdc,
  setupVaultFork,
  tokenAmount,
  vaultCancelConfig,
  vaultDeposit,
  vaultExecuteConfig,
  vaultKeeperRebalance,
  vaultPause,
  vaultProposeConfig,
  vaultRedeem,
  vaultSetKeeper,
  vaultWithdraw,
  warpClock,
} from '../helpers/vaultFork.mjs';

const ITERATIONS = Number(process.env.FUZZ_ITERS || 24);

function vaultByte(svm, vault, offset) {
  return Buffer.from(svm.getAccount(address(vault)).data)[offset];
}

function vaultU64(svm, vault, offset) {
  return Buffer.from(svm.getAccount(address(vault)).data).readBigUInt64LE(offset);
}

function vaultI64(svm, vault, offset) {
  return Buffer.from(svm.getAccount(address(vault)).data).readBigInt64LE(offset);
}

function snapshot(ctx, user) {
  const idle = tokenAmount(ctx.svm, ctx.pdas.vaultUsdc);
  const ctokens = tokenAmount(ctx.svm, ctx.pdas.vaultCtoken);
  const supply = mintSupply(ctx.svm, ctx.pdas.shareMint);
  const shares = tokenAmount(ctx.svm, user.shareAta);
  const assets = idle + ctokens;
  return {
    idle,
    ctokens,
    supply,
    shares,
    assets,
    price: supply === 0n ? 0n : convertToAssets(1_000_000_000n, assets, supply),
    paused: vaultByte(ctx.svm, ctx.pdas.vault, 208) === 1,
    windowMoved: vaultU64(ctx.svm, ctx.pdas.vault, 270),
    lastRebalance: vaultI64(ctx.svm, ctx.pdas.vault, 278),
  };
}

function assertInvariants(before, after, userAction) {
  if (after.assets === 0n) assert.ok(after.supply <= 1_000n);
  if (after.supply > 0n) {
    const proRata = convertToAssets(after.shares, after.assets, after.supply);
    assert.ok(proRata <= after.assets);
  }
  if (userAction && before.supply > 0n && after.supply > 0n) {
    assert.ok(after.price + 1n >= before.price);
  }
}

async function attempt(fn) {
  try {
    await fn();
    return true;
  } catch {
    return false;
  }
}

test('vault sequence fuzzer holds share, window, pause, and authority invariants', { timeout: 180_000 }, async () => {
  const ctx = await setupVaultFork();
  try {
    await vaultSetKeeper(ctx, ctx.keeper.address);
    const user = await createVaultUser(ctx, 20_000_000n);
    let seed = 7;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed;
    };
    let lastMove = 0n;
    for (let i = 0; i < ITERATIONS; i += 1) {
      const before = snapshot(ctx, user);
      const choice = next() % 12;
      const amount = BigInt((next() % 500_000) + 1);
      let userAction = false;
      if (choice === 0) {
        userAction = await attempt(() => vaultDeposit(ctx, user, amount));
      } else if (choice === 1) {
        const paused = before.paused;
        const ok = await attempt(() => vaultWithdraw(ctx, user, amount));
        if (paused && before.shares > 0n && before.idle > amount) assert.equal(ok, true);
        userAction = ok;
      } else if (choice === 2) {
        userAction = await attempt(() => vaultRedeem(ctx, user, amount));
      } else if (choice === 3) {
        warpClock(ctx.svm, 3600);
        const ok = await attempt(() => vaultKeeperRebalance(ctx, REBALANCE_INVEST, amount));
        if (ok) {
          const afterMove = snapshot(ctx, user);
          assert.ok(afterMove.windowMoved <= (afterMove.assets * 2500n) / 10_000n + amount);
          if (lastMove !== 0n) assert.ok(afterMove.lastRebalance - lastMove >= 3600n);
          lastMove = afterMove.lastRebalance;
        }
      } else if (choice === 4) {
        warpClock(ctx.svm, 3600);
        await attempt(() => vaultKeeperRebalance(ctx, REBALANCE_DIVEST, amount));
      } else if (choice === 5) {
        await attempt(() => vaultPause(ctx));
      } else if (choice === 6) {
        await attempt(() => vaultProposeConfig(ctx, ACTION_UNPAUSE, '11111111111111111111111111111111'));
        const early = await attempt(() => vaultExecuteConfig(ctx, ACTION_UNPAUSE));
        assert.equal(early, false);
      } else if (choice === 7) {
        await attempt(() => vaultCancelConfig(ctx, ACTION_UNPAUSE));
      } else if (choice === 8) {
        await attempt(() => donateUsdc(ctx, user, amount > before.idle ? 1n : amount));
      } else if (choice === 9) {
        warpClock(ctx.svm, Number(next() % 4000) + 1);
      } else if (choice === 10) {
        const rejected = await attempt(() => vaultKeeperRebalance(ctx, REBALANCE_INVEST, amount, user.wallet));
        assert.equal(rejected, false);
      } else {
        const second = await attempt(() => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1n));
        if (lastMove !== 0n && snapshot(ctx, user).lastRebalance === lastMove) assert.equal(second, false);
      }
      assertInvariants(before, snapshot(ctx, user), userAction);
    }
  } finally {
    await ctx.close();
  }
});
