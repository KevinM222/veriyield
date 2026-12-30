import assert from 'node:assert/strict';
import test from 'node:test';
import { address, generateKeyPairSigner } from '@solana/kit';
import {
  ACTION_INCREASE_DEPOSIT_CAP,
  ACTION_SET_GUARDIAN,
  ACTION_SET_KEEPER,
  ACTION_SET_ADMIN,
  ACTION_SET_REBALANCE_LIMITS,
  ACTION_UNPAUSE,
  CONFIG_DELAY_SECS,
  DEPOSIT_DELAY_SECS,
  SYSTEM_PROGRAM_ID,
  VAULT_ERRORS,
  createVaultUser,
  customErrorCode,
  donateCtokens,
  donateUsdc,
  drainReserveLiquidity,
  readAccountedAssets,
  readLiveAssets,
  readKaminoBorrowed,
  readWindowMoved,
  shiftKaminoMark,
  writeKaminoBorrowed,
  setupVaultFork,
  tokenAmount,
  vaultCancelConfig,
  initializeVault,
  setScopePriceAge,
  vaultDeposit,
  vaultDivest,
  vaultExecuteConfig,
  vaultInvest,
  vaultKeeperRebalance,
  vaultLowerDepositCap,
  vaultPause,
  vaultProposeConfig,
  vaultRemoveKeeper,
  vaultSetKeeper,
  vaultSetRebalanceLimits,
  REBALANCE_DIVEST,
  REBALANCE_INVEST,
  vaultRedeem,
  vaultUnpause,
  vaultWithdraw,
  warpClock,
  patchReserveStoredAddress,
  USDC_RESERVE,
  USDC_LIQUIDITY_VAULT,
} from '../helpers/vaultFork.mjs';

async function withVault(fn, options) {
  const ctx = await setupVaultFork(options);
  try {
    await fn(ctx);
  } finally {
    await ctx.close();
  }
}

test('deposit mints vault shares for USDC', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n, 1n);
    assert.equal(tokenAmount(ctx.svm, user.ata), 10_000_000n);
    const shares = tokenAmount(ctx.svm, user.shareAta);
    assert.ok(shares > 0n, `expected shares, got ${shares}`);
    assert.equal(tokenAmount(ctx.svm, address(ctx.pdas.vaultUsdc)), 10_000_000n);
  });
});

test('admin invest moves idle USDC into Kamino', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultInvest(ctx, 2_500_000n);
    assert.equal(tokenAmount(ctx.svm, address(ctx.pdas.vaultUsdc)), 7_500_000n);
    assert.ok(tokenAmount(ctx.svm, address(ctx.pdas.vaultCtoken)) > 0n);
  });
});

test('interest accrual raises the share price after the clock warps', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultInvest(ctx, 2_500_000n);
    const shares = tokenAmount(ctx.svm, user.shareAta);
    await vaultRedeem(ctx, user, shares / 2n, 1n);
    const assetsBefore = tokenAmount(ctx.svm, user.ata);
    warpClock(ctx.svm, 7 * 24 * 3600);
    const remaining = tokenAmount(ctx.svm, user.shareAta);
    await vaultRedeem(ctx, user, remaining, 1n);
    const assetsAfter = tokenAmount(ctx.svm, user.ata) - assetsBefore;
    const firstHalf = assetsBefore - 10_000_000n;
    assert.ok(assetsAfter > firstHalf, `share price should rise: first ${firstHalf} later ${assetsAfter}`);
  });
});

test('partial and full withdraw redeem from Kamino when idle USDC is short', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultInvest(ctx, 2_500_000n);
    await vaultWithdraw(ctx, user, 8_000_000n);
    assert.ok(tokenAmount(ctx.svm, user.ata) >= 18_000_000n);
    const shares = tokenAmount(ctx.svm, user.shareAta);
    await vaultRedeem(ctx, user, shares, 1n);
    assert.ok(tokenAmount(ctx.svm, user.ata) >= 19_990_000n);
    assert.equal(tokenAmount(ctx.svm, user.shareAta), 0n);
  });
});

