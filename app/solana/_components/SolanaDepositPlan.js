'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { buildDepositPlan, rawToInput, tokenBalanceRaw } from '../_lib/kaminoPlan';
import { depositReadiness } from '../_lib/readiness';
import { asTokenRaw } from '../_lib/valuation';
import { readSolanaBalances } from '../_lib/balances';
import { SOLANA_TOKENS } from '../_lib/tokens';
import { formatDisplayAmount } from '../_lib/format';
import { useSolanaRpc, useSolanaSessionReady } from './SolanaProvider';

const STEPS = ['Choose product', 'Enter amount', 'Review', 'Confirm in wallet'];

function messageFor(plan, connected) {
  if (!plan) return '';
  if (plan.status === 'empty') return 'Enter an amount to estimate yield.';
  if (plan.status === 'invalid') return 'Enter a plain number using this token’s decimals.';
  if (plan.status === 'zero') return 'Enter an amount greater than zero.';
  if (plan.status === 'insufficient') return 'That amount is larger than the wallet balance.';
  if (plan.status === 'balance-unavailable') {
    return connected
      ? 'This token’s balance could not be read, so the amount cannot be checked.'
      : 'Connect a wallet to check this amount against your balance.';
  }
  if (plan.status === 'ok' && !plan.yields) return 'This product has no supply APY, so a yield estimate is unavailable.';
  return '';
}

