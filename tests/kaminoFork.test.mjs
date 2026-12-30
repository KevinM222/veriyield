import assert from 'node:assert/strict';
import test from 'node:test';
import { address } from '@solana/kit';
import {
  KLEND_PROGRAM_ID,
  SCOPE_PROGRAM_ID,
  KAMINO_MAIN_MARKET,
} from '../app/solana/_lib/kaminoSimulateInput.js';
import { decodeTransactionError } from '../app/solana/_lib/txErrors.js';
import {
  FARMS_PROGRAM_ID,
  USDC_COLLATERAL_MINT,
  USDC_LIQUIDITY_VAULT,
  USDC_MINT,
  USDC_RESERVE,
  buildAndExecute,
  fundEphemeralWallet,
  installForkFetch,
  loadForkMeta,
  loadForkSvm,
  mintSupply,
  readObligationDeposit,
  drainReserveLiquidity,
  startForkRpc,
  tokenAmount,
} from './helpers/kaminoFork.mjs';

const META = loadForkMeta();

test('fork fixtures match the verified Kamino main-market USDC accounts', () => {
  assert.equal(META.market, KAMINO_MAIN_MARKET);
  assert.equal(META.reserve, USDC_RESERVE);
  assert.equal(META.mint, USDC_MINT);
  assert.equal(META.scopeFeed, '3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH');
  assert.deepEqual(META.programs, [KLEND_PROGRAM_ID, SCOPE_PROGRAM_ID, FARMS_PROGRAM_ID]);
  assert.equal(META.depositLabels.includes('refreshScopePrices'), true);
  assert.equal(META.withdrawLabels.includes('refreshScopePrices'), true);
  const { svm } = loadForkSvm();
  assert.equal(Boolean(svm.getAccount(address(KLEND_PROGRAM_ID))), true);
  assert.equal(Boolean(svm.getAccount(address(SCOPE_PROGRAM_ID))), true);
  assert.equal(Boolean(svm.getAccount(address(FARMS_PROGRAM_ID))), true);
  assert.equal(Boolean(svm.getAccount(address(USDC_LIQUIDITY_VAULT))), true);
  assert.equal(Boolean(svm.getAccount(address(USDC_COLLATERAL_MINT))), true);
});

test('Kamino USDC deposit, partial withdraw, and full withdraw execute on the fork', { timeout: 120_000 }, async () => {
  const { svm, meta } = loadForkSvm();
  const restoreFetch = installForkFetch(meta);
  const rpc = await startForkRpc(svm, meta);
  try {
    const funded = await fundEphemeralWallet(svm, 25_000_000n);
    const beforeUsdc = tokenAmount(svm, funded.ata);
    assert.equal(beforeUsdc, 25_000_000n);

    const deposited = await buildAndExecute(svm, rpc.url, funded.wallet, 'deposit', '10');
    assert.equal(deposited.labels.includes('refreshScopePrices'), true, deposited.labels.join(','));
    assert.equal(deposited.labels.includes('RefreshReserve[D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59]'), true);
    const afterDepositUsdc = tokenAmount(svm, funded.ata);
    assert.equal(afterDepositUsdc, 15_000_000n);
    const afterDeposit = await readObligationDeposit(svm, rpc.url, funded.wallet.address);
    assert.equal(afterDeposit.exists, true);
    assert.ok(afterDeposit.deposited >= 9_999_000n, `deposited ${afterDeposit.deposited}`);

    const collateralAfterDeposit = mintSupply(svm, USDC_COLLATERAL_MINT);
    const partial = await buildAndExecute(svm, rpc.url, funded.wallet, 'withdraw', '4');
    assert.equal(partial.labels.includes('refreshScopePrices'), true, partial.labels.join(','));
    const afterPartialUsdc = tokenAmount(svm, funded.ata);
    assert.equal(afterPartialUsdc, 19_000_000n);
    const afterPartial = await readObligationDeposit(svm, rpc.url, funded.wallet.address);
    assert.ok(afterPartial.deposited >= 5_999_000n);
    assert.ok(afterPartial.deposited < afterDeposit.deposited);
    const collateralAfterPartial = mintSupply(svm, USDC_COLLATERAL_MINT);
    assert.ok(collateralAfterPartial < collateralAfterDeposit, 'withdraw burns collateral tokens');

    await buildAndExecute(svm, rpc.url, funded.wallet, 'withdraw', '6');
    const afterFullUsdc = tokenAmount(svm, funded.ata);
    assert.ok(afterFullUsdc >= 24_999_000n, `full withdraw returned USDC, got ${afterFullUsdc}`);
    const afterFull = await readObligationDeposit(svm, rpc.url, funded.wallet.address);
    assert.equal(afterFull.exists === false || afterFull.deposited === 0n || afterFull.empty, true);
    const collateralAfterFull = mintSupply(svm, USDC_COLLATERAL_MINT);
    assert.ok(collateralAfterFull < collateralAfterPartial, 'full withdraw burns remaining collateral');
  } finally {
    restoreFetch();
    await rpc.close();
  }
});

test('a stale Scope clock still deposits when refresh instructions are included', { timeout: 120_000 }, async () => {
  const { svm, meta } = loadForkSvm();
  const restoreFetch = installForkFetch(meta);
  const rpc = await startForkRpc(svm, meta);
  try {
    const clock = svm.getClock();
    clock.unixTimestamp = clock.unixTimestamp + 3_600n;
    clock.slot = clock.slot + 10_000n;
    svm.setClock(clock);
    const funded = await fundEphemeralWallet(svm, 5_000_000n);
    const result = await buildAndExecute(svm, rpc.url, funded.wallet, 'deposit', '1');
    assert.equal(result.labels.includes('refreshScopePrices'), true, result.labels.join(','));
    assert.equal(tokenAmount(svm, funded.ata), 4_000_000n);
    const obligation = await readObligationDeposit(svm, rpc.url, funded.wallet.address);
    assert.equal(obligation.exists, true);
    assert.ok(obligation.deposited >= 999_000n, `deposited ${obligation.deposited}`);
  } finally {
    restoreFetch();
    await rpc.close();
  }
});

test('withdraw larger than reserve liquidity fails with a readable error', { timeout: 120_000 }, async () => {
  const { svm, meta } = loadForkSvm();
  const restoreFetch = installForkFetch(meta);
  const rpc = await startForkRpc(svm, meta);
  try {
    const funded = await fundEphemeralWallet(svm, 10_000_000n);
    await buildAndExecute(svm, rpc.url, funded.wallet, 'deposit', '5');
    await drainReserveLiquidity(svm, 1n);
    await assert.rejects(
      () => buildAndExecute(svm, rpc.url, funded.wallet, 'withdraw', '4'),
      (error) => {
        const readable = error.readable || error.message;
        assert.equal(typeof readable, 'string');
        assert.equal(readable, 'The reserve does not have enough liquidity for this amount.');
        const decoded = decodeTransactionError(error.svmErr, error.logs);
        assert.equal(decoded, readable);
        return true;
      },
    );
  } finally {
    restoreFetch();
    await rpc.close();
  }
});