test('withdraw succeeds while the vault is paused', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultInvest(ctx, 2_500_000n);
    await vaultPause(ctx);
    await vaultWithdraw(ctx, user, 8_000_000n);
    assert.ok(tokenAmount(ctx.svm, user.ata) >= 18_000_000n);
  });
});

test('deposit fails while the vault is paused', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultPause(ctx);
    await assert.rejects(() => vaultDeposit(ctx, user, 1_000_000n), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.VaultPaused);
      return true;
    });
  });
});

test('deposit above the cap fails', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 5_000_000n);
    await assert.rejects(() => vaultDeposit(ctx, user, 6_000_000n), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.DepositCapExceeded);
      return true;
    });
  }, { depositCap: 10_000_000n });
});

test('first-depositor inflation attack cannot zero the victim shares', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const attacker = await createVaultUser(ctx, 5_000_000n);
    const victim = await createVaultUser(ctx, 5_000_000n);
    await vaultDeposit(ctx, attacker, 1_000_000n);
    await donateUsdc(ctx, attacker, 1_000_000n);
    await vaultDeposit(ctx, victim, 1_000_000n);
    const victimShares = tokenAmount(ctx.svm, victim.shareAta);
    assert.ok(victimShares > 0n, 'victim must receive shares');
    await vaultRedeem(ctx, victim, victimShares, 1n);
    const victimUsdc = tokenAmount(ctx.svm, victim.ata);
    assert.ok(victimUsdc > 4_400_000n, `victim recovered ${victimUsdc}`);
  });
});

test('wrong reserve or market account is rejected', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 5_000_000n);
    await assert.rejects(
      () => vaultInvest(ctx, 1_000_000n, ctx.admin, { reserve: ctx.pdas.vault }),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.InvalidReserve);
        return true;
      },
    );
    await assert.rejects(
      () => vaultInvest(ctx, 1_000_000n, ctx.admin, { lending_market: USDC_RESERVE }),
      (error) => {
        const code = customErrorCode(error);
        assert.equal(code === VAULT_ERRORS.InvalidMarket || code === VAULT_ERRORS.InvalidReserve, true);
        return true;
      },
    );
  });
});

test('non-admin invest is rejected', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 5_000_000n);
    await assert.rejects(() => vaultInvest(ctx, 1_000_000n, user.wallet), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.UnauthorizedAdmin);
      return true;
    });
  });
});

test('Kamino liquidity shortfall returns a clean vault error', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultInvest(ctx, 2_500_000n);
    await drainReserveLiquidity(ctx.svm, 1n);
    await assert.rejects(() => vaultWithdraw(ctx, user, 8_000_000n), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.KaminoLiquidityShortfall);
      assert.match(String(error.logs || ''), /Kamino reserve does not have enough liquidity|custom program error: 0x1782/i);
      return true;
    });
  });
});

test('withdraw fails when shares burned exceed max_shares_in', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await assert.rejects(() => vaultWithdraw(ctx, user, 1_000_000n, 1n), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.SlippageExceeded);
      return true;
    });
    assert.equal(tokenAmount(ctx.svm, user.ata), 10_000_000n);
  });
});

test('reserve stored supply vault that differs from the pin is rejected', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 5_000_000n);
    patchReserveStoredAddress(ctx.svm, USDC_LIQUIDITY_VAULT, ctx.pdas.vaultUsdc);
    await assert.rejects(() => vaultInvest(ctx, 1_000_000n), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.InvalidKaminoAccount);
      return true;
    });
  });
});

test('keeper invest and divest move funds through the capped path', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 2_000_000n);
    assert.equal(tokenAmount(ctx.svm, address(ctx.pdas.vaultUsdc)), 8_000_000n);
    assert.ok(tokenAmount(ctx.svm, address(ctx.pdas.vaultCtoken)) > 0n);
    warpClock(ctx.svm, 3600);
    await vaultKeeperRebalance(ctx, REBALANCE_DIVEST, 400_000n);
    assert.ok(tokenAmount(ctx.svm, address(ctx.pdas.vaultUsdc)) > 8_000_000n);
  });
});

