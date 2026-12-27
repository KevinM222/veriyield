'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { formatUpdatedAt, shortenAddress } from '../_lib/format';
import { loadKaminoPositions } from '../_lib/kaminoClient';
import { glossaryText } from '../_lib/glossary';
import { SolanaInfoTip } from './SolanaInfoTip';
import { useSolanaSessionReady, useSolanaSessionUnavailable } from './SolanaProvider';

function Skeleton() {
  return (
    <div className="mt-3 space-y-2" aria-hidden="true">
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
    </div>
  );
}

function healthClass(health) {
  if (health === 'liquidatable') return 'border-red-400/50 bg-red-500/10 text-red-100';
  if (health === 'watch') return 'border-amber-400/50 bg-amber-500/10 text-amber-100';
  if (health === 'unknown') return 'border-gray-500 bg-gray-800 text-gray-200';
  return 'border-cyan/40 bg-cyan/10 text-cyan';
}

function PositionList({ title, rows, empty }) {
  return (
    <div className="mt-3">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400">{title}</h4>
      {rows.length ? (
        <ul className="mt-1">
          {rows.map((row) => (
            <li key={`${title}-${row.mint || row.symbol}-${row.amount}`} className="flex min-h-11 flex-wrap items-center justify-between gap-3 border-b border-gray-700/50 py-2">
              <span className="font-medium text-white">{row.symbol}</span>
              <span className="text-right">
                <span className="block font-mono text-sm text-gray-200">{row.amount} {row.symbol}</span>
                <span className="block text-xs text-gray-400">Value {row.usd || 'unavailable'}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-gray-300">{empty}</p>
      )}
    </div>
  );
}

export function SolanaKaminoPositions() {
  const [selectedAccount] = useSelectedWalletAccount();
  const sessionReady = useSolanaSessionReady();
  const sessionUnavailable = useSolanaSessionUnavailable();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const address = mounted ? selectedAccount?.address : undefined;
  const query = useQuery({
    queryKey: ['kamino-positions', address || ''],
    enabled: Boolean(address && sessionReady),
    queryFn: () => loadKaminoPositions(address),
    staleTime: 20_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const data = query.data;
  const loading = Boolean(address) && !sessionUnavailable && (!sessionReady || (!data && (query.isPending || query.isFetching) && !query.isRefetching));
  const failed = Boolean(address) && (sessionUnavailable || (query.isError && !data));
  const updatedLabel = formatUpdatedAt(data?.updatedAt);

  return (
    <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl" aria-labelledby="kamino-lend-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="kamino-lend-heading" className="text-lg text-cyan">Kamino Lend positions</h2>
        {address ? (
          <button
            type="button"
            onClick={() => query.refetch()}
            disabled={!sessionReady || query.isFetching}
            className="min-h-11 shrink-0 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white transition hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
          >
            {query.isFetching ? 'Refreshing…' : 'Refresh'}
          </button>
        ) : null}
      </div>
      <p className="text-sm text-gray-300">
        Read-only view of this wallet’s Kamino Lend obligation on the main market. Deposits, borrows, LTV, and health are informational. This page does not deposit, borrow, repay, or sign.
      </p>
      <p className="mt-1 flex flex-wrap items-start gap-x-3 text-xs text-gray-400">
        <span className="inline-flex items-center">Obligation<SolanaInfoTip term="Obligation" text={glossaryText('obligation')} /></span>
        <span className="inline-flex items-center">LTV<SolanaInfoTip term="LTV" text={glossaryText('ltv')} /></span>
      </p>
      <p role="status" aria-live="polite" className="mt-2 text-xs text-gray-400">
        {updatedLabel ? `Last updated ${updatedLabel}. ` : ''}
        {loading ? 'Loading Kamino Lend positions.' : ''}
      </p>
      {!address ? (
        <p className="mt-3 text-sm text-gray-300">Connect a wallet to see Kamino Lend positions.</p>
      ) : null}
      {loading ? <Skeleton /> : null}
      {failed ? (
        <div className="mt-4" role="alert">
          <p className="text-sm text-gray-300">{query.error?.message === 'busy, try again' ? 'Kamino Lend positions are busy. Try again.' : 'Kamino Lend positions could not be loaded.'}</p>
          <button
            type="button"
            onClick={() => query.refetch()}
            className="mt-3 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy shadow-lg shadow-cyan/40 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
          >
            Retry
          </button>
        </div>
      ) : null}
      {!loading && !failed && data?.positionState === 'empty' ? (
        <div className="mt-3 rounded-xl border border-gray-700 bg-gray-900/70 p-4">
          <p className="inline-flex flex-wrap items-center text-sm font-medium text-white">
            No Kamino Lend obligation
            <SolanaInfoTip term="Obligation" text={glossaryText('obligation')} />
          </p>
          <p className="mt-2 text-sm text-gray-300">
            This wallet has no standard, lending, multiply, or leverage Kamino Lend obligation on the main market in this read. Borrowing and depositing stay off.
          </p>
        </div>
      ) : null}
      {!loading && !failed && (data?.positionState === 'ready' || data?.positionState === 'degraded') ? (
        <div className="mt-3">
          {data.positionState === 'degraded' || data.partial ? (
            <p className="mb-3 text-sm text-gray-400" role="status">
              Some Kamino Lend figures are unavailable because a{' '}
              <span className="inline-flex items-center">reserve<SolanaInfoTip term="Reserve" text={glossaryText('reserve')} /></span>
              {' '}could not be read.
            </p>
          ) : null}
          <p className="mb-3 text-sm text-gray-400">
            This read checks standard, lending, multiply, and leverage{' '}
            <span className="inline-flex items-center">obligations<SolanaInfoTip term="Obligation" text={glossaryText('obligation')} /></span>
            {' '}on the main market.{' '}
            <span className="inline-flex items-center">Reserve<SolanaInfoTip term="Reserve" text={glossaryText('reserve')} /></span>
          </p>
          {(data.obligations || []).map((obligation) => (
            <article key={obligation.id} className="mt-3 rounded-xl border border-gray-700 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="font-mono text-sm text-gray-200" title={obligation.id}>{shortenAddress(obligation.id)}</p>
                <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${healthClass(obligation.health)}`}>
                  {obligation.healthLabel}
                </span>
              </div>
              <dl className="mt-3 grid grid-cols-1 gap-2 min-[431px]:grid-cols-2">
                <div>
                  <dt className="text-xs text-gray-300">Net value</dt>
                  <dd className="text-sm text-gray-200">{obligation.netValueUsd || 'unavailable'}</dd>
                </div>
                <div>
                  <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                    LTV
                    <SolanaInfoTip term="LTV" text={glossaryText('ltv')} />
                  </dt>
                  <dd className="text-sm text-gray-200">{obligation.ltv || 'unavailable'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-gray-300">Borrow limit</dt>
                  <dd className="text-sm text-gray-200">{obligation.borrowLimitUsd || 'unavailable'}</dd>
                </div>
                <div>
                  <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                    Liquidation LTV
                    <SolanaInfoTip term="Liquidation LTV" text={glossaryText('liquidationLtv')} />
                  </dt>
                  <dd className="text-sm text-gray-200">{obligation.liquidationLtv || 'unavailable'}</dd>
                </div>
              </dl>
              <PositionList title="Deposits" rows={obligation.deposits || []} empty="No deposits in this obligation." />
              <PositionList title="Borrows" rows={obligation.borrows || []} empty="No borrows in this obligation." />
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}
