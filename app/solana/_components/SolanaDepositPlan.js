'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { buildDepositPlan, buildWithdrawPlan, rawToInput, tokenBalanceRaw } from '../_lib/kaminoPlan';
import { buildGoalPlan } from '../_lib/goalPlan';
import { planIsReady, planReadiness, planSummaryText } from '../_lib/readiness';
import { asTokenRaw } from '../_lib/valuation';
import { readSolanaBalances } from '../_lib/balances';
import { SOLANA_TOKENS } from '../_lib/tokens';
import { formatDisplayAmount } from '../_lib/format';
import { clearScheduledCopy, scheduleCopyReset } from '../_lib/copyReset';
import { useSolanaRpc, useSolanaSessionReady } from './SolanaProvider';

const DEPOSIT_STEPS = ['Choose product', 'Enter amount', 'Review', 'Confirm in wallet'];
const WITHDRAW_STEPS = ['Choose position', 'Enter amount', 'Review', 'Confirm in wallet'];

function messageFor(plan, connected, mode) {
  if (!plan) return '';
  if (plan.status === 'empty') return mode === 'withdraw' ? 'Enter an amount to estimate the withdrawal.' : 'Enter an amount to estimate yield.';
  if (plan.status === 'invalid') return 'Enter a plain number using this token’s decimals.';
  if (plan.status === 'zero') return 'Enter an amount greater than zero.';
  if (plan.status === 'no-position') return 'No Kamino position yet.';
  if (plan.status === 'insufficient') {
    return mode === 'withdraw'
      ? 'That amount is larger than the Kamino position.'
      : 'That amount is larger than the wallet balance.';
  }
  if (plan.status === 'balance-unavailable') {
    return connected
      ? 'This token’s balance could not be read, so the amount cannot be checked.'
      : 'Connect wallet';
  }
  if (mode === 'deposit' && plan.status === 'ok' && !plan.yields) return 'This product has no supply APY, so a yield estimate is unavailable.';
  return '';
}