test('non-keeper rebalance is rejected', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1_000_000n, user.wallet),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.UnauthorizedKeeper);
        return true;
      },
    );
  });
});

test('25 percent window cap is shared and resets after 24 hours', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1_500_000n);
    warpClock(ctx.svm, 3600);
    await vaultInvest(ctx, 900_000n);
    warpClock(ctx.svm, 3600);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 200_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
    warpClock(ctx.svm, 24 * 3600);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1_000_000n);
    assert.ok(tokenAmount(ctx.svm, address(ctx.pdas.vaultCtoken)) > 0n);
  });
});

test('rebalance cooldown is enforced and then released', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1_000_000n);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 500_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCooldown);
        return true;
      },
    );
    warpClock(ctx.svm, 3600);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 500_000n);
  });
});

test('per-call max is enforced', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultSetRebalanceLimits(ctx, 1_000_000n, 1n);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1_000_001n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceMaxExceeded);
        return true;
      },
    );
  });
});

test('invest respects the idle USDC buffer', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultSetRebalanceLimits(ctx, 5_000_000n, 8_000_000n);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 2_500_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.IdleBufferBreached);
        return true;
      },
    );
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 2_000_000n);
    assert.equal(tokenAmount(ctx.svm, address(ctx.pdas.vaultUsdc)), 8_000_000n);
  });
});

test('paused vault rejects invest and allows divest', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 2_000_000n);
    await vaultPause(ctx);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 500_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.VaultPaused);
        return true;
      },
    );
    warpClock(ctx.svm, 3600);
    const idleBefore = tokenAmount(ctx.svm, address(ctx.pdas.vaultUsdc));
    await vaultKeeperRebalance(ctx, REBALANCE_DIVEST, 500_000n);
    assert.ok(tokenAmount(ctx.svm, address(ctx.pdas.vaultUsdc)) > idleBefore);
  });
});

test('guardian can remove the keeper immediately', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultRemoveKeeper(ctx, ctx.guardian);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1_000_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.UnauthorizedKeeper);
        return true;
      },
    );
  });
});

test('admin rebalance counts against the same window cap', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultInvest(ctx, 2_400_000n);
    warpClock(ctx.svm, 3600);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 200_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
  });
});

test('divest larger than the supplied position fails and leaves the window unchanged', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, user, 10_000_000n);
    await vaultInvest(ctx, 1_000_000n);
    warpClock(ctx.svm, 3600);
    const windowBefore = readWindowMoved(ctx.svm, ctx.pdas.vault);
    const ctokensBefore = tokenAmount(ctx.svm, address(ctx.pdas.vaultCtoken));
    await assert.rejects(() => vaultDivest(ctx, 1_400_000n), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.InsufficientVaultAssets);
      return true;
    });
    assert.equal(readWindowMoved(ctx.svm, ctx.pdas.vault), windowBefore);
    assert.equal(tokenAmount(ctx.svm, address(ctx.pdas.vaultCtoken)), ctokensBefore);
  });
});

async function expectTimelock(ctx, action, pubkeyValue, u64a, u64b, delay) {
  await vaultProposeConfig(ctx, action, pubkeyValue, u64a, u64b);
  await assert.rejects(() => vaultExecuteConfig(ctx, action), (error) => {
    assert.equal(customErrorCode(error), VAULT_ERRORS.TimelockNotElapsed);
    return true;
  });
  warpClock(ctx.svm, delay);
  await vaultExecuteConfig(ctx, action);
}

