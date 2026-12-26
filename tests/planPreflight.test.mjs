import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWithdrawPlan } from '../app/solana/_lib/kaminoPlan.js';
import { planIsReady, planReadiness, planSummaryText, SOL_FEE_RESERVE } from '../app/solana/_lib/readiness.js';

test('a withdraw plan stays inside the Kamino position and prices the amount', () => {
  const plan = buildWithdrawPlan({
    input: '4',
    decimals: 6,
    positionExact: '10',
    priceText: '1.5',
  });
  assert.equal(plan.status, 'ok');
  assert.equal(plan.current, '10.0000');
  assert.equal(plan.projected, '6.0000');
  assert.equal(plan.valueLabel, '$6.00');
  const over = buildWithdrawPlan({ input: '10.000001', decimals: 6, positionExact: '10', priceText: '1' });
  assert.equal(over.status, 'insufficient');
  assert.equal(over.projected, null);
  const none = buildWithdrawPlan({ input: '1', decimals: 6, positionExact: null, priceText: '1' });
  assert.equal(none.status, 'no-position');
  const zero = buildWithdrawPlan({ input: '0', decimals: 6, positionExact: '10', priceText: '1' });
  assert.equal(zero.status, 'zero');
});

test('combined readiness blocks an unverified token and a stale Kamino read', () => {
  const now = 1_000_000;
  const ready = planReadiness({
    mode: 'deposit',
    connected: true,
    tokenRaw: 5_000_000n,
    amountRaw: 1_000_000n,
    solRaw: SOL_FEE_RESERVE,
    kaminoUpdatedAt: now - 60_000,
    now,
    priceText: '1',
    verified: true,
  });
  assert.equal(planIsReady(ready), true);
  const unverified = planReadiness({
    mode: 'deposit',
    connected: true,
    tokenRaw: 5_000_000n,
    amountRaw: 1_000_000n,
    solRaw: SOL_FEE_RESERVE,
    kaminoUpdatedAt: now - 60_000,
    now,
    priceText: '1',
    verified: false,
  });
  assert.equal(planIsReady(unverified), false);
  assert.equal(unverified.find((row) => row.id === 'verified').state, 'warn');
  const stale = planReadiness({
    mode: 'withdraw',
    connected: true,
    tokenRaw: 5_000_000n,
    amountRaw: 1_000_000n,
    solRaw: SOL_FEE_RESERVE,
    kaminoUpdatedAt: now - 120_000,
    now,
    priceText: '1',
    verified: true,
  });
  assert.equal(stale.find((row) => row.id === 'kamino').state, 'warn');
  assert.equal(planIsReady(stale), false);
  const missingPrice = planReadiness({
    mode: 'withdraw',
    connected: true,
    tokenRaw: 5_000_000n,
    amountRaw: 1_000_000n,
    solRaw: SOL_FEE_RESERVE,
    kaminoUpdatedAt: now,
    now,
    priceText: null,
    verified: true,
  });
  assert.equal(missingPrice.find((row) => row.id === 'price').state, 'warn');
});

test('amount readiness copy follows connection and readable balance', () => {
  const disconnectedDeposit = planReadiness({ mode: 'deposit', connected: false });
  assert.equal(disconnectedDeposit.find((row) => row.id === 'amount').next, 'Connect a wallet.');
  assert.equal(disconnectedDeposit.find((row) => row.id === 'token').next, 'Connect a wallet.');
  assert.equal(disconnectedDeposit.find((row) => row.id === 'sol').next, 'Connect a wallet.');
  assert.equal(disconnectedDeposit.find((row) => row.id === 'wallet').next, 'Connect a wallet.');

  const connectedUnreadDeposit = planReadiness({
    mode: 'deposit',
    connected: true,
    tokenRaw: null,
    amountRaw: null,
    solRaw: SOL_FEE_RESERVE,
  });
  assert.equal(connectedUnreadDeposit.find((row) => row.id === 'amount').label, 'Amount not checked');
  assert.equal(connectedUnreadDeposit.find((row) => row.id === 'amount').next, 'Refresh balances.');
  assert.equal(connectedUnreadDeposit.find((row) => row.id === 'token').next, 'Refresh balances.');
  assert.notEqual(connectedUnreadDeposit.find((row) => row.id === 'amount').next, 'Connect a wallet.');

  const connectedDeposit = planReadiness({
    mode: 'deposit',
    connected: true,
    tokenRaw: 5_000_000n,
    amountRaw: 1_000_000n,
    solRaw: SOL_FEE_RESERVE,
    kaminoUpdatedAt: 1_000_000,
    now: 1_000_000,
    priceText: '1',
    verified: true,
  });
  assert.equal(connectedDeposit.find((row) => row.id === 'amount').next, 'Within wallet balance.');

  const disconnectedWithdraw = planReadiness({ mode: 'withdraw', connected: false });
  assert.equal(disconnectedWithdraw.find((row) => row.id === 'amount').next, 'Connect a wallet.');
  assert.equal(disconnectedWithdraw.find((row) => row.id === 'token').next, 'Connect a wallet.');

  const connectedUnreadWithdraw = planReadiness({
    mode: 'withdraw',
    connected: true,
    tokenRaw: null,
    amountRaw: null,
    solRaw: SOL_FEE_RESERVE,
  });
  assert.equal(connectedUnreadWithdraw.find((row) => row.id === 'amount').label, 'Amount not checked');
  assert.equal(connectedUnreadWithdraw.find((row) => row.id === 'amount').next, 'Refresh Kamino.');
  assert.equal(connectedUnreadWithdraw.find((row) => row.id === 'token').next, 'Refresh Kamino.');
  assert.notEqual(connectedUnreadWithdraw.find((row) => row.id === 'amount').next, 'Connect a wallet.');
});

test('the copied summary is plain text and carries no secret', () => {
  const text = planSummaryText({
    mode: 'withdraw',
    productName: 'USDC lend',
    symbol: 'USDC',
    amount: '4',
    valueLabel: '$6.00',
    projected: '6.0000',
    ready: false,
  });
  assert.match(text, /Withdraw plan/);
  assert.match(text, /nothing is signed or sent/);
  assert.match(text, /Amount: 4 USDC/);
  assert.match(text, /Ready: no/);
  assert.equal(text.includes('secret'), false);
  assert.equal(text.includes('private'), false);
});
