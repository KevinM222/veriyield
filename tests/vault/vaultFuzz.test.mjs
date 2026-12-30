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
  donateCtokens,
  donateUsdc,
  readAccountedAssets,
  readLiveAssets,
  setupVaultFork,
  shiftKaminoMark,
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

function trackedMarkDelta(ctx) {
  const lastAmount = vaultU64(ctx.svm, ctx.pdas.vault, 334);
  const lastValue = vaultU64(ctx.svm, ctx.pdas.vault, 326);
  const currentAmount = tokenAmount(ctx.svm, ctx.pdas.vaultCtoken);
  if (lastAmount === 0n || currentAmount < lastAmount) return 0n;
  const idle = tokenAmount(ctx.svm, ctx.pdas.vaultUsdc);
  const kamino = readLiveAssets(ctx.svm, ctx.pdas) - idle;
  const trackedNow = currentAmount === 0n ? 0n : (kamino * lastAmount) / currentAmount;
  return trackedNow - lastValue;
}

function vaultI64(svm, vault, offset) {
  return Buffer.from(svm.getAccount(address(vault)).data).readBigInt64LE(offset);
}

function snapshot(ctx, user) {
  const idle = tokenAmount(ctx.svm, ctx.pdas.vaultUsdc);
  const ctokens = tokenAmount(ctx.svm, ctx.pdas.vaultCtoken);
  const supply = mintSupply(ctx.svm, ctx.pdas.shareMint);
  const shares = tokenAmount(ctx.svm, user.shareAta);
  const live = readLiveAssets(ctx.svm, ctx.pdas);
  const assets = live;
  return {
    idle,
    ctokens,
    supply,
    shares,
    assets,
    live,
    accounted: readAccountedAssets(ctx.svm, ctx.pdas.vault),
    value: shares === 0n || supply === 0n ? 0n : convertToAssets(shares, assets, supply),
    price: supply === 0n ? 0n : convertToAssets(1_000_000_000n, assets, supply),
    paused: vaultByte(ctx.svm, ctx.pdas.vault, 208) === 1,
    windowMoved: vaultU64(ctx.svm, ctx.pdas.vault, 270),
    lastRebalance: vaultI64(ctx.svm, ctx.pdas.vault, 278),
  };
}

