'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { readSolanaBalances } from '../_lib/balances';
import { buildHeldAllocation } from '../_lib/allocation';
import { collectHeldTokens, describeHeldToken } from '../_lib/tokenMeta';
import { SOL_MINT, asTokenRaw } from '../_lib/valuation';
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
  });
  const tokensIncomplete = Boolean(snapshot) && (!splOk || !token2022Ok);

  let message = '';
  if (!address) message = 'Connect a wallet to see how verified tokens split by USD value.';
  else if (loading) message = 'Loading allocation.';
  else if (failed) message = 'Balances could not be loaded.';
  else if (allocation.empty && prices.isError) message = 'USD prices are unavailable, so shares cannot be shown.';
  else if (allocation.empty) message = 'No verified token value yet.';

  return (
    <section className="min-w-0 overflow-hidden bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl" aria-labelledby="allocation-heading">
      <h2 id="allocation-heading" className="text-lg text-cyan">Allocation</h2>
      <p className="mt-2 text-sm text-gray-300">Verified tokens in this wallet, by delayed USD value. Unverified tokens are left out.</p>
      {message ? <p className="mt-3 text-sm text-gray-200" role="status">{message}</p> : null}
      {!message && allocation.slices.length ? (
        <ul className="mt-4 min-w-0 space-y-3">
          {allocation.slices.map((slice) => (
            <li key={slice.key} className="min-w-0">
              <div className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-white">{slice.symbol}</span>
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
        <p className="mt-3 text-sm text-gray-200">Verified total {allocation.totalLabel}</p>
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
    </section>
  );
}
