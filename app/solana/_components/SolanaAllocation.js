'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { readSolanaBalances } from '../_lib/balances';
import { buildHeldAllocation } from '../_lib/allocation';
import { loadKamino } from '../_lib/kaminoClient';
import { collectHeldTokens, describeHeldToken } from '../_lib/tokenMeta';
import { SOLANA_TOKENS } from '../_lib/tokens';
import { SOL_MINT, asTokenRaw } from '../_lib/valuation';
import { buildYieldSummary } from '../_lib/yieldSummary';
import { glossaryText } from '../_lib/glossary';
import { SolanaInfoTip } from './SolanaInfoTip';
import { useSolanaRpc, useSolanaSessionReady } from './SolanaProvider';

export function SolanaAllocation() {
  const rpc = useSolanaRpc();
  const sessionReady = useSolanaSessionReady();
  const [selectedAccount] = useSelectedWalletAccount();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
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
    queryFn: async () => {
      const response = await fetch('/api/solana-prices', {
        credentials: 'same-origin',
        signal: AbortSignal.timeout(12_000),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.ok) throw new Error('unavailable');
      return body;
    },
    staleTime: 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const kamino = useQuery({
    queryKey: ['kamino', address || 'public'],
    enabled: Boolean(address),
    staleTime: 20_000,
    retry: 1,
    refetchOnWindowFocus: false,
    queryFn: () => loadKamino(address),
  });

  const snapshot = balances.data;
  const loading = Boolean(address) && (
    !sessionReady || (!snapshot && (balances.isPending || balances.isFetching) && !balances.isRefetching)
  );
  const failed = Boolean(address) && balances.isError && !snapshot;
  const splOk = Boolean(snapshot?.spl?.ok);
  const token2022Ok = Boolean(snapshot?.token2022?.ok);
  const rows = snapshot
    ? collectHeldTokens([
      splOk ? snapshot.spl.accounts : [],
      token2022Ok ? snapshot.token2022.accounts : [],
    ]).map((row) => ({
      ...describeHeldToken(row.mint, row.decimals),
      raw: row.raw,
    }))
    : [];
  const allocation = buildHeldAllocation({
    solRaw: snapshot?.sol?.ok ? asTokenRaw(snapshot.sol.raw) : null,
    rows,
    prices: prices.data?.prices || {},
    solMint: SOL_MINT,
    positions: kamino.data?.positions || [],
    products: kamino.data?.products || [],
    tokens: SOLANA_TOKENS,
  });
  const yieldSummary = buildYieldSummary({
    positions: kamino.data?.positions || [],
    products: kamino.data?.products || [],
    tokens: SOLANA_TOKENS,
    prices: prices.data?.prices || {},
  });
  const tokensIncomplete = Boolean(snapshot) && (!splOk || !token2022Ok);

  let message = '';
  if (!address) message = 'Connect a wallet to see how verified tokens split by USD value.';
  else if (loading) message = 'Loading allocation.';
  else if (failed) message = 'Balances could not be loaded.';
  else if (allocation.empty && prices.isError) message = 'USD prices are unavailable, so shares cannot be shown.';
  else if (allocation.empty) message = 'No verified token value yet.';

  return (
    <>
    <section className="min-w-0 overflow-hidden bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl" aria-labelledby="allocation-heading">
      <h2 id="allocation-heading" className="text-lg text-cyan">Allocation</h2>
      <p className="mt-2 text-sm text-gray-300">Verified wallet tokens and Kamino positions, by delayed USD value. Unverified tokens are left out.</p>
      <p className="mt-1 inline-flex items-center text-xs text-gray-400">
        Verified
        <SolanaInfoTip term="Verified" text={glossaryText('verified')} />
      </p>
      {message ? <p className="mt-3 text-sm text-gray-200" role="status">{message}</p> : null}
      {!message && allocation.split ? (
        <div className="mt-4 grid grid-cols-1 gap-3 min-[431px]:grid-cols-2">
          {[['Wallet', allocation.split.wallet, 'bg-cyan'], ['Kamino', allocation.split.kamino, 'bg-blue-400']].map(([label, share, bar]) => (
            <div key={label} className="min-w-0">
              <div className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
                <span className="text-white">{label}</span>
                <span className="shrink-0 text-gray-200">{share.percent} · {share.usd}</span>
              </div>
              <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-gray-800" aria-hidden="true">
                <div className={`h-full max-w-full ${bar}`} style={{ width: share.width }} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {!message && allocation.slices.length ? (
        <ul className="mt-4 min-w-0 space-y-3">
          {allocation.slices.map((slice) => (
            <li key={slice.key} className="min-w-0">
              <div className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-white">{slice.symbol} · {slice.source}</span>
                <span className="shrink-0 text-gray-200">{slice.percent} · {slice.usd}</span>
              </div>
              <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-gray-800" aria-hidden="true">
                <div className="h-full max-w-full bg-cyan" style={{ width: slice.width }} />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {!message && allocation.totalLabel ? (
        <p className="mt-3 text-sm text-gray-200">
          <span className="inline-flex items-center">Verified<SolanaInfoTip term="Verified" text={glossaryText('verified')} /></span>
          {' '}total {allocation.totalLabel}
        </p>
      ) : null}
      {address && !loading && !failed && allocation.unverified > 0 ? (
        <p className="mt-2 text-sm text-gray-300">
          {allocation.unverified === 1 ? '1 unverified token is not included.' : `${allocation.unverified} unverified tokens are not included.`}
        </p>
      ) : null}
      {address && !loading && !failed && allocation.unpriced > 0 ? (
        <p className="mt-2 text-sm text-gray-300">
          {allocation.unpriced === 1 ? '1 verified token has no USD price.' : `${allocation.unpriced} verified tokens have no USD price.`}
        </p>
      ) : null}
      {tokensIncomplete ? <p className="mt-2 text-sm text-gray-300">Some token balances could not be read.</p> : null}
      {snapshot && snapshot.sol && !snapshot.sol.ok ? <p className="mt-2 text-sm text-gray-300">The SOL balance could not be read.</p> : null}
      {address && !loading && !failed && allocation.unvaluedPositions > 0 ? (
        <p className="mt-2 text-sm text-gray-300">
          {allocation.unvaluedPositions === 1
            ? '1 Kamino position has no USD value and is not included.'
            : `${allocation.unvaluedPositions} Kamino positions have no USD value and are not included.`}
        </p>
      ) : null}
    </section>
    <YieldCard address={address} kamino={kamino} summary={yieldSummary} />
    </>
  );
}

function YieldCard({ address, kamino, summary }) {
  let message = '';
  if (!address) message = 'Connect a wallet to see an estimated Kamino yield.';
  else if (!kamino.data && (kamino.isPending || kamino.isFetching)) message = 'Loading estimated yield.';
  else if (kamino.isError && !kamino.data) message = 'Kamino positions could not be loaded.';
  else if (!kamino.data?.positions?.length || summary.empty) message = summary.unread > 0 ? 'Kamino positions could not be valued.' : 'No Kamino position yet.';

  return (
    <section className="mt-5 min-w-0 overflow-hidden bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl" aria-labelledby="yield-heading">
      <h2 id="yield-heading" className="text-lg text-cyan">Estimated yield</h2>
      <p className="mt-2 text-sm text-gray-300">Estimated, variable, and delayed. This is not compounded. Rates can change.</p>
      {message ? <p className="mt-3 text-sm text-gray-200" role="status">{message}</p> : null}
      {!message ? (
        <div className="mt-4 min-w-0">
          <p className="text-sm text-gray-200">
            <span className="inline-flex items-center">Combined variable APY<SolanaInfoTip term="Combined variable APY" text={glossaryText('combinedApy')} /></span>
            {' '}{summary.weightedApy || '—'}
          </p>
          <p className="mt-1 text-sm text-gray-200">Estimated yearly {summary.yearlyLabel || '—'} · monthly {summary.monthlyLabel || '—'}</p>
          <ul className="mt-3 min-w-0">
            {summary.rows.map((row) => (
              <li key={row.id} className="min-h-11 min-w-0 border-b border-gray-700/50 py-2 text-sm">
                <p className="text-white">{row.symbol} · Kamino</p>
                <p className="break-words text-gray-200">{row.apy || '—'} · {row.monthly}/mo · {row.yearly}/yr</p>
              </li>
            ))}
          </ul>
          {summary.unweighted > 0 ? (
            <p className="mt-2 text-sm text-gray-300">
              {summary.unweighted === 1
                ? '1 position is left out of the combined rate because it has no USD value.'
                : `${summary.unweighted} positions are left out of the combined rate because they have no USD value.`}
            </p>
          ) : null}
          {summary.unread > 0 ? (
            <p className="mt-2 text-sm text-gray-300">
              {summary.unread === 1
                ? '1 position could not be read.'
                : `${summary.unread} positions could not be read.`}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