test('keeper change is timelocked and can be cancelled', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    await expectTimelock(ctx, ACTION_SET_KEEPER, ctx.keeper.address, 0n, 0n, CONFIG_DELAY_SECS);
    await vaultProposeConfig(ctx, ACTION_SET_KEEPER, ctx.guardian.address);
    await vaultCancelConfig(ctx, ACTION_SET_KEEPER);
    await assert.rejects(() => vaultExecuteConfig(ctx, ACTION_SET_KEEPER));
  });
});

test('guardian change is timelocked and can be cancelled', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const next = await generateKeyPairSigner();
    await expectTimelock(ctx, ACTION_SET_GUARDIAN, next.address, 0n, 0n, CONFIG_DELAY_SECS);
    await vaultProposeConfig(ctx, ACTION_SET_GUARDIAN, ctx.keeper.address);
    await vaultCancelConfig(ctx, ACTION_SET_GUARDIAN);
    await assert.rejects(() => vaultExecuteConfig(ctx, ACTION_SET_GUARDIAN));
  });
});

test('deposit cap increase is timelocked and can be cancelled', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    await expectTimelock(ctx, ACTION_INCREASE_DEPOSIT_CAP, SYSTEM_PROGRAM_ID, 60_000_000_000n, 0n, DEPOSIT_DELAY_SECS);
    await vaultProposeConfig(ctx, ACTION_INCREASE_DEPOSIT_CAP, SYSTEM_PROGRAM_ID, 70_000_000_000n);
    await vaultCancelConfig(ctx, ACTION_INCREASE_DEPOSIT_CAP);
    await assert.rejects(() => vaultExecuteConfig(ctx, ACTION_INCREASE_DEPOSIT_CAP));
  });
});

test('rebalance limit change is timelocked and can be cancelled', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    await expectTimelock(ctx, ACTION_SET_REBALANCE_LIMITS, SYSTEM_PROGRAM_ID, 1_000_000n, 10n, CONFIG_DELAY_SECS);
    await vaultProposeConfig(ctx, ACTION_SET_REBALANCE_LIMITS, SYSTEM_PROGRAM_ID, 2_000_000n, 20n);
    await vaultCancelConfig(ctx, ACTION_SET_REBALANCE_LIMITS);
    await assert.rejects(() => vaultExecuteConfig(ctx, ACTION_SET_REBALANCE_LIMITS));
  });
});

test('unpause is timelocked and can be cancelled', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    await vaultPause(ctx);
    await expectTimelock(ctx, ACTION_UNPAUSE, SYSTEM_PROGRAM_ID, 0n, 0n, DEPOSIT_DELAY_SECS);
    await vaultPause(ctx);
    await vaultProposeConfig(ctx, ACTION_UNPAUSE, SYSTEM_PROGRAM_ID);
    await vaultCancelConfig(ctx, ACTION_UNPAUSE);
    await assert.rejects(() => vaultExecuteConfig(ctx, ACTION_UNPAUSE));
  });
});

test('guardian can pause, remove the keeper, and the admin can lower the cap immediately', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultPause(ctx);
    await assert.rejects(() => vaultDeposit(ctx, user, 1_000_000n), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.VaultPaused);
      return true;
    });
    await vaultRemoveKeeper(ctx, ctx.guardian);
    await vaultLowerDepositCap(ctx, 1_000_000n);
    await assert.rejects(() => vaultLowerDepositCap(ctx, 2_000_000n), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.DepositCapNotLower);
      return true;
    });
  });
});

test('non-admin cannot propose, execute, or cancel a config change', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 1_000_000n);
    await assert.rejects(
      () => vaultProposeConfig(ctx, ACTION_SET_KEEPER, ctx.keeper.address, 0n, 0n, user.wallet),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.UnauthorizedAdmin);
        return true;
      },
    );
    await vaultProposeConfig(ctx, ACTION_SET_KEEPER, ctx.keeper.address);
    await assert.rejects(() => vaultExecuteConfig(ctx, ACTION_SET_KEEPER, user.wallet), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.UnauthorizedAdmin);
      return true;
    });
    await assert.rejects(() => vaultCancelConfig(ctx, ACTION_SET_KEEPER, user.wallet), (error) => {
      assert.equal(customErrorCode(error), VAULT_ERRORS.UnauthorizedAdmin);
      return true;
    });
  });
});