export function SolanaDepositPlan({ product, positions, kaminoUpdatedAt = 0 }) {
  const rpc = useSolanaRpc();
  const sessionReady = useSolanaSessionReady();
  const [selectedAccount] = useSelectedWalletAccount();
  const [mounted, setMounted] = useState(false);
  const [mode, setMode] = useState('deposit');
  const [amount, setAmount] = useState('');
  const [target, setTarget] = useState('');
  const [horizon, setHorizon] = useState('12');
  const [step, setStep] = useState(0);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);
  useEffect(() => () => clearScheduledCopy(copyTimer.current, window.clearTimeout), []);
  const [now, setNow] = useState(0);
  const reviewRef = useRef(null);

  useEffect(() => {
    setMounted(true);
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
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
  const prices = useQuery({
    queryKey: ['solana-prices'],
    staleTime: 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const response = await fetch('/api/solana-prices', {
        credentials: 'same-origin',
        signal: AbortSignal.timeout(12_000),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.ok) throw new Error('unavailable');
      return body;
    },
  });

  useEffect(() => {
    setAmount('');
    setTarget('');
    setStep(0);
  }, [product?.id, product?.kind, mode]);

  useEffect(() => {
    if (step >= 2) reviewRef.current?.focus();
  }, [step]);

  const steps = mode === 'withdraw' ? WITHDRAW_STEPS : DEPOSIT_STEPS;
  const token = product
    ? SOLANA_TOKENS.find((item) => item.symbol === product.symbol && item.decimals === product.decimals) || null
    : null;
  const verified = Boolean(token);
  const balanceRaw = address && balances.data && token ? tokenBalanceRaw(balances.data, token) : null;
  const position = product
    ? (positions || []).find((row) => row.id === `${product.id}:${product.kind === 'Earn' ? 'earn' : 'lend'}`) || null
    : null;
  const priceText = token ? prices.data?.prices?.[token.mint] : null;
  const depositPlan = product ? buildDepositPlan({
    input: amount,
    decimals: product.decimals,
    balanceRaw,
    apyDecimal: product.supplyApyDecimal,
    currentExact: position?.depositedExact ?? null,
  }) : null;
  const withdrawPlan = product ? buildWithdrawPlan({
    input: amount,
    decimals: product.decimals,
    positionExact: position?.depositedExact ?? null,
    priceText,
  }) : null;
  const plan = mode === 'withdraw' ? withdrawPlan : depositPlan;
  const note = messageFor(plan, Boolean(address), mode);
  const solRaw = balances.data?.sol?.ok ? asTokenRaw(balances.data.sol.raw) : null;
  const amountRaw = plan && (plan.status === 'ok' || plan.status === 'insufficient' || plan.status === 'balance-unavailable')
    ? plan.raw
    : null;
  const capRaw = mode === 'withdraw' ? withdrawPlan?.positionRaw : balanceRaw;
  const checklist = planReadiness({
    mode,
    connected: Boolean(address),
    tokenRaw: mode === 'withdraw' ? capRaw : (address ? balanceRaw : null),
    amountRaw,
    solRaw: address ? solRaw : null,
    kaminoUpdatedAt,
    now,
    priceText,
    verified,
  });
  const ready = plan?.status === 'ok' && planIsReady(checklist);
  const balanceLabel = balanceRaw == null
    ? (address ? 'Balance unavailable' : 'Connect wallet')
    : `${formatDisplayAmount(balanceRaw, product?.decimals) || '0'} ${product?.symbol || ''}`;
  const goal = mode === 'deposit' && product ? buildGoalPlan({
    principalInput: amount,
    decimals: product.decimals,
    apyDecimal: product.supplyApyDecimal,
    targetInput: target,
    horizonInput: horizon,
  }) : null;
  const summary = planSummaryText({
    mode,
    productName: product?.name || '',
    symbol: product?.symbol || '',
    amount,
    valueLabel: mode === 'withdraw' ? withdrawPlan?.valueLabel : null,
    projected: plan?.projected,
    ready,
  });

  function useMax() {
    if (typeof capRaw !== 'bigint') return;
    setAmount(rawToInput(capRaw, product.decimals));
    setStep(1);
  }

  async function copySummary() {
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
    } catch {
      setCopied(false);
    }
    copyTimer.current = scheduleCopyReset(
      copyTimer.current,
      window.clearTimeout,
      window.setTimeout,
      2000,
      () => setCopied(false),
    );
  }

  return (
    <div className="mt-5 rounded-xl border border-gray-700 bg-gray-900/70 p-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Plan type">
        {[['deposit', 'Deposit'], ['withdraw', 'Withdraw']].map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
            className={`min-h-11 rounded-lg px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan ${mode === value ? 'bg-cyan text-navy' : 'border border-gray-600 bg-gray-800 text-white'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <h3 className="mt-3 text-base font-semibold text-white">{mode === 'withdraw' ? 'Withdraw' : 'Deposit'}</h3>
      <p className="mt-1 text-sm text-gray-300">
        Estimate only. Nothing is signed or sent. {mode === 'withdraw' ? 'Coming soon: Withdraw.' : 'The supply APY is variable and not guaranteed.'}
      </p>
      {!product ? (
        <p className="mt-3 text-sm text-gray-300">
          {address ? 'Choose a lend or earn row.' : 'Connect wallet'}
          {mode === 'withdraw' ? ' A withdraw plan needs a Kamino position for that row.' : ' Nothing is signed or sent.'}
        </p>
      ) : (
        <>
          <ol aria-label={mode === 'withdraw' ? 'Withdraw preview steps' : 'Deposit preview steps'} className="mt-3 flex flex-wrap gap-2">
            {steps.map((label, index) => (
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
            {mode === 'withdraw' ? 'Position' : 'Wallet balance'} {mode === 'withdraw' ? (plan?.current || 'No Kamino position yet') : balanceLabel}
            {' · '}Supply APY {product.supplyApy || 'unavailable'}
          </p>
          <label className="mt-4 block text-sm text-gray-300" htmlFor="kamino-amount">
            Amount ({product.symbol})
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              id="kamino-amount"
              inputMode="decimal"
              autoComplete="off"
              placeholder={mode === 'withdraw' ? `${product.symbol} assets` : `${product.symbol} amount`}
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
              disabled={typeof capRaw !== 'bigint'}
              className="min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
            >
              Max
            </button>
          </div>
          <p id="kamino-amount-note" role="status" aria-live="polite" className="mt-2 min-h-5 text-sm text-gray-300">{note}</p>
          {mode === 'deposit' ? (
            <div className="mt-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <p className="text-sm text-gray-200">Daily {depositPlan?.yields?.daily ?? '—'}</p>
                <p className="text-sm text-gray-200">Monthly {depositPlan?.yields?.monthly ?? '—'}</p>
                <p className="text-sm text-gray-200">Yearly {depositPlan?.yields?.yearly ?? '—'}</p>
              </div>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="text-sm text-gray-300" htmlFor="kamino-target">
                  Target amount ({product.symbol})
                  <input
                    id="kamino-target"
                    inputMode="decimal"
                    autoComplete="off"
                    value={target}
                    onChange={(event) => setTarget(event.target.value)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                  />
                </label>
                <label className="text-sm text-gray-300" htmlFor="kamino-horizon">
                  Time horizon (months)
                  <input
                    id="kamino-horizon"
                    inputMode="numeric"
                    autoComplete="off"
                    value={horizon}
                    onChange={(event) => setHorizon(event.target.value)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                  />
                </label>
              </div>
              <p className="mt-2 text-sm text-gray-200" role="status" aria-live="polite">
                {goal?.status === 'ok' ? `Estimated time: ${goal.timeLabel}. ` : ''}
                Simple estimate, not compounded. Rates change.
              </p>
              {goal?.status === 'ok' && goal.rows.length ? (
                <table className="mt-2 w-full text-left text-sm text-gray-200">
                  <caption className="sr-only">Month by month estimate, not compounded</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="py-2 font-semibold">Month</th>
                      <th scope="col" className="py-2 font-semibold">Added</th>
                      <th scope="col" className="py-2 font-semibold">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {goal.rows.map((row) => (
                      <tr key={row.month} className="border-t border-gray-700">
                        <th scope="row" className="py-2 font-medium">{row.month}</th>
                        <td className="py-2">{row.gained}</td>
                        <td className="py-2">{row.balance}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </div>
          ) : (
            <p className="mt-3 text-sm text-gray-200">Estimated value {withdrawPlan?.valueLabel || 'unavailable'}</p>
          )}
          <div className="mt-3 text-sm text-gray-200">
            <p>Current position {plan?.current ?? '0'} {product.symbol}</p>
            <p>Projected position {plan?.projected ?? '—'} {product.symbol}</p>
          </div>
          <button
            type="button"
            disabled={!ready}
            onClick={() => setStep(2)}
            className="mt-4 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy shadow-lg shadow-cyan/40 hover:bg-white disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-100 disabled:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
          >
            Review plan
          </button>
          {step >= 2 ? (
            <div ref={reviewRef} tabIndex={-1} className="mt-4 rounded-xl border border-cyan/30 p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan">
              <h4 className="text-sm font-semibold text-cyan">{mode === 'withdraw' ? 'Coming soon: Withdraw' : 'Coming soon: Deposit'}</h4>
              <p className="mt-2 text-sm text-gray-200">
                {mode === 'withdraw'
                  ? `A later release would ask your wallet to withdraw ${amount} ${product.symbol} from ${product.name}. Estimated value ${withdrawPlan?.valueLabel || 'unavailable'}. Projected position ${plan?.projected ?? 'unavailable'} ${product.symbol}.`
                  : `A later release would ask your wallet to supply ${amount} ${product.symbol} to ${product.name}. Estimated yearly yield ${depositPlan?.yields?.yearly ?? 'unavailable'} ${product.symbol}. Projected position ${plan?.projected ?? 'unavailable'} ${product.symbol}.`}
              </p>
              <p className="mt-2 text-sm text-gray-300">What will happen today: nothing. This page does not build, sign, or send that {mode === 'withdraw' ? 'withdrawal' : 'supply'}.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={() => setStep(1)} className="min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan">Edit amount</button>
                <button type="button" disabled aria-disabled="true" className="min-h-11 cursor-not-allowed rounded-lg border border-gray-600 bg-slate-700 px-4 text-sm font-semibold text-slate-100">Coming soon</button>
              </div>
            </div>
          ) : null}
          <div className="mt-4 rounded-xl border border-gray-700 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h4 className="text-sm font-semibold text-white">Plan summary</h4>
              <button type="button" onClick={copySummary} className="min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-cyan hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan">
                {copied ? 'Copied' : 'Copy summary'}
              </button>
            </div>
            <pre className="mt-3 whitespace-pre-wrap break-words font-sans text-sm text-gray-200">{summary}</pre>
            <ul aria-label="Plan readiness" className="mt-3 space-y-2">
              {checklist.map((row) => (
                <li key={row.id} className="min-h-11 rounded-lg border border-gray-700 px-3 py-2">
                  <p className="text-sm text-white">{row.state === 'pass' ? 'Pass' : 'Check'} · {row.label}</p>
                  <p className="text-xs text-gray-400">{row.next}</p>
                </li>
              ))}
            </ul>
            <p className="sr-only" role="status" aria-live="polite">{checklist.map((row) => `${row.label}. ${row.next}`).join(' ')}</p>
          </div>
        </>
      )}
    </div>
  );
}
