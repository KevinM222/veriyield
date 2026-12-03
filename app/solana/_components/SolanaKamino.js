'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { formatUpdatedAt } from '../_lib/format';

async function loadKamino(address) {
  const query = address ? `?wallet=${encodeURIComponent(address)}` : '';
  const response = await fetch(`/api/kamino${query}`, {
    credentials: 'same-origin',
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) throw new Error('unavailable');
  return body;
}

function Skeleton() {
  return (
    <div className="mt-3 space-y-2" aria-hidden="true">
      <div className="h-11 animate-pulse rounded-lg bg-gray-800" />
      <div className="h-11 animate-pulse rounded-lg bg-gray-800" />
      <div className="h-11 animate-pulse rounded-lg bg-gray-800" />
    </div>
  );
}

function ProductRow({ product }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-b border-gray-700/50 py-2">
      <div className="min-w-0">
        <p className="font-medium text-white">{product.name}</p>
        <p className="truncate text-xs text-gray-400">{product.tokenName} · {product.kind}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className="font-mono text-sm text-gray-200">{product.supplyApy || 'Rate unavailable'}</p>
        <p className="text-xs text-gray-400">{product.tvlUsd ? `${product.tvlUsd} TVL` : 'TVL unavailable'}</p>
      </div>
    </div>
  );
}

function PositionRow({ position }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 border-b border-gray-700/50 py-2">
      <div className="min-w-0">
        <p className="font-medium text-white">{position.name}</p>
        <p className="text-xs text-gray-400">{position.kind}</p>
      </div>
      <div className="min-w-0 text-right">
        <p className="font-mono text-sm text-gray-200">{position.deposited} {position.symbol}</p>
        <p className="text-xs text-gray-400">Value {position.valueUsd || 'unavailable'}</p>
        <p className="text-xs text-gray-400">Earned {position.earnedUsd || 'unavailable'}</p>
      </div>
    </div>
  );
}

export function SolanaKamino() {
  const [selectedAccount] = useSelectedWalletAccount();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  const address = mounted ? selectedAccount?.address : undefined;
  const query = useQuery({
    queryKey: ['kamino', address || 'public'],
    queryFn: () => loadKamino(address),
    staleTime: 20_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const data = query.data;
  const updatedLabel = formatUpdatedAt(data?.updatedAt);
  const loading = !data && (query.isPending || query.isFetching) && !query.isRefetching;
  const failed = query.isError && !data;

  return (
    <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg text-cyan">Yield (Kamino)</h2>
        <button
          type="button"
          onClick={() => query.refetch()}
          disabled={query.isFetching}
          className="min-h-11 shrink-0 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white transition hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {query.isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <p className="text-sm text-gray-300">
        Supply rates are informational, variable, and not guaranteed. This page does not deposit, withdraw, or sign.
      </p>
      {updatedLabel ? <p className="mt-2 text-xs text-gray-400">Last updated {updatedLabel}</p> : null}
      {loading ? <Skeleton /> : null}
      {failed ? (
        <div className="mt-4">
          <p className="text-sm text-gray-300">Kamino rates could not be loaded.</p>
          <button
            type="button"
            onClick={() => query.refetch()}
            className="mt-3 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy shadow-lg shadow-cyan/40 transition hover:bg-white"
          >
            Retry
          </button>
        </div>
      ) : null}
      {!loading && !failed && data ? (
        <>
          {data.partial ? (
            <p className="mt-3 text-sm text-gray-400">Some Kamino figures are unavailable.</p>
          ) : null}
          <h3 className="mt-4 text-sm font-semibold uppercase tracking-wide text-gray-400">Lend and earn</h3>
          {data.products?.length ? (
            <div className="mt-2">
              {data.products.map((product) => <ProductRow key={`${product.kind}:${product.id}`} product={product} />)}
            </div>
          ) : (
            <p className="mt-2 text-sm text-gray-300">No listed Kamino rates for the hand-checked tokens right now.</p>
          )}
          <p className="mt-3 text-xs text-gray-400">
            Hand-checked tokens only: USDC, USDT, PYUSD, USD1, JitoSOL, mSOL, and JUP. Other Kamino markets stay hidden. The largest earn vault for each token is shown when its TVL is material.
          </p>
          <h3 className="mt-5 text-sm font-semibold uppercase tracking-wide text-gray-400">Your position</h3>
          {data.positionState === 'disconnected' ? (
            <p className="mt-2 text-sm text-gray-300">Connect a wallet to see a Kamino position.</p>
          ) : null}
          {data.positionState === 'unavailable' ? (
            <p className="mt-2 text-sm text-gray-300">Kamino positions could not be loaded.</p>
          ) : null}
          {data.positionState === 'empty' ? (
            <div className="mt-3 rounded-xl border border-gray-700 bg-gray-900/70 p-4">
              <p className="text-sm font-medium text-white">No Kamino position yet</p>
              <p className="mt-2 text-sm text-gray-300">
                This wallet has no Kamino lend deposit or earn-vault balance in this read. Deposit stays off on this page.
              </p>
            </div>
          ) : null}
          {data.positionState === 'ready' ? (
            <div className="mt-2">
              {data.positions.map((position) => <PositionRow key={position.id} position={position} />)}
              {data.earnInterestUsd ? (
                <p className="mt-3 text-sm text-gray-300">Interest earned across earn vaults: {data.earnInterestUsd}</p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
