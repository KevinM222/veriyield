'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { formatUpdatedAt } from '../_lib/format';
import { isStale, viewProducts } from '../_lib/kaminoPlan';
import { compareNote, toggleCompare } from '../_lib/goalPlan';
import { SolanaDepositPlan } from './SolanaDepositPlan';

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
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
    </div>
  );
}

const controlClass = 'min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-3 text-base text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan';

export function SolanaKamino() {
  const [selectedAccount] = useSelectedWalletAccount();
  const [mounted, setMounted] = useState(false);
  const [kind, setKind] = useState('all');
  const [symbol, setSymbol] = useState('all');
  const [sort, setSort] = useState('apy');
  const [selectedId, setSelectedId] = useState('');
  const [compareIds, setCompareIds] = useState([]);
  const [now, setNow] = useState(0);

  useEffect(() => {
    setMounted(true);
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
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
  const stale = isStale(data?.updatedAt, now);
  const loading = !data && (query.isPending || query.isFetching) && !query.isRefetching;
  const failed = query.isError && !data;
  const products = useMemo(
    () => viewProducts(data?.products, { kind, symbol, sort }),
    [data?.products, kind, symbol, sort],
  );
  const symbols = useMemo(() => {
    const seen = [];
    for (const product of data?.products || []) {
      if (product?.symbol && !seen.includes(product.symbol)) seen.push(product.symbol);
    }
    return seen;
  }, [data?.products]);
  const selected = (data?.products || []).find((product) => `${product.kind}:${product.id}` === selectedId) || null;
  const compared = compareIds
    .map((key) => (data?.products || []).find((product) => `${product.kind}:${product.id}` === key))
    .filter(Boolean);

  return (
    <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl" aria-labelledby="kamino-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="kamino-heading" className="text-lg text-cyan">Yield (Kamino)</h2>
        <button
          type="button"
          onClick={() => query.refetch()}
          disabled={query.isFetching}
          className="min-h-11 shrink-0 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white transition hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
        >
          {query.isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <p className="text-sm text-gray-300">
        Supply rates are informational, variable, and not guaranteed. Lending and vault rates move with utilization. This is not financial advice, and this page does not deposit, withdraw, or sign.
      </p>
      <p role="status" aria-live="polite" className="mt-2 text-xs text-gray-400">
        {updatedLabel ? `Last updated ${updatedLabel}. ` : ''}
        {stale ? 'Rates may be stale. Refresh to read them again.' : ''}
        {loading ? 'Loading Kamino rates.' : ''}
      </p>
      {loading ? <Skeleton /> : null}
      {failed ? (
        <div className="mt-4" role="alert">
          <p className="text-sm text-gray-300">Kamino rates could not be loaded.</p>
          <button
            type="button"
            onClick={() => query.refetch()}
            className="mt-3 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy shadow-lg shadow-cyan/40 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
          >
            Retry
          </button>
        </div>
      ) : null}
      {!loading && !failed && data ? (
        <>
          {data.partial ? (
            <p className="mt-3 text-sm text-gray-400" role="status">Some Kamino figures are unavailable.</p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Filter by lend or earn">
            {[['all', 'All'], ['Lend', 'Lend'], ['Earn', 'Earn']].map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={kind === value}
                onClick={() => setKind(value)}
                className={`min-h-11 rounded-lg px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan ${kind === value ? 'bg-cyan text-navy' : 'border border-gray-600 bg-gray-800 text-white'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <label className="min-w-0 flex-1 text-xs text-gray-400">
              Token
              <select aria-label="Filter by token" value={symbol} onChange={(event) => setSymbol(event.target.value)} className={`${controlClass} mt-1 w-full`}>
                <option value="all">All tokens</option>
                {symbols.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className="min-w-0 flex-1 text-xs text-gray-400">
              Sort
              <select aria-label="Sort products" value={sort} onChange={(event) => setSort(event.target.value)} className={`${controlClass} mt-1 w-full`}>
                <option value="apy">Highest APY</option>
                <option value="tvl">Highest TVL</option>
                <option value="token">Token</option>
              </select>
            </label>
          </div>
          <h3 className="mt-4 text-sm font-semibold uppercase tracking-wide text-gray-400">Lend and earn</h3>
          {products.length ? (
            <div className="mt-2">
              {products.map((product) => {
                const key = `${product.kind}:${product.id}`;
                const pressed = key === selectedId;
                const comparedOn = compareIds.includes(key);
                return (
                  <div key={key} className="flex items-stretch gap-2 border-b border-gray-700/50">
                    <button
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => setSelectedId(key)}
                      className={`flex min-h-11 min-w-0 flex-1 items-center justify-between gap-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan ${pressed ? 'bg-cyan/10' : ''}`}
                    >
                      <span className="min-w-0">
                        <span className="block font-medium text-white">{product.name}</span>
                        <span className="block truncate text-xs text-gray-300">{product.tokenName} · {product.kind}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-mono text-sm text-gray-200">{product.supplyApy || 'Rate unavailable'}</span>
                        <span className="block text-xs text-gray-300">{product.tvlUsd ? `${product.tvlUsd} TVL` : 'TVL unavailable'}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={comparedOn}
                      aria-label={`Compare ${product.name}`}
                      disabled={!comparedOn && compareIds.length >= 3}
                      onClick={() => setCompareIds((current) => toggleCompare(current, key))}
                      className="min-h-11 shrink-0 rounded-lg border border-gray-600 px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {comparedOn ? 'Added' : 'Compare'}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 text-sm text-gray-300">No products match this filter.</p>
          )}
          <p className="mt-3 text-xs text-gray-400">
            Hand-checked tokens only: USDC, USDT, PYUSD, USD1, JitoSOL, mSOL, and JUP. Other Kamino markets stay hidden. The largest earn vault for each token is shown when its TVL is material.
          </p>
          <div className="mt-4" role="region" aria-labelledby="kamino-compare-title">
            <h3 id="kamino-compare-title" className="text-sm font-semibold uppercase tracking-wide text-gray-300">Compare</h3>
            <p className="mt-1 text-xs text-gray-300">Choose 2 or 3 products. Rates are variable and delayed. This is not a quote.</p>
            {compared.length < 2 ? (
              <p className="mt-2 text-sm text-gray-300">Add at least two products to compare them.</p>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-3 min-[431px]:grid-cols-3">
                {compared.map((product) => (
                  <article key={`${product.kind}:${product.id}`} className="min-w-0 rounded-xl border border-gray-700 p-4">
                    <h4 className="font-semibold text-white">{product.name}</h4>
                    <p className="mt-2 text-sm text-gray-200">Token {product.symbol}</p>
                    <p className="text-sm text-gray-200">Type {product.kind === 'Earn' ? 'Earn' : 'Lend'}</p>
                    <p className="text-sm text-gray-200">APY {product.supplyApy || 'unavailable'}</p>
                    <p className="text-sm text-gray-200">TVL {product.tvlUsd || 'unavailable'}</p>
                    <p className="text-sm text-gray-200">{stale ? 'Data may be stale' : 'Data is fresh'}</p>
                    <p className="mt-2 text-xs text-gray-300">{compareNote(product.kind)}</p>
                  </article>
                ))}
              </div>
            )}
          </div>
          <SolanaDepositPlan product={selected} positions={data.positions} kaminoUpdatedAt={data.updatedAt} />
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
                This wallet has no Kamino lend deposit or earn-vault balance in this read. Sending a deposit stays off.
              </p>
            </div>
          ) : null}
          {data.positionState === 'ready' ? (
            <div className="mt-2">
              {(data.positions || []).map((position) => (
                <div key={position.id} className="flex min-h-11 flex-wrap items-center justify-between gap-3 border-b border-gray-700/50 py-2">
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
              ))}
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
