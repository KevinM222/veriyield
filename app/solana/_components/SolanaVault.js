'use client';

import { useEffect, useRef, useState } from 'react';
import { useSelectedWalletAccount } from '@solana/react';
import { glossaryText } from '../_lib/glossary';
import { SolanaInfoTip } from './SolanaInfoTip';
import { useSolanaSessionReady } from './SolanaProvider';

function units(raw, decimals, label) {
  if (raw == null || raw === '') return '—';
  const value = BigInt(raw);
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const frac = (value % scale).toString().padStart(decimals, '0');
  return `${whole}.${frac} ${label}`;
}

function usdc(raw) {
  return units(raw, 6, 'USDC');
}

function shares(raw) {
  return units(raw, 9, 'shares');
}

export function SolanaVault() {
  const [account] = useSelectedWalletAccount();
  const sessionReady = useSolanaSessionReady();
  const [view, setView] = useState(null);
  const [action, setAction] = useState('deposit');
  const [amount, setAmount] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const wallet = account?.address || '';
  const previewRequest = useRef(0);
  const previewAbort = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setView(null);
    setPreview(null);
    setError('');
    setPending(false);
    previewRequest.current += 1;
    previewAbort.current?.abort();
    const query = wallet ? `?wallet=${encodeURIComponent(wallet)}` : '';
    fetch(`/api/solana-vault${query}`)
      .then((response) => response.json())
      .then((body) => {
        if (!cancelled) setView(body);
      })
      .catch(() => {
        if (!cancelled) setView({ ok: false });
      });
    return () => {
      cancelled = true;
    };
  }, [wallet]);

  function clearPreview() {
    previewRequest.current += 1;
    previewAbort.current?.abort();
    setPreview(null);
    setError('');
    setPending(false);
  }

  async function onPreview() {
    const requestId = previewRequest.current + 1;
    previewRequest.current = requestId;
    previewAbort.current?.abort();
    const controller = new AbortController();
    previewAbort.current = controller;
    setError('');
    setPreview(null);
    setPending(true);
    try {
      const response = await fetch('/api/solana-vault-simulate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ wallet, action, amount }),
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (requestId !== previewRequest.current) return;
      if (!response.ok || !body?.ok) {
        const server = typeof body?.error === 'string' ? body.error : '';
        setError(server === 'not deployed yet' ? 'Not deployed yet' : (server ? `Preview failed. ${server}` : 'Preview failed'));
        return;
      }
      setPreview(body.preview);
    } catch (caught) {
      if (controller.signal.aborted || requestId !== previewRequest.current) return;
      setError(caught?.message ? `Preview failed. ${caught.message}` : 'Preview failed');
    } finally {
      if (requestId === previewRequest.current) setPending(false);
    }
  }

  const amountLabel = action === 'redeem' ? 'Amount (shares)' : 'Amount (USDC)';
  const expectedLabel = preview?.action === 'redeem' ? usdc(preview.expected) : shares(preview?.expected);
  const boundLabel = preview?.action === 'redeem' ? usdc(preview.bound) : shares(preview?.bound);

  return (
    <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl">
      <h2 className="text-lg mb-3 text-cyan">USDC vault</h2>
      {!view ? <p className="text-sm text-gray-300">Loading vault…</p> : null}
      {view && view.ok === false ? <p className="text-sm text-gray-300">Unavailable</p> : null}
      {view && view.ok !== false && view.deployed === false ? (
        <p className="text-sm text-gray-300">Not deployed yet</p>
      ) : null}
      {view?.deployed ? (
        <dl className="grid grid-cols-1 gap-2 min-[431px]:grid-cols-2">
          <div>
            <dt className="flex items-center text-xs text-gray-300">Total assets<SolanaInfoTip term="Total assets" text={glossaryText('vaultAssets')} /></dt>
            <dd className="text-sm text-gray-200">{usdc(view.totalAssets)}</dd>
          </div>
          <div>
            <dt className="flex items-center text-xs text-gray-300">Idle / Kamino<SolanaInfoTip term="Idle" text={glossaryText('vaultIdle')} /></dt>
            <dd className="text-sm text-gray-200">{usdc(view.idle)} idle · {usdc(view.kamino)} Kamino</dd>
          </div>
          <div>
            <dt className="flex items-center text-xs text-gray-300">Share price<SolanaInfoTip term="Share price" text={glossaryText('sharePrice')} /></dt>
            <dd className="text-sm text-gray-200">{view.sharePrice}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-300">Your shares</dt>
            <dd className="text-sm text-gray-200">{wallet ? `${shares(view.userShares)} · ${usdc(view.userValue)}` : 'Connect a wallet'}</dd>
          </div>
          <div>
            <dt className="flex items-center text-xs text-gray-300">Deposit cap<SolanaInfoTip term="Deposit cap" text={glossaryText('depositCap')} /></dt>
            <dd className="text-sm text-gray-200">{usdc(view.capUsed)} / {usdc(view.depositCap)}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-300">Status</dt>
            <dd className="text-sm text-gray-200">{view.paused ? 'Paused' : 'Open'}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-300">Price source</dt>
            <dd className="text-sm text-gray-200">Unrefreshed reserve mark</dd>
          </div>
        </dl>
      ) : null}

      <div className="mt-5 rounded-xl border border-gray-700 p-4">
        <h3 className="text-sm font-semibold tracking-wide text-gray-300">Preview (simulation only)</h3>
        <p className="mt-2 text-sm text-gray-300">Nothing is signed or sent.</p>
        {view?.deployed && wallet ? (
          <>
            <label className="mt-3 block text-sm text-gray-300" htmlFor="vault-preview-action">
              Action
              <select
                id="vault-preview-action"
                value={action}
                onChange={(event) => {
                  setAction(event.target.value);
                  clearPreview();
                }}
                className="mt-1 min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white"
              >
                <option value="deposit">Deposit</option>
                <option value="withdraw">Withdraw</option>
                <option value="redeem">Redeem</option>
              </select>
            </label>
            <label className="mt-3 block text-sm text-gray-300" htmlFor="vault-preview-amount">
              {amountLabel}
              <input
                id="vault-preview-amount"
                inputMode="decimal"
                step={action === 'redeem' ? '0.000000001' : '0.000001'}
                placeholder={action === 'redeem' ? 'Shares, up to 9 decimals' : 'USDC, up to 6 decimals'}
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value);
                  clearPreview();
                }}
                className="mt-1 min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white"
              />
            </label>
            <button type="button" onClick={onPreview} disabled={!sessionReady || !amount.trim() || pending} className="mt-3 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy disabled:bg-slate-700 disabled:text-slate-100">
              Preview (simulation only)
            </button>
          </>
        ) : (
          <p className="mt-3 text-sm text-gray-300">{view?.ok === false ? 'Vault data is unavailable.' : view?.deployed ? 'Connect a wallet to preview.' : 'Preview waits until the vault is deployed.'}</p>
        )}
        {error ? <p className="mt-3 text-sm text-gray-300" role="alert">{error}</p> : null}
        {preview ? (
          <div className="mt-4">
            <h4 className="text-sm font-semibold text-gray-300">Pre-sign review</h4>
            <p className="mt-2 text-sm text-gray-300">
              {preview.action} {preview.amount} {preview.action === 'redeem' ? 'shares' : 'USDC'}. Expected {expectedLabel}. Bound {boundLabel}. Signing stays off.
            </p>
            <p className="mt-1 text-sm text-gray-300">{preview.success ? 'Simulation succeeded' : (preview.error || 'Simulation failed')}</p>
            <p className="mt-1 text-sm text-gray-300">{preview.paused ? 'Vault is paused' : 'Vault is open'}. Cap {usdc(preview.capUsed)} / {usdc(preview.depositCap)}.</p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
