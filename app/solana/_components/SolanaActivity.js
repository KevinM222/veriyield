'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { activityRowView } from '../_lib/activityView';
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

export function SolanaActivity() {
  const sessionReady = useSolanaSessionReady();
  const sessionUnavailable = useSolanaSessionUnavailable();
  const [selectedAccount] = useSelectedWalletAccount();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const address = mounted ? selectedAccount?.address : undefined;
  const query = useQuery({
    queryKey: ['solana-activity', address],
    enabled: Boolean(address && sessionReady),
    staleTime: 45_000,
    retry: 1,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const response = await fetch(`/api/solana-activity?address=${encodeURIComponent(address)}`, {
        credentials: 'same-origin',
        signal: AbortSignal.timeout(12_000),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.ok) throw new Error('unavailable');
      return body;
    },
  });

  const rows = (query.data?.rows || []).slice(0, 10).map(activityRowView).filter(Boolean);
  const loading = Boolean(address) && !sessionUnavailable && !query.data && (!sessionReady || query.isPending || query.isFetching);
  const failed = Boolean(address) && ((sessionUnavailable && !query.data) || (query.isError && !query.data));
  const stale = Boolean(query.data) && query.isError;
  const partial = Boolean(query.data?.partial);

  return (
    <section className="min-w-0 overflow-hidden bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl" aria-labelledby="activity-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="activity-heading" className="text-lg text-cyan">Recent activity</h2>
        {address ? (
          <button
            type="button"
            onClick={() => query.refetch()}
            disabled={!sessionReady || query.isFetching}
            className="min-h-11 shrink-0 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
          >
            {query.isFetching ? 'Refreshing…' : 'Retry'}
          </button>
        ) : null}
      </div>
      <p className="text-sm text-gray-300">The newest transactions for this wallet. Nothing is signed or sent.</p>
      {!address ? <p className="mt-3 text-sm text-gray-200">Connect a wallet to see recent activity.</p> : null}
      {loading ? <Skeleton /> : null}
      {loading ? <p className="sr-only">Loading activity.</p> : null}
      {failed ? (
        <div className="mt-4" role="alert">
          <p className="text-sm text-gray-300">Activity could not be loaded.</p>
        </div>
      ) : null}
      {stale ? <p className="mt-3 text-sm text-gray-300" role="status">Activity may be stale.</p> : null}
      {partial ? <p className="mt-3 text-sm text-gray-300" role="status">Some transactions could not be read.</p> : null}
      {address && !loading && !failed && rows.length === 0 ? (
        <p className="mt-3 text-sm text-gray-200">No recent activity.</p>
      ) : null}
      {rows.length ? (
        <ul className="mt-4 min-w-0">
          {rows.map((row) => (
            <li key={row.key} className="min-w-0 border-b border-gray-700/50 py-3">
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gray-800 text-xs font-semibold text-white" aria-hidden="true">{row.initials}</span>
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-white">{row.label}</p>
                  <p className="break-words text-sm text-gray-200">
                    {row.direction === 'in' ? 'In' : row.direction === 'out' ? 'Out' : 'Direction unavailable'}
                    {row.amount ? ` · ${row.amount}` : ''}
                    {row.symbol ? ` ${row.symbol}` : ''}
                  </p>
                  {row.name ? <p className="break-words text-xs text-gray-300">{row.name}</p> : null}
                  <p className="break-words text-xs text-gray-300">{row.time || 'Time unavailable'} · {row.signature}</p>
                  {row.href ? (
                    <a href={row.href} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-cyan focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan">
                      View on Solscan
                    </a>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