test('a stranger cannot initialize the vault', { timeout: 180_000 }, async () => {
  const ctx = await setupVaultFork({ initialize: false });
  try {
    const stranger = await generateKeyPairSigner();
    ctx.svm.airdrop(stranger.address, 1_000_000_000n);
    await assert.rejects(() => initializeVault(ctx, stranger, stranger));
    await initializeVault(ctx, ctx.admin, ctx.admin);
  } finally {
    await ctx.close();
  }
});

test('share mint uses nine decimals', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const mint = ctx.svm.getAccount(address(ctx.pdas.shareMint));
    assert.equal(Buffer.from(mint.data)[44], 9);
  });
});

test('admin rotation is timelocked', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const next = await generateKeyPairSigner();
    ctx.svm.airdrop(next.address, 1_000_000_000n);
    await vaultProposeConfig(ctx, ACTION_SET_ADMIN, next.address);
    await assert.rejects(() => vaultExecuteConfig(ctx, ACTION_SET_ADMIN));
    warpClock(ctx.svm, CONFIG_DELAY_SECS);
    await vaultExecuteConfig(ctx, ACTION_SET_ADMIN);
    await assert.rejects(() => vaultProposeConfig(ctx, ACTION_SET_KEEPER, ctx.keeper.address));
    await vaultProposeConfig(ctx, ACTION_SET_KEEPER, ctx.keeper.address, 0n, 0n, next);
  });
});

test('deposit sandwich cannot raise the rebalance cap', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const honest = await createVaultUser(ctx, 5_000_000n);
    const whale = await createVaultUser(ctx, 20_000_000n);
    await vaultDeposit(ctx, honest, 1_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultDeposit(ctx, whale, 9_000_000n);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 2_500_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 250_000n);
  });
});

test('a large donation cannot mint zero shares on a one USDC first deposit without a clear error', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const donor = await createVaultUser(ctx, 2_000_000_000n);
    const user = await createVaultUser(ctx, 5_000_000n);
    await donateUsdc(ctx, donor, 1_000_000_000n);
    await vaultDeposit(ctx, user, 1_000_000n);
    assert.ok(tokenAmount(ctx.svm, user.shareAta) > 0n);
  });
});

for (const donation of [3_000_000_000n, 100_000_000_000n, 10_000_000_000_000n]) {
  test(`a ${donation} unit donation cannot zero a one USDC first deposit`, { timeout: 180_000 }, async () => {
    await withVault(async (ctx) => {
      const donor = await createVaultUser(ctx, donation + 1_000_000n);
      const user = await createVaultUser(ctx, 5_000_000n);
      await donateUsdc(ctx, donor, donation);
      await vaultDeposit(ctx, user, 1_000_000n);
      assert.ok(tokenAmount(ctx.svm, user.shareAta) > 0n);
    }, { depositCap: donation + 10_000_000n });
  });
}

test('a first deposit below one USDC is rejected', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 5_000_000n);
    await assert.rejects(
      () => vaultDeposit(ctx, user, 1n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.FirstDepositTooSmall);
        return true;
      },
    );
  });
});

test('a donation into an empty vault cannot raise the first rebalance cap', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const donor = await createVaultUser(ctx, 20_000_000n);
    await donateUsdc(ctx, donor, 9_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 1_000_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
  });
});

test('a stale Scope timestamp fails closed', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 5_000_000n);
    await vaultDeposit(ctx, user, 1_000_000n);
    setScopePriceAge(ctx.svm, 181);
    await assert.rejects(
      () => vaultDeposit(ctx, user, 1_000_000n, 0n, { refreshScope: false }),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.StaleScopePrices);
        return true;
      },
    );
  });
});

