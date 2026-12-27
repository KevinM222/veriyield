'use client';

import { useEffect, useRef, useState } from 'react';
import { useSelectedWalletAccount } from '@solana/react';
import { previewKaminoAction } from '../_lib/kaminoTxPlan';
import { shouldApplyPreviewResult } from '../_lib/kaminoPreviewState';
import { recordedWalletCapabilities } from '../_lib/walletCapabilities';
import { chooseSignPath } from '../_lib/txSignPath';
import { glossaryText } from '../_lib/glossary';
import { SolanaInfoTip } from './SolanaInfoTip';
import { useSolanaSessionReady } from './SolanaProvider';

const ACTIONS = [
  ['deposit', 'Deposit'],
  ['withdraw', 'Withdraw'],
  ['borrow', 'Borrow'],
  ['repay', 'Repay'],
];

function formatDelta(change) {
  const sign = change.delta > 0 ? '+' : '';
  if (change.kind === 'sol') return `${sign}${change.delta} lamports`;
  return `${sign}${change.delta} of ${change.mint || 'token'}`;
}

export function SolanaKaminoPreview({ product }) {
  const [selectedAccount, , wallets] = useSelectedWalletAccount();
  const sessionReady = useSolanaSessionReady();
  const [action, setAction] = useState('deposit');
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const requestIdRef = useRef(0);
  const abortRef = useRef(null);
  const currentRef = useRef(null);

  const address = selectedAccount?.address;
  const lend = product?.kind === 'Lend';
  const currentRequest = {
    reserve: product?.id || '',
    wallet: address || '',
    action,
    amount,
  };
  currentRef.current = currentRequest;

  function clearPreview() {
    requestIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setPending(false);
    setPreview(null);
    setError('');
  }

  useEffect(() => {
    clearPreview();
    return () => {
      requestIdRef.current += 1;
      abortRef.current?.abort();
    };
  }, [action, amount, address, product?.id]);

  async function onPreview() {
    if (!address || !lend || pending) return;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const request = { ...currentRequest };
    setPending(true);
    setError('');
    setPreview(null);
    try {
      const result = await previewKaminoAction({
        wallet: address,
        action,
        reserve: product.id,
        amount,
        signal: controller.signal,
      });
      if (!shouldApplyPreviewResult({
        requestId,
        activeRequestId: requestIdRef.current,
        request,
        current: currentRef.current,
      })) return;
      setPreview(result);
    } catch (caught) {
      if (caught?.name === 'AbortError') return;
      if (!shouldApplyPreviewResult({
        requestId,
        activeRequestId: requestIdRef.current,
        request,
        current: currentRef.current,
      })) return;
      setError(caught?.message === 'busy, try again'
        ? 'The preview is busy. Try again.'
        : caught?.message === 'reserve not allowed' || caught?.message === 'invalid amount' || caught?.message === 'invalid action' || caught?.message === 'invalid address'
          ? 'That preview request was rejected.'
          : 'Preview failed.');
    } finally {
      if (requestId === requestIdRef.current) setPending(false);
    }
  }

  const review = preview?.review;
  const wallet = address
    ? wallets.find((item) => item.accounts?.some((entry) => entry.address === address))
    : null;
  const capabilities = wallet?.name ? recordedWalletCapabilities(wallet.name) : null;
  const signPath = capabilities ? chooseSignPath(capabilities, review?.version ?? 0) : null;

  return (
    <div className="mt-5 rounded-xl border border-gray-700 p-4" role="region" aria-labelledby="kamino-preview-title">
      <h3 id="kamino-preview-title" className="text-sm font-semibold tracking-wide text-gray-300">Preview (simulation only)</h3>
      <p className="mt-2 text-sm text-gray-300">
        Preview (simulation only). Nothing is signed or sent.
      </p>
      {!lend ? (
        <p className="mt-3 text-sm text-gray-300">Select a lend product.</p>
      ) : null}
      {lend && !address ? (
        <p className="mt-3 text-sm text-gray-300">Connect a wallet to preview.</p>
      ) : null}
      {lend && address ? (
        <>
          <label className="mt-3 block text-sm text-gray-300" htmlFor="kamino-preview-action">
            Action to simulate
            <select
              id="kamino-preview-action"
              value={action}
              disabled={pending}
              onChange={(event) => setAction(event.target.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan disabled:cursor-not-allowed disabled:opacity-60"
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
              disabled={pending}
              onChange={(event) => setAmount(event.target.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan disabled:cursor-not-allowed disabled:opacity-60"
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
        <div className="mt-4" role="region" aria-labelledby="kamino-review-title">
          <h4 id="kamino-review-title" className="text-sm font-semibold tracking-wide text-gray-300">Pre-sign review</h4>
          <p className="mt-2 text-sm text-gray-300">
            {review?.summary || `${preview.action} ${preview.amount} ${preview.symbol}`}. Signing stays off.
          </p>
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
              <dt className="text-xs text-gray-300">Wallet send path</dt>
              <dd className="text-sm text-gray-200">
                {signPath?.ok ? signPath.path : "Wallet can't sign."}
              </dd>
            </div>
          </dl>
          <details className="mt-3 rounded-lg border border-gray-700 px-3 py-2">
            <summary className="min-h-11 cursor-pointer text-sm font-semibold text-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan">Details</summary>
            <dl className="mt-2 grid grid-cols-1 gap-2 min-[431px]:grid-cols-2">
              <div>
                <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                  Compute units used
                  <SolanaInfoTip term="Compute units" text={glossaryText('computeUnits')} />
                </dt>
                <dd className="text-sm text-gray-200">{preview.unitsConsumed ?? 'unavailable'}</dd>
              </div>
              <div>
                <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                  Suggested compute-unit limit
                  <SolanaInfoTip term="Compute-unit limit" text={glossaryText('computeUnitLimit')} />
                </dt>
                <dd className="text-sm text-gray-200">{preview.suggestedComputeUnitLimit ?? 'unavailable'}</dd>
              </div>
              <div>
                <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                  Priority fee estimate
                  <SolanaInfoTip term="Priority fee" text={glossaryText('priorityFee')} />
                </dt>
                <dd className="inline-flex flex-wrap items-center text-sm text-gray-200">
                  {preview.priorityFee
                    ? `${preview.priorityFee.estimatedLamports} lamports`
                    : 'unavailable'}
                  {preview.priorityFee ? <SolanaInfoTip term="Lamports" text={glossaryText('lamports')} /> : null}
                </dd>
              </div>
              <div>
                <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                  Simulated fee
                  <SolanaInfoTip term="Simulated fee" text={glossaryText('simulatedFee')} />
                </dt>
                <dd className="inline-flex flex-wrap items-center text-sm text-gray-200">
                  {review?.feeLamports != null ? `${review.feeLamports} lamports` : 'unavailable'}
                  {review?.feeLamports != null ? <SolanaInfoTip term="Lamports" text={glossaryText('lamports')} /> : null}
                </dd>
              </div>
              <div>
                <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                  Message version
                  <SolanaInfoTip term="Message version" text={glossaryText('messageVersion')} />
                </dt>
                <dd className="text-sm text-gray-200">{review?.version ?? 0}</dd>
              </div>
              <div>
                <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                  Last valid block height
                  <SolanaInfoTip term="Last valid block height" text={glossaryText('lastValidBlockHeight')} />
                </dt>
                <dd className="text-sm text-gray-200">{review?.lastValidBlockHeight || 'unavailable'}</dd>
              </div>
              <div>
                <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                  Scope oracle
                  <SolanaInfoTip term="Scope oracle" text={glossaryText('scopeOracle')} />
                </dt>
                <dd className="text-sm text-gray-200">
                  {preview.scope?.feed
                    ? `${preview.scope.fresh ? 'Fresh' : 'Not fresh'} · ${preview.scope.status}`
                    : 'No Scope feed.'}
                </dd>
              </div>
            </dl>
          </details>
          <div className="mt-3">
            <p className="text-xs text-gray-300">Instructions</p>
            {preview.instructions?.length ? (
              <ul className="mt-1 space-y-1">
                {preview.instructions.map((label, index) => (
                  <li key={`${label}-${index}`} className="text-sm text-gray-200">{label}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-sm text-gray-200">No instructions.</p>
            )}
          </div>
          <div className="mt-3">
            <p className="text-xs text-gray-300">Simulated balance changes</p>
            {review?.balanceChanges?.length ? (
              <ul className="mt-1 space-y-1">
                {review.balanceChanges.map((change, index) => (
                  <li key={`${change.kind}-${change.mint || change.index}-${index}`} className="text-sm text-gray-200">
                    {formatDelta(change)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-sm text-gray-200">No balance change.</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
