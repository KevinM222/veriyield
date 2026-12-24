'use client';

import { useState } from 'react';
import { useSelectedWalletAccount } from '@solana/react';
import { previewKaminoAction } from '../_lib/kaminoTxPlan';
import { useSolanaSessionReady } from './SolanaProvider';

const ACTIONS = [
  ['deposit', 'Deposit'],
  ['withdraw', 'Withdraw'],
  ['borrow', 'Borrow'],
  ['repay', 'Repay'],
];

export function SolanaKaminoPreview({ product }) {
  const [selectedAccount] = useSelectedWalletAccount();
  const sessionReady = useSolanaSessionReady();
  const [action, setAction] = useState('deposit');
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');

  const address = selectedAccount?.address;
  const lend = product?.kind === 'Lend';

  async function onPreview() {
    if (!address || !lend || pending) return;
    setPending(true);
    setError('');
    setPreview(null);
    try {
      const result = await previewKaminoAction({
        wallet: address,
        action,
        reserve: product.id,
        amount,
      });
      setPreview(result);
    } catch (caught) {
      setError(caught?.message === 'reserve not allowed' || caught?.message === 'invalid amount' || caught?.message === 'invalid action' || caught?.message === 'invalid address'
        ? 'That preview request was rejected.'
        : 'The simulation preview could not be loaded.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-5 rounded-xl border border-gray-700 p-4" role="region" aria-labelledby="kamino-preview-title">
      <h3 id="kamino-preview-title" className="text-sm font-semibold tracking-wide text-gray-300">Preview (simulation only)</h3>
      <p className="mt-2 text-sm text-gray-300">
        Builds a Kamino lend transaction on the server and simulates it. Nothing is signed or sent. Deposit, withdraw, borrow, and repay stay off.
      </p>
      {!lend ? (
        <p className="mt-3 text-sm text-gray-300">Select a lend reserve to preview a simulation.</p>
      ) : null}
      {lend && !address ? (
        <p className="mt-3 text-sm text-gray-300">Connect a wallet to preview a simulation for that address.</p>
      ) : null}
      {lend && address ? (
        <>
          <label className="mt-3 block text-sm text-gray-300" htmlFor="kamino-preview-action">
            Action to simulate
            <select
              id="kamino-preview-action"
              value={action}
              onChange={(event) => setAction(event.target.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
            >
              {ACTIONS.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label className="mt-3 block text-sm text-gray-300" htmlFor="kamino-preview-amount">
            Amount ({product.symbol})
            <input
              id="kamino-preview-amount"
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
            />
          </label>
          <button
            type="button"
            onClick={onPreview}
            disabled={pending || !sessionReady || !amount.trim()}
            className="mt-3 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy shadow-lg shadow-cyan/40 hover:bg-white disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-100 disabled:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
          >
            {pending ? 'Simulating…' : 'Preview (simulation only)'}
          </button>
        </>
      ) : null}
      {error ? <p className="mt-3 text-sm text-gray-300" role="alert">{error}</p> : null}
      {preview ? (
        <dl className="mt-4 grid grid-cols-1 gap-2 min-[431px]:grid-cols-2">
          <div>
            <dt className="text-xs text-gray-300">Result</dt>
            <dd className="text-sm text-gray-200">{preview.success ? 'Simulation succeeded' : 'Simulation failed'}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-300">Error</dt>
            <dd className="text-sm text-gray-200">{preview.error || 'None'}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-300">Compute units used</dt>
            <dd className="text-sm text-gray-200">{preview.unitsConsumed ?? 'unavailable'}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-300">Suggested compute-unit limit</dt>
            <dd className="text-sm text-gray-200">{preview.suggestedComputeUnitLimit ?? 'unavailable'}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-300">Priority fee estimate</dt>
            <dd className="text-sm text-gray-200">
              {preview.priorityFee
                ? `${preview.priorityFee.estimatedLamports} lamports`
                : 'unavailable'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-gray-300">Scope oracle</dt>
            <dd className="text-sm text-gray-200">
              {preview.scope?.feed
                ? `${preview.scope.fresh ? 'Fresh' : 'Not fresh'} · ${preview.scope.status}`
                : 'No Scope feed on this reserve'}
            </dd>
          </div>
        </dl>
      ) : null}
    </div>
  );
}