test('donate then first deposit cannot raise the rebalance cap', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const donor = await createVaultUser(ctx, 20_000_000n);
    const user = await createVaultUser(ctx, 5_000_000n);
    await donateUsdc(ctx, donor, 9_000_000n);
    await vaultDeposit(ctx, user, 1_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, 2_000_000n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
  });
});

test('a large donation cannot zero a one USDC first deposit', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const donor = await createVaultUser(ctx, 2_000_000_000n);
    const user = await createVaultUser(ctx, 5_000_000n);
    await donateUsdc(ctx, donor, 1_000_000_000n);
    await vaultDeposit(ctx, user, 1_000_000n);
    assert.ok(tokenAmount(ctx.svm, user.shareAta) > 0n);
  });
});

test('accounted assets reaching zero cannot dilute a remaining holder', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const a = await createVaultUser(ctx, 5_000_000n);
    const donor = await createVaultUser(ctx, 200_000_000n);
    const b = await createVaultUser(ctx, 5_000_000n);
    const c = await createVaultUser(ctx, 5_000_000n);
    await vaultDeposit(ctx, a, 1_000_000n);
    await donateUsdc(ctx, donor, 100_000_000n);
    await vaultDeposit(ctx, b, 1_000_000n);
    const aShares = tokenAmount(ctx.svm, a.shareAta);
    await vaultRedeem(ctx, a, aShares, 1n);
    await vaultDeposit(ctx, c, 1_000_000n);
    const bShares = tokenAmount(ctx.svm, b.shareAta);
    const cShares = tokenAmount(ctx.svm, c.shareAta);
    const bBefore = tokenAmount(ctx.svm, b.ata);
    const cBefore = tokenAmount(ctx.svm, c.ata);
    await vaultRedeem(ctx, b, bShares, 1n);
    await vaultRedeem(ctx, c, cShares, 1n);
    const bOut = tokenAmount(ctx.svm, b.ata) - bBefore;
    const cOut = tokenAmount(ctx.svm, c.ata) - cBefore;
    assert.ok(bOut >= 900_000n, `B recovered ${bOut}`);
    assert.ok(cOut <= 1_000_000n, `C withdrew ${cOut}`);
  });
});

test('a Kamino mark drop and recovery cannot lift the cap above live TVL', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 40_000_000n);
    await vaultDeposit(ctx, user, 20_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 4_000_000n);
    warpClock(ctx.svm, 24 * 3600);
    const original = readKaminoBorrowed(ctx.svm);
    const liveBefore = readLiveAssets(ctx.svm, ctx.pdas);
    const preDropCap = (liveBefore * 2500n) / 10_000n;
    shiftKaminoMark(ctx.svm, 'down');
    // A one-unit deposit realizes the new mark without spending the window.
    await vaultDeposit(ctx, user, 1n);
    const liveDown = readLiveAssets(ctx.svm, ctx.pdas);
    const postDropCap = (liveDown * 2500n) / 10_000n;
    assert.ok(postDropCap < preDropCap, `drop did not lower TVL: ${liveBefore} -> ${liveDown}`);
    const rejected = postDropCap + 1n;
    assert.ok(rejected <= preDropCap, `rejected ${rejected} is outside the pre-drop cap ${preDropCap}`);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, rejected),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, postDropCap);
    writeKaminoBorrowed(ctx.svm, original);
    warpClock(ctx.svm, 3600);
    const liveUp = readLiveAssets(ctx.svm, ctx.pdas);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, (liveUp * 2500n) / 10_000n + 1n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
  });
});

test('divest and redeem rounding cannot lift the cap above live TVL', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 40_000_000n);
    await vaultDeposit(ctx, user, 20_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 4_000_000n);
    warpClock(ctx.svm, 3600);
    await vaultKeeperRebalance(ctx, REBALANCE_DIVEST, 1_000_000n);
    const shares = tokenAmount(ctx.svm, user.shareAta);
    await vaultRedeem(ctx, user, shares / 4n, 1n);
    warpClock(ctx.svm, 3600);
    const live = readLiveAssets(ctx.svm, ctx.pdas);
    const accounted = readAccountedAssets(ctx.svm, ctx.pdas.vault);
    assert.ok(accounted <= live, `accounted ${accounted} live ${live}`);
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, (live * 2500n) / 10_000n + 1n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
  });
});