export function SolanaDepositPlan({ product, positions }) {
  const rpc = useSolanaRpc();
  const sessionReady = useSolanaSessionReady();
  const [selectedAccount] = useSelectedWalletAccount();
  const [mounted, setMounted] = useState(false);
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState(0);
  const reviewRef = useRef(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const address = mounted ? selectedAccount?.address : undefined;
  const balances = useQuery({
    queryKey: ['solana-balances', address],
    enabled: Boolean(rpc && address && sessionReady),
    staleTime: 20_000,
    retry: 1,
    refetchOnWindowFocus: false,
    queryFn: () => readSolanaBalances(rpc, address),
  });

  useEffect(() => {
    setAmount('');
    setStep(0);
  }, [product?.id, product?.kind]);

  useEffect(() => {
    if (step >= 2) reviewRef.current?.focus();
  }, [step]);

  if (!product) {
    return (
      <p className="mt-4 text-sm text-gray-300">Choose a lend or earn row to plan a deposit. Nothing is signed or sent.</p>
    );
  }

  const token = SOLANA_TOKENS.find((item) => item.symbol === product.symbol && item.decimals === product.decimals) || null;
  const balanceRaw = address && balances.data && token ? tokenBalanceRaw(balances.data, token) : null;
  const position = (positions || []).find((row) => row.id === `${product.id}:${product.kind === 'Earn' ? 'earn' : 'lend'}`) || null;
  const plan = buildDepositPlan({
    input: amount,
    decimals: product.decimals,
    balanceRaw,
    apyDecimal: product.supplyApyDecimal,
    currentExact: position?.depositedExact ?? null,
  });
  const note = messageFor(plan, Boolean(address));
  const solRaw = balances.data?.sol?.ok ? asTokenRaw(balances.data.sol.raw) : null;
  const amountRaw = plan.status === 'ok' || plan.status === 'insufficient' || plan.status === 'balance-unavailable'
    ? plan.raw
    : null;
  const checklist = depositReadiness({
    connected: Boolean(address),
    tokenRaw: address ? balanceRaw : null,
    amountRaw,
    solRaw: address ? solRaw : null,
  });
  const balanceLabel = balanceRaw == null
    ? (address ? 'Balance unavailable' : 'Wallet not connected')
    : `${formatDisplayAmount(balanceRaw, product.decimals) || '0'} ${product.symbol}`;

  function useMax() {
    if (typeof balanceRaw !== 'bigint') return;
    setAmount(rawToInput(balanceRaw, product.decimals));
    setStep(1);
  }

  return (
    <div className="mt-5 rounded-xl border border-gray-700 bg-gray-900/70 p-4">
      <h3 className="text-base font-semibold text-white">Deposit planner</h3>
      <p className="mt-1 text-sm text-gray-300">
        Estimate only. The supply APY is variable and not guaranteed. This planner does not build or send a transaction.
      </p>
      <ol aria-label="Deposit preview steps" className="mt-3 flex flex-wrap gap-2">
        {STEPS.map((label, index) => (
          <li
            key={label}
            aria-current={index === step ? 'step' : undefined}
            className={`min-h-11 rounded-lg border px-3 py-2 text-xs font-semibold ${index === step ? 'border-cyan/50 text-cyan' : 'border-gray-700 text-gray-400'}`}
          >
            {index + 1}. {label}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-sm text-white">{product.name}</p>
      <p className="text-xs text-gray-400">
        Supply APY {product.supplyApy || 'unavailable'} · TVL {product.tvlUsd || 'unavailable'} · Wallet balance {balanceLabel}
      </p>
      <label className="mt-4 block text-sm text-gray-300" htmlFor="kamino-amount">
        Amount ({product.symbol})
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          id="kamino-amount"
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(event) => {
            setAmount(event.target.value);
            setStep(1);
          }}
          aria-describedby="kamino-amount-note"
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
        />
        <button
          type="button"
          onClick={useMax}
          disabled={typeof balanceRaw !== 'bigint'}
          className="min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
        >
          Max
        </button>
      </div>
      <p id="kamino-amount-note" role="status" aria-live="polite" className="mt-2 min-h-5 text-sm text-gray-300">
        {note}
      </p>
      <ul aria-label="Deposit readiness" className="mt-3 space-y-2">
        {checklist.map((row) => (
          <li key={row.id} className="min-h-11 rounded-lg border border-gray-700 px-3 py-2">
            <p className="text-sm text-white">{row.state === 'pass' ? 'Pass' : 'Check'} · {row.label}</p>
            <p className="text-xs text-gray-400">{row.next}</p>
          </li>
        ))}
      </ul>
      <p className="sr-only" role="status" aria-live="polite">
        {checklist.map((row) => `${row.label}. ${row.next}`).join(' ')}
      </p>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <p className="text-sm text-gray-200">Daily {plan.yields?.daily ?? '—'}</p>
        <p className="text-sm text-gray-200">Monthly {plan.yields?.monthly ?? '—'}</p>
        <p className="text-sm text-gray-200">Yearly {plan.yields?.yearly ?? '—'}</p>
      </div>
      <p className="mt-2 text-xs text-gray-400">Simple estimate from the displayed supply APY. Not compounded, and not a quote.</p>
      <div className="mt-3 text-sm text-gray-200">
        <p>Current position {plan.current ?? '0'} {product.symbol}</p>
        <p>Projected position {plan.projected ?? '—'} {product.symbol}</p>
      </div>
      <button
        type="button"
        disabled={plan.status !== 'ok'}
        onClick={() => setStep(2)}
        className="mt-4 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy shadow-lg shadow-cyan/40 hover:bg-white disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-100 disabled:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
      >
        Review plan
      </button>
      {step >= 2 ? (
        <div
          ref={reviewRef}
          tabIndex={-1}
          className="mt-4 rounded-xl border border-cyan/30 p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
        >
          <h4 className="text-sm font-semibold text-cyan">Review</h4>
          <p className="mt-2 text-sm text-gray-200">
            A later release would ask your wallet to supply {amount} {product.symbol} to {product.name}. Estimated yearly yield {plan.yields?.yearly ?? 'unavailable'} {product.symbol}. Projected position {plan.projected ?? 'unavailable'} {product.symbol}.
          </p>
          <p className="mt-2 text-sm text-gray-300">
            What will happen today: nothing. This page does not build, sign, or send that supply.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
            >
              Edit amount
            </button>
            <button
              type="button"
              disabled
              aria-disabled="true"
              className="min-h-11 cursor-not-allowed rounded-lg border border-gray-600 bg-slate-700 px-4 text-sm font-semibold text-slate-100"
            >
              Coming soon
            </button>
          </div>
          <p className="mt-2 text-xs text-gray-400">Confirm in wallet stays off. Withdraw stays off too.</p>
        </div>
      ) : null}
    </div>
  );
}
