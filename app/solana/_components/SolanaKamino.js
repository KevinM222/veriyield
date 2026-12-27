'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { formatUpdatedAt } from '../_lib/format';
import { isStale } from '../_lib/kaminoPlan';
import { compareNote } from '../_lib/goalPlan';
import {
  compareColumns,
  listProducts,
  loadCompare,
  retainCompare,
  saveCompare,
  toggleComparePick,
} from '../_lib/kaminoCompare';
import { WITHDRAWAL_NOTE, detailLines } from '../_lib/kaminoDetails';
import {
  acknowledgeWatch,
  emptyWatch,
  formatChangeSummary,
  formatRateChange,
  loadWatch,
  MAX_WATCH,
  planWatchVisit,
  saveWatch,
  toggleWatch,
} from '../_lib/watchlist';
import { loadKamino } from '../_lib/kaminoClient';
import { glossaryText } from '../_lib/glossary';
import { SolanaDepositPlan } from './SolanaDepositPlan';
import { SolanaInfoTip } from './SolanaInfoTip';
import { SolanaKaminoPreview } from './SolanaKaminoPreview';

function tipForLabel(label) {
  if (label === 'APY' || label === 'Supply APY') return { term: label, text: glossaryText(label === 'APY' ? 'apy' : 'supplyApy') };
  if (label === 'TVL') return { term: 'TVL', text: glossaryText('tvl') };
  if (label === 'Max LTV') return { term: 'LTV', text: glossaryText('ltv') };
  if (label === 'Reserve') return { term: 'Reserve', text: glossaryText('reserve') };
  return null;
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
  const [compareIds, setCompareIds] = useState(null);
  const [detailId, setDetailId] = useState('');
  const [watch, setWatch] = useState(emptyWatch);
  const [visit, setVisit] = useState(null);
  const [now, setNow] = useState(0);
  const visitStarted = useRef(false);

  useEffect(() => {
    setMounted(true);
    setNow(Date.now());
    setWatch(loadWatch(window.localStorage));
    setCompareIds(loadCompare(window.localStorage));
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
  useEffect(() => {
    if (visitStarted.current || !data?.products?.length) return;
    visitStarted.current = true;
    const loaded = loadWatch(window.localStorage);
    const plan = planWatchVisit(loaded, data.products, Date.now());
    setVisit(plan);
    setWatch(plan.next);
    saveWatch(window.localStorage, plan.next);
  }, [data?.products]);
  useEffect(() => {
    if (!Array.isArray(compareIds) || !data?.products?.length) return;
    const next = retainCompare(compareIds, data.products);
    if (next.join('|') === compareIds.join('|')) return;
    saveCompare(window.localStorage, next);
    setCompareIds(next);
  }, [compareIds, data?.products]);
  const updatedLabel = formatUpdatedAt(data?.updatedAt);
  const stale = isStale(data?.updatedAt, now);
  const loading = !data && (query.isPending || query.isFetching) && !query.isRefetching;
  const failed = query.isError && !data;
  const products = useMemo(() => {
    const rows = listProducts(data?.products, { kind: kind === 'watching' ? 'all' : kind, symbol, sort });
    if (kind !== 'watching') return rows;
    const wanted = new Set(watch.ids);
    return rows.filter((product) => wanted.has(product.id));
  }, [data?.products, kind, symbol, sort, watch.ids]);
  const symbols = useMemo(() => {
    const seen = [];
    for (const product of data?.products || []) {
      if (product?.symbol && !seen.includes(product.symbol)) seen.push(product.symbol);
    }
    return seen;
  }, [data?.products]);
  const selected = (data?.products || []).find((product) => `${product.kind}:${product.id}` === selectedId) || null;
  const picks = Array.isArray(compareIds) ? compareIds : [];
  const compared = picks
    .map((key) => (data?.products || []).find((product) => `${product.kind}:${product.id}` === key))
    .filter(Boolean);

  function onCompare(key) {
    setCompareIds((current) => {
      const next = toggleComparePick(current || [], key);
      saveCompare(window.localStorage, next);
      return next;
    });
  }
  const watched = watch.ids
    .map((id) => (data?.products || []).find((product) => product.id === id))
    .filter(Boolean);
  const changeById = new Map((visit?.changes || []).map((change) => [change.id, change]));

  function onStar(product) {
    setWatch((current) => {
      const next = toggleWatch(current, product.id, product.supplyApyDecimal, Date.now());
      saveWatch(window.localStorage, next);
      return next;
    });
  }

  function dismissChanges() {
    const next = acknowledgeWatch(loadWatch(window.localStorage), data?.products, Date.now());
    saveWatch(window.localStorage, next);
    setWatch(next);
    setVisit((current) => (current ? { ...current, showSummary: false } : current));
  }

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
        Rates are variable, not guaranteed. Read-only: nothing is signed or sent.
      </p>
      <p role="status" aria-live="polite" className="mt-2 text-xs text-gray-400">
        {updatedLabel ? `Last updated ${updatedLabel}. ` : ''}
        {stale ? 'Rates may be stale. Refresh.' : ''}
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
          {visit?.showSummary ? (
            <div className="mt-4 rounded-xl border border-gray-700 p-4" role="status">
              <p className="text-sm text-gray-200">{formatChangeSummary(visit.moves)}</p>
              <button
                type="button"
                onClick={dismissChanges}
                className="mt-3 min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
              >
                Dismiss
              </button>
            </div>
          ) : null}
          <div className="mt-4" role="region" aria-labelledby="kamino-watch-title">
            <h3 id="kamino-watch-title" className="text-sm font-semibold uppercase tracking-wide text-gray-300">Watchlist</h3>
            {watched.length ? (
              <ul className="mt-2 flex flex-wrap gap-2">
                {watched.map((product) => (
                  <li key={product.id} className="min-h-11 max-w-full rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-200">
                    {product.name}
                    <span className="ml-2 font-mono text-gray-300">{product.supplyApy || 'Rate unavailable'}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-gray-300">No watched products. Tap ☆ to watch.</p>
            )}
          </div>
          <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Filter products">
            {[['all', 'All'], ['Lend', 'Lend'], ['Earn', 'Earn'], ['watching', 'Watching']].map(([value, label]) => (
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
                <option value="name">Name</option>
              </select>
            </label>
          </div>
          <h3 className="mt-4 text-sm font-semibold uppercase tracking-wide text-gray-400">Lend and earn</h3>
          <p className="mt-1 flex flex-wrap items-start gap-x-3 text-xs text-gray-400">
            <span className="inline-flex items-center">APY<SolanaInfoTip term="APY" text={glossaryText('apy')} /></span>
            <span className="inline-flex items-center">TVL<SolanaInfoTip term="TVL" text={glossaryText('tvl')} /></span>
          </p>
          {products.length ? (
            <div className="mt-2">
              {products.map((product) => {
                const key = `${product.kind}:${product.id}`;
                const pressed = key === selectedId;
                const comparedOn = picks.includes(key);
                const watchedOn = watch.ids.includes(product.id);
                const changeText = watchedOn ? formatRateChange(changeById.get(product.id), now) : '';
                const detailsOpen = detailId === key;
                const detailPanelId = `kamino-details-${product.kind}-${product.id}`;
                return (
                  <div key={key} className="border-b border-gray-700/50">
                  <div className="flex items-stretch gap-2">
                    <button
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => setSelectedId(key)}
                      className={`flex min-h-11 min-w-0 flex-1 items-center justify-between gap-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan ${pressed ? 'bg-cyan/10' : ''}`}
                    >
                      <span className="min-w-0">
                        <span className="block font-medium text-white">{product.name}</span>
                        <span className="block truncate text-xs text-gray-300">{product.tokenName} · {product.kind}</span>
                        {changeText ? <span className="mt-1 block text-xs text-gray-300">{changeText}</span> : null}
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-mono text-sm text-gray-200">{product.supplyApy || 'Rate unavailable'}</span>
                        <span className="block text-xs text-gray-300">{product.tvlUsd ? `${product.tvlUsd} TVL` : 'TVL unavailable'}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={watchedOn}
                      aria-label={watchedOn ? `Remove ${product.name} from watchlist` : `Add ${product.name} to watchlist`}
                      disabled={!watchedOn && watch.ids.length >= MAX_WATCH}
                      onClick={() => onStar(product)}
                      className="min-h-11 min-w-11 shrink-0 rounded-lg border border-gray-600 px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {watchedOn ? '★' : '☆'}
                    </button>
                    <button
                      type="button"
                      aria-pressed={comparedOn}
                      aria-label={`Compare ${product.name}`}
                      disabled={!comparedOn && picks.length >= 3}
                      onClick={() => onCompare(key)}
                      className="min-h-11 shrink-0 rounded-lg border border-gray-600 px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {comparedOn ? 'Added' : 'Compare'}
                    </button>
                  </div>
                  <button
                    type="button"
                    aria-expanded={detailsOpen}
                    aria-controls={detailPanelId}
                    onClick={() => setDetailId(detailsOpen ? '' : key)}
                    className="min-h-11 w-full text-left text-sm font-semibold text-cyan focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                  >
                    {detailsOpen ? 'Hide details' : 'Details'}
                  </button>
                  {detailsOpen ? (
                    <div id={detailPanelId} className="mb-3 min-w-0">
                      <dl className="grid grid-cols-1 gap-2 min-[431px]:grid-cols-2">
                        {detailLines(product.details).map((line) => (
                          <div key={line.key} className="min-w-0">
                            <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                              {line.label}
                              {tipForLabel(line.label) ? <SolanaInfoTip term={tipForLabel(line.label).term} text={tipForLabel(line.label).text} /> : null}
                            </dt>
                            <dd className="text-sm text-gray-200">{line.value || '—'}</dd>
                          </div>
                        ))}
                      </dl>
                      <p className="mt-3 text-sm text-gray-200">{WITHDRAWAL_NOTE}</p>
                    </div>
                  ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 text-sm text-gray-300">
              {kind === 'watching' && !watch.ids.length
                ? 'No watched products. Tap ☆ to watch.'
                : 'No products match this filter.'}
            </p>
          )}
          <p className="mt-3 text-xs text-gray-400">
            Tokens shown: USDC, USDT, PYUSD, USD1, JitoSOL, mSOL, JUP.
          </p>
          <div className="mt-4" role="region" aria-labelledby="kamino-compare-title">
            <h3 id="kamino-compare-title" className="text-sm font-semibold uppercase tracking-wide text-gray-300">Compare</h3>
            <p className="mt-1 text-xs text-gray-300">Up to 3 products. Delayed rates, not a quote.</p>
            {compared.length < 2 ? (
              <p className="mt-2 text-sm text-gray-300">Add two products to compare.</p>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-3 min-[431px]:grid-cols-3">
                {compared.map((product) => (
                  <article key={`${product.kind}:${product.id}`} className="min-w-0 rounded-xl border border-gray-700 p-4">
                    <h4 className="break-words font-semibold text-white">{product.name}</h4>
                    <dl className="mt-2 min-w-0">
                      {compareColumns(product).map((column) => (
                        <div key={column.key} className="min-w-0 py-1">
                          <dt className="inline-flex flex-wrap items-center text-xs text-gray-300">
                            {column.label}
                            {tipForLabel(column.label) ? <SolanaInfoTip term={tipForLabel(column.label).term} text={tipForLabel(column.label).text} /> : null}
                          </dt>
                          <dd className="break-words text-sm text-gray-200">{column.value}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="mt-2 text-sm text-gray-200">{stale ? 'Data may be stale' : 'Data is fresh'}</p>
                    <p className="mt-2 text-xs text-gray-300">{compareNote(product.kind)}</p>
                  </article>
                ))}
              </div>
            )}
          </div>
          <SolanaDepositPlan product={selected} positions={data.positions} kaminoUpdatedAt={data.updatedAt} />
          <SolanaKaminoPreview
            key={`${selected?.id || ''}:${address || ''}`}
            product={selected}
          />
          <h3 className="mt-5 text-sm font-semibold uppercase tracking-wide text-gray-400">Your position</h3>
          {data.positionState === 'disconnected' ? (
            <p className="mt-2 text-sm text-gray-300">Connect a wallet.</p>
          ) : null}
          {data.positionState === 'unavailable' ? (
            <p className="mt-2 text-sm text-gray-300">Kamino positions could not be loaded.</p>
          ) : null}
          {data.positionState === 'empty' ? (
            <div className="mt-3 rounded-xl border border-gray-700 bg-gray-900/70 p-4">
              <p className="text-sm font-medium text-white">No Kamino position.</p>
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
                <p className="mt-3 text-sm text-gray-300">Earn interest: {data.earnInterestUsd}</p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