test('a plain withdraw subtracts the payout once', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 40_000_000n);
    await vaultDeposit(ctx, user, 20_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultWithdraw(ctx, user, 5_000_000n);
    const live = readLiveAssets(ctx.svm, ctx.pdas);
    const accounted = readAccountedAssets(ctx.svm, ctx.pdas.vault);
    assert.equal(accounted, live);
    assert.equal(live, 15_000_000n);
    warpClock(ctx.svm, 3600);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 3_000_000n);
  });
});

test('a mark-down exit that still holds cTokens keeps accounted assets aligned', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 40_000_000n);
    await vaultDeposit(ctx, user, 20_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 4_000_000n);
    shiftKaminoMark(ctx.svm, 'down');
    warpClock(ctx.svm, 3600);
    await vaultWithdraw(ctx, user, 2_000_000n);
    assert.ok(tokenAmount(ctx.svm, ctx.pdas.vaultCtoken) > 0n);
    const live = readLiveAssets(ctx.svm, ctx.pdas);
    const accounted = readAccountedAssets(ctx.svm, ctx.pdas.vault);
    assert.ok(accounted > 0n, `accounted ${accounted}`);
    assert.ok(accounted <= live, `accounted ${accounted} live ${live}`);
  });
});

test('a donation while only dead shares exist stays partly in the vault', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const donor = await createVaultUser(ctx, 20_000_000n);
    const user = await createVaultUser(ctx, 5_000_000n);
    await donateUsdc(ctx, donor, 9_000_000n);
    await vaultDeposit(ctx, user, 1_000_000n);
    const shares = tokenAmount(ctx.svm, user.shareAta);
    const before = tokenAmount(ctx.svm, user.ata);
    await vaultRedeem(ctx, user, shares, 1n);
    const received = tokenAmount(ctx.svm, user.ata) - before;
    assert.ok(received < 10_000_000n, `first depositor took the whole donation: ${received}`);
    assert.ok(tokenAmount(ctx.svm, ctx.pdas.vaultUsdc) > 0n, 'dead-share residual left the vault');
  });
});

test('a cToken donation does not raise accounted assets or the rebalance cap', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 40_000_000n);
    const donor = await createVaultUser(ctx, 5_000_000n);
    await vaultDeposit(ctx, user, 20_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 4_000_000n);
    warpClock(ctx.svm, 24 * 3600);
    // Realize any mark move from the warp before the donation is measured.
    await vaultDeposit(ctx, user, 1n);
    const accountedBefore = readAccountedAssets(ctx.svm, ctx.pdas.vault);
    const liveBefore = readLiveAssets(ctx.svm, ctx.pdas);
    await donateCtokens(ctx, donor, 2_000_000n);
    await vaultDeposit(ctx, user, 1_000_000n);
    await vaultDeposit(ctx, user, 1_000_000n);
    const accounted = readAccountedAssets(ctx.svm, ctx.pdas.vault);
    const live = readLiveAssets(ctx.svm, ctx.pdas);
    const donationValue = live - liveBefore - 2_000_001n;
    assert.ok(donationValue > 0n, `donation did not raise live TVL: ${donationValue}`);
    assert.ok(
      accounted <= accountedBefore + 2_000_001n + 8n,
      `accounted rose from the donation: ${accounted}`,
    );
    assert.ok(accounted + donationValue <= live + 8n, `accounted absorbed the donation: ${accounted} live ${live}`);
    assert.ok(live > accounted, `donation did not raise live TVL: live ${live} accounted ${accounted}`);
    const cap = (accounted * 2500n) / 10_000n;
    await assert.rejects(
      () => vaultKeeperRebalance(ctx, REBALANCE_INVEST, cap + 1n),
      (error) => {
        assert.equal(customErrorCode(error), VAULT_ERRORS.RebalanceCapExceeded);
        return true;
      },
    );
  });
});

