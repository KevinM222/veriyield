'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import {
  activityClockOnAddressChange,
  activityCounts,
  activityRowView,
  filterActivityRows,
  formatRelativeTime,
  refreshCooldown,
} from '../_lib/activityView';
import { clearScheduledCopy, scheduleCopyReset } from '../_lib/copyReset';
import { clientReadKey, coalesceClientRead, clearClientReadsForAddress } from '../_lib/clientReads';
import { useSolanaPoll } from '../_lib/useSolanaPoll';
import { useSolanaSessionReady, useSolanaSessionUnavailable } from './SolanaProvider';

const FILTERS = [
  ['all', 'All'],
  ['sol', 'SOL'],
  ['token', 'Token'],
  ['failed', 'Failed'],
];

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
  const [filter, setFilter] = useState('all');
  const [openKey, setOpenKey] = useState('');
  const [copied, setCopied] = useState('');
  const [now, setNow] = useState(0);
  const lastActivityAt = useRef(0);
  const seenBalanceAt = useRef(0);
  const trackedAddress = useRef(undefined);
  const copyTimer = useRef(0);
  const refetchActivity = useRef(() => {});
  const queryClient = useQueryClient();

  useEffect(() => () => clearScheduledCopy(copyTimer.current, window.clearTimeout), []);

  useEffect(() => {
    setMounted(true);
    setNow(Date.now());
  }, []);

  const address = mounted ? selectedAccount?.address : undefined;
  useEffect(() => {
    const reset = activityClockOnAddressChange(trackedAddress.current, address);
    trackedAddress.current = address;
    if (!reset) return;
    seenBalanceAt.current = reset.seenBalanceAt;
    lastActivityAt.current = reset.lastActivityAt;
    setNow(Date.now());
  }, [address]);
  const query = useQuery({
    queryKey: ['solana-activity', address],
    enabled: Boolean(address && sessionReady),
    staleTime: 45_000,
    retry: 1,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      lastActivityAt.current = Date.now();
      setNow(Date.now());
      return coalesceClientRead(clientReadKey(['activity', address]), async () => {
        const response = await fetch(`/api/solana-activity?address=${encodeURIComponent(address)}`, {
          credentials: 'same-origin',
          signal: AbortSignal.timeout(12_000),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok || !body?.ok) throw new Error('unavailable');
        return body;
      });
    },
  });

  const cooldown = refreshCooldown(lastActivityAt.current, now);
  refetchActivity.current = () => {
    if (!refreshCooldown(lastActivityAt.current, Date.now()).ready) return;
    if (address) clearClientReadsForAddress(address);
    query.refetch();
  };
  useSolanaPoll(Boolean(address && sessionReady), () => refetchActivity.current(), { minGapMs: 45_000 });
  useEffect(() => {
    if (cooldown.ready) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [cooldown.ready]);

  useEffect(() => {
    if (!address) return undefined;
    return queryClient.getQueryCache().subscribe((event) => {
      const key = event?.query?.queryKey;
      if (!Array.isArray(key) || key[0] !== 'solana-balances' || key[1] !== address) return;
      if (event.type !== 'updated' || event.query.state.status !== 'success') return;
      const updatedAt = event.query.state.dataUpdatedAt;
      if (!updatedAt || updatedAt === seenBalanceAt.current) return;
      if (seenBalanceAt.current === 0) {
        seenBalanceAt.current = updatedAt;
        return;
      }
      seenBalanceAt.current = updatedAt;
      refetchActivity.current();
    });
  }, [address, queryClient]);

  const rows = (query.data?.rows || []).slice(0, 10).map(activityRowView).filter(Boolean);
  const visible = filterActivityRows(rows, filter);
  const counts = activityCounts(rows);
  const loading = Boolean(address) && !sessionUnavailable && !query.data && (!sessionReady || query.isPending || query.isFetching);
  const failed = Boolean(address) && ((sessionUnavailable && !query.data) || (query.isError && !query.data));
  const stale = Boolean(query.data) && query.isError;
  const partial = Boolean(query.data?.partial);
  const refreshLabel = query.isFetching
    ? 'Refreshing…'
    : cooldown.ready
      ? 'Refresh'
      : `Refresh in ${cooldown.secondsLeft}s`;

  async function copySignature(signature) {
    if (!signature || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(signature);
      setCopied(signature);
      copyTimer.current = scheduleCopyReset(
        copyTimer.current,
        window.clearTimeout,
        window.setTimeout,
        1500,
        () => setCopied((current) => (current === signature ? '' : current)),
      );
    } catch {
      setCopied('');
    }
  }

  return (
    <section className="min-w-0 overflow-hidden bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl" aria-labelledby="activity-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="activity-heading" className="text-lg text-cyan">Recent activity</h2>
        {address ? (
          <button
            type="button"
            onClick={() => query.refetch()}
            disabled={!sessionReady || query.isFetching || !cooldown.ready}
            aria-disabled={!sessionReady || query.isFetching || !cooldown.ready}
            className="min-h-11 shrink-0 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
          >
            {refreshLabel}
          </button>
        ) : null}
      </div>
      <p className="text-sm text-gray-300">The newest transactions for this wallet. Nothing is signed or sent.</p>
      {!address ? <p className="mt-3 text-sm text-gray-200">Connect a wallet to see recent activity.</p> : null}
      {address ? (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter activity">
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={`min-h-11 rounded-lg px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan ${filter === value ? 'bg-cyan text-navy' : 'border border-gray-600 bg-gray-800 text-white'}`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {loading ? <Skeleton /> : null}
      {loading ? <p className="sr-only">Loading activity.</p> : null}
      {failed ? (
        <div className="mt-4" role="alert">
          <p className="text-sm text-gray-300">Activity could not be loaded.</p>
        </div>
      ) : null}
      {stale ? <p className="mt-3 text-sm text-gray-300" role="status">Activity may be stale.</p> : null}
      {partial ? <p className="mt-3 text-sm text-gray-300" role="status">Some transactions could not be read.</p> : null}
      {rows.length ? (
        <p className="mt-3 text-sm text-gray-200">{counts.incoming} in · {counts.outgoing} out · {counts.failed} failed</p>
      ) : null}
      {address && !loading && !failed && rows.length === 0 ? (
        <p className="mt-3 text-sm text-gray-200">No recent activity.</p>
      ) : null}
      {address && !loading && !failed && rows.length > 0 && visible.length === 0 ? (
        <p className="mt-3 text-sm text-gray-200">No activity matches this filter.</p>
      ) : null}
      {visible.length ? (
        <ul className="mt-4 min-w-0">
          {visible.map((row) => {
            const when = row.timeMs == null ? 'Time pending' : formatRelativeTime(row.timeMs, now);
            const open = openKey === row.key;
            const detailId = `activity-detail-${row.key}`;
            return (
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
                    <p className="break-words text-xs text-gray-300">
                      <span title={row.absoluteTime || undefined}>{when}</span>
                      {' · '}
                      {row.signature}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-2">
                      <button
                        type="button"
                        aria-label={copied === row.tx ? 'Copied signature' : `Copy signature ${row.signature}`}
                        onClick={() => copySignature(row.tx)}
                        className="min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                      >
                        {copied === row.tx ? 'Copied' : 'Copy'}
                      </button>
                      {row.href ? (
                        <a href={row.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm font-semibold text-cyan focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan">
                          View on Solscan
                        </a>
                      ) : null}
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={detailId}
                        onClick={() => setOpenKey(open ? '' : row.key)}
                        className="min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                      >
                        {open ? 'Hide details' : 'Details'}
                      </button>
                    </div>
                    {open ? (
                      <div id={detailId} className="mt-2 min-w-0">
                        <p className="break-words text-sm text-gray-200">Memo {row.memo || 'No memo'}</p>
                        <p className="mt-1 break-all text-xs text-gray-300">{row.tx || 'Signature unavailable'}</p>
                        <p className="mt-1 text-xs text-gray-300">{row.absoluteTime || 'Time pending'}</p>
                      </div>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