function assertInvariants(before, after, otherBefore, otherAfter, actorMoved) {
  if (after.assets === 0n) assert.ok(after.supply <= 1_000n);
  assert.ok(after.accounted <= after.live, `accounted ${after.accounted} exceeds live ${after.live}`);
  if (after.supply > 0n) {
    const proRata = convertToAssets(after.shares, after.assets, after.supply);
    assert.ok(proRata <= after.assets);
  }
  if (actorMoved && otherBefore.shares > 0n && otherAfter.shares === otherBefore.shares) {
    assert.ok(otherAfter.value + 1n >= otherBefore.value, 'another user move reduced a remaining holder');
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

test('vault sequence fuzzer holds share, window, pause, and authority invariants', { timeout: 600_000 }, async () => {
  const ctx = await setupVaultFork();
  try {
    await vaultSetKeeper(ctx, ctx.keeper.address);
    const user = await createVaultUser(ctx, 40_000_000n);
    const other = await createVaultUser(ctx, 40_000_000n);
    const books = new Map([
      [user.shareAta, { deposited: 0n, withdrawn: 0n }],
      [other.shareAta, { deposited: 0n, withdrawn: 0n }],
    ]);
    let seed = 7;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed;
    };
    let lastMove = 0n;
    let dirty = false;
    await vaultDeposit(ctx, user, 20_000_000n);
    await vaultWithdraw(ctx, user, 5_000_000n);
    const plain = snapshot(ctx, user);
    assert.equal(plain.accounted, plain.live);
    books.get(user.shareAta).deposited = 20_000_000n;
    books.get(user.shareAta).withdrawn = 5_000_000n;
    for (let i = 0; i < ITERATIONS; i += 1) {
      const actor = next() % 2 === 0 ? user : other;
      const holder = actor === user ? other : user;
      const before = snapshot(ctx, actor);
      const otherBefore = snapshot(ctx, holder);
      const choice = next() % 15;
      const amount = BigInt((next() % 500_000) + 1_000_000);
      let actorMoved = false;
      let plain = false;
      let paid = 0n;
      let realized = false;
      const markDelta = trackedMarkDelta(ctx);
      if (choice === 0) {
        actorMoved = await attempt(() => vaultDeposit(ctx, actor, amount));
        if (actorMoved) books.get(actor.shareAta).deposited += amount;
        plain = actorMoved;
        realized = actorMoved;
      } else if (choice === 1) {
        const paused = before.paused;
        const usdcBefore = tokenAmount(ctx.svm, actor.ata);
        const ok = await attempt(() => vaultWithdraw(ctx, actor, amount));
        if (!dirty && paused && before.shares > 0n && before.idle > amount) assert.equal(ok, true);
        if (ok) {
          paid = tokenAmount(ctx.svm, actor.ata) - usdcBefore;
          books.get(actor.shareAta).withdrawn += paid;
        }
        actorMoved = ok;
        plain = ok;
        realized = ok;
      } else if (choice === 2) {
        const usdcBefore = tokenAmount(ctx.svm, actor.ata);
        actorMoved = await attempt(() => vaultRedeem(ctx, actor, amount));
        if (actorMoved) {
          paid = tokenAmount(ctx.svm, actor.ata) - usdcBefore;
          books.get(actor.shareAta).withdrawn += paid;
        }
        realized = actorMoved;
      } else if (choice === 3) {
        warpClock(ctx.svm, 3600);
        const ok = await attempt(() => vaultKeeperRebalance(ctx, REBALANCE_INVEST, amount));
        realized = ok;
        if (ok) {
          const afterMove = snapshot(ctx, actor);
          assert.ok(afterMove.windowMoved <= (afterMove.assets * 2500n) / 10_000n + amount);
          if (lastMove !== 0n) assert.ok(afterMove.lastRebalance - lastMove >= 3600n);
          lastMove = afterMove.lastRebalance;
        }
      } else if (choice === 4) {
        warpClock(ctx.svm, 3600);
        realized = await attempt(() => vaultKeeperRebalance(ctx, REBALANCE_DIVEST, amount));
      } else if (choice === 5) {
        await attempt(() => vaultPause(ctx));
      } else if (choice === 6) {
        await attempt(() => vaultProposeConfig(ctx, ACTION_UNPAUSE, '11111111111111111111111111111111'));
        const early = await attempt(() => vaultExecuteConfig(ctx, ACTION_UNPAUSE));
        assert.equal(early, false);
      } else if (choice === 7) {
        await attempt(() => vaultCancelConfig(ctx, ACTION_UNPAUSE));
      } else if (choice === 8) {
        const donation = amount > 1_000_000n ? 1_000_000n : amount;
        await attempt(() => donateUsdc(ctx, actor, donation));
        dirty = true;
      } else if (choice === 14) {
        const donation = amount > 1_000_000n ? 1_000_000n : amount;
        const ctokensBefore = tokenAmount(ctx.svm, ctx.pdas.vaultCtoken);
        await donateCtokens(ctx, actor, donation);
        if (tokenAmount(ctx.svm, ctx.pdas.vaultCtoken) <= ctokensBefore) {
          throw new Error('cToken donation did not increase the vault balance');
        }
        dirty = true;
      } else if (choice === 9) {
        warpClock(ctx.svm, Number(next() % 4000) + 1);
      } else if (choice === 10) {
        const rejected = await attempt(() => vaultKeeperRebalance(ctx, REBALANCE_INVEST, amount, actor.wallet));
        assert.equal(rejected, false);
      } else if (choice === 11) {
        const second = await attempt(() => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1n));
        if (lastMove !== 0n && snapshot(ctx, actor).lastRebalance === lastMove) assert.equal(second, false);
      } else if (choice === 12) {
        try { shiftKaminoMark(ctx.svm, 'down'); dirty = true; } catch { /* mark stays put if the field cannot move */ }
      } else {
        try { shiftKaminoMark(ctx.svm, 'up'); dirty = true; } catch { /* mark stays put if the field cannot move */ }
      }
      const after = snapshot(ctx, actor);
      const otherAfter = snapshot(ctx, holder);
      assertInvariants(before, after, otherBefore, otherAfter, actorMoved);
      const depositDelta = choice === 0 && actorMoved ? amount : 0n;
      if (!realized) {
        assert.equal(after.accounted, before.accounted, 'accounted changed without a vault instruction');
      } else {
        const slack = 1024n;
        let expected = before.accounted + depositDelta;
        if (markDelta >= 0n) expected += markDelta;
        else expected = expected > -markDelta ? expected + markDelta : 0n;
        expected = expected > paid ? expected - paid : 0n;
        if (expected > after.live) expected = after.live;
        assert.ok(
          after.accounted <= expected + slack && after.accounted + slack >= expected,
          `accounted ${after.accounted} != expected ${expected} from deposit ${depositDelta} withdraw ${paid} tracked mark ${markDelta}`,
        );
      }
      if (plain && !dirty) assert.equal(after.accounted, after.live);
      const book = books.get(actor.shareAta);
      let net = 0n;
      for (const entry of books.values()) net += entry.deposited - entry.withdrawn;
      const surplus = after.live > net ? after.live - net : 0n;
      const principalAssets = after.live > surplus ? after.live - surplus : 0n;
      const principalValue = after.shares === 0n || after.supply === 0n
        ? 0n
        : convertToAssets(after.shares, principalAssets, after.supply);
      if (!dirty) {
        assert.ok(
          book.withdrawn + principalValue <= book.deposited + BigInt(8 * (i + 1)),
          'withdrawn value exceeded deposit plus pro-rata yield and donations',
        );
      } else {
        assert.ok(
          book.withdrawn + after.value <= book.deposited + surplus + BigInt(8 * (i + 1)),
          'withdrawn value exceeded deposit plus yield and donations',
        );
      }
    }
  } finally {
    await ctx.close();
  }
});