test('a cToken donation then mark-up credits only the tracked mark gain', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 40_000_000n);
    const donor = await createVaultUser(ctx, 5_000_000n);
    await vaultDeposit(ctx, user, 20_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 4_000_000n);
    const trackedCtokens = tokenAmount(ctx.svm, ctx.pdas.vaultCtoken);
    const trackedValue = readLiveAssets(ctx.svm, ctx.pdas) - tokenAmount(ctx.svm, ctx.pdas.vaultUsdc);
    await donateCtokens(ctx, donor, 2_000_000n);
    shiftKaminoMark(ctx.svm, 'up');
    const trackedAfter = (() => {
      const live = readLiveAssets(ctx.svm, ctx.pdas);
      const allCtokens = tokenAmount(ctx.svm, ctx.pdas.vaultCtoken);
      const kamino = live - tokenAmount(ctx.svm, ctx.pdas.vaultUsdc);
      return allCtokens === 0n ? 0n : (kamino * trackedCtokens) / allCtokens;
    })();
    const trackedGain = trackedAfter > trackedValue ? trackedAfter - trackedValue : 0n;
    const accountedBefore = readAccountedAssets(ctx.svm, ctx.pdas.vault);
    const idle = tokenAmount(ctx.svm, ctx.pdas.vaultUsdc);
    const withdrawAmount = idle + 500_000n;
    await vaultWithdraw(ctx, user, withdrawAmount);
    assert.ok(tokenAmount(ctx.svm, ctx.pdas.vaultCtoken) > 0n);
    // Withdraw syncs the post-redeem position. A later deposit is the next
    // realize, and it must not credit the donated cTokens.
    await vaultDeposit(ctx, user, 1_000_000n);
    const accounted = readAccountedAssets(ctx.svm, ctx.pdas.vault);
    const live = readLiveAssets(ctx.svm, ctx.pdas);
    const credited = accounted + withdrawAmount > accountedBefore + 1_000_000n
      ? accounted + withdrawAmount - accountedBefore - 1_000_000n
      : 0n;
    assert.ok(credited + 2n >= trackedGain && credited <= trackedGain + 2n, `credited ${credited} tracked mark gain ${trackedGain}`);
    assert.ok(accounted <= live, `accounted ${accounted} live ${live}`);
    assert.ok(live > accounted, `donation was credited into accounted assets: live ${live} accounted ${accounted}`);
  });
});

test('a mark-up then cToken-redeeming withdraw leaves no accounted gap', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 40_000_000n);
    await vaultDeposit(ctx, user, 20_000_000n);
    await vaultSetKeeper(ctx, ctx.keeper.address);
    await vaultKeeperRebalance(ctx, REBALANCE_INVEST, 4_000_000n);
    shiftKaminoMark(ctx.svm, 'up');
    const idle = tokenAmount(ctx.svm, ctx.pdas.vaultUsdc);
    await vaultWithdraw(ctx, user, idle + 500_000n);
    assert.ok(tokenAmount(ctx.svm, ctx.pdas.vaultCtoken) > 0n);
    const live = readLiveAssets(ctx.svm, ctx.pdas);
    const accounted = readAccountedAssets(ctx.svm, ctx.pdas.vault);
    assert.equal(accounted, live, `accounted gap ${live - accounted}`);
  });
});

test('unpause restores deposits', { timeout: 180_000 }, async () => {
  await withVault(async (ctx) => {
    const user = await createVaultUser(ctx, 20_000_000n);
    await vaultPause(ctx);
    await vaultUnpause(ctx);
    await vaultDeposit(ctx, user, 1_000_000n);
    assert.ok(tokenAmount(ctx.svm, user.shareAta) > 0n);
  });
});
