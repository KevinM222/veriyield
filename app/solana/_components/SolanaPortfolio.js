'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { Wallet } from 'lucide-react';
import { readSolanaBalances } from '../_lib/balances';
import { formatDisplayAmount, formatUpdatedAt, shortenAddress } from '../_lib/format';
import { sumListedBalances } from '../_lib/holdings';
import { portfolioStatusLine, showFundingHints } from '../_lib/portfolioStatus';
import { SOL_DECIMALS, SOLANA_TOKENS } from '../_lib/tokens';
import { CopyAddressButton } from './CopyAddressButton';
import { useSolanaRpc, useSolanaSessionReady, useSolanaSessionUnavailable } from './SolanaProvider';

function displayAmount(raw, decimals) {
  const formatted = formatDisplayAmount(raw, decimals);
  return formatted == null ? 'unavailable' : formatted;
}

function TokenSkeleton() {
  return (
    <div className="mt-3 space-y-2" aria-hidden="true">
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
      <div className="h-11 animate-pulse rounded-lg bg-gray-800 motion-reduce:animate-none" />
    </div>
  );
}

function ConnectedIdentity({ address }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <span className="inline-flex items-center rounded-full border border-cyan/40 bg-cyan/10 px-3 py-1 text-xs font-semibold text-cyan">
        Connected
      </span>
      <span className="min-w-0 max-w-full truncate font-mono text-sm text-white" title={address}>
        {shortenAddress(address)}
      </span>
      <CopyAddressButton address={address} />
    </div>
  );
}

function TrackedTokenList() {
  return (
    <ul className="mt-2">
      {SOLANA_TOKENS.map((token) => (
        <li key={token.mint} className="flex min-h-11 items-center justify-between gap-3 border-b border-gray-700/50">
          <span className="font-medium text-white">{token.symbol}</span>
          <span className="min-w-0 truncate text-sm text-gray-400">{token.name}</span>
        </li>
      ))}
    </ul>
  );
}

export function SolanaPortfolio() {
  const rpc = useSolanaRpc();
  const sessionReady = useSolanaSessionReady();
  const sessionUnavailable = useSolanaSessionUnavailable();
  const [selectedAccount] = useSelectedWalletAccount();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const account = mounted ? selectedAccount : undefined;
  const address = account?.address;

  const query = useQuery({
    queryKey: ['solana-balances', address],
    enabled: Boolean(rpc && address && sessionReady),
    staleTime: 20_000,
    retry: 1,
    refetchOnWindowFocus: false,
    queryFn: () => readSolanaBalances(rpc, address),
  });

  const loading = Boolean(address) && (
    !sessionReady || (!query.data && (query.isPending || query.isFetching) && !query.isRefetching)
  );
  const failed = Boolean(address) && query.isError && !query.data;
  const snapshot = query.data;
  const solAmount = snapshot?.sol?.ok ? displayAmount(snapshot.sol.raw, SOL_DECIMALS) : null;
  const solHeadline = !address
    ? null
    : loading
      ? '…'
      : failed || !snapshot?.sol?.ok || solAmount == null || solAmount === 'unavailable'
        ? 'unavailable'
        : `${solAmount} SOL`;

  const splOk = Boolean(snapshot?.spl?.ok);
  const token2022Ok = Boolean(snapshot?.token2022?.ok);
  const held = snapshot
    ? sumListedBalances(
      [
        splOk ? snapshot.spl.accounts : [],
        token2022Ok ? snapshot.token2022.accounts : [],
      ],
      SOLANA_TOKENS,
    )
    : [];
  const tokensUnavailable = Boolean(snapshot) && !splOk && !token2022Ok;
  const tokensPartial = Boolean(snapshot) && splOk !== token2022Ok;
  const balancesReady = Boolean(snapshot?.sol?.ok) && !tokensUnavailable && !tokensPartial && !failed;
  const statusLine = address
    ? portfolioStatusLine({
      solRaw: snapshot?.sol?.ok ? snapshot.sol.raw : null,
      listedCount: held.length,
      balancesReady,
    })
    : '';
  const fundingHints = showFundingHints({
    solRaw: snapshot?.sol?.ok ? snapshot.sol.raw : null,
    listedCount: held.length,
    balancesReady,
  });
  const updatedLabel = formatUpdatedAt(query.dataUpdatedAt);

  return (
    <div className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl hover:shadow-cyan/20 transition-all duration-300">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg flex items-center gap-2 text-cyan">
          <Wallet size={20} /> Portfolio
        </h2>
        {address && !sessionUnavailable ? (
          <div className="flex flex-col items-stretch gap-1 sm:items-end">
            <button
              type="button"
              onClick={() => query.refetch()}
              disabled={!sessionReady || query.isFetching}
              className="min-h-11 shrink-0 rounded-lg border border-gray-600 bg-gray-800 px-4 text-sm font-semibold text-white transition hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {query.isFetching ? 'Refreshing…' : 'Refresh balances'}
            </button>
            {updatedLabel ? (
              <p className="text-xs text-gray-400">Last updated {updatedLabel}</p>
            ) : null}
          </div>
        ) : null}
      </div>
      {sessionUnavailable ? (
        <>
          {address ? <ConnectedIdentity address={address} /> : null}
          <p className="text-3xl font-bold text-white">Balances unavailable.</p>
          <p className="text-sm text-gray-300 mt-3">The read-only balance service did not start. Nothing was signed or sent.</p>
        </>
      ) : !address ? (
        <>
          <p className="text-3xl font-bold text-white">Connect wallet</p>
          <p className="text-sm text-gray-300 mt-3">Connect a Solana wallet to view balances.</p>
          <p className="text-xs text-gray-400 mt-3">Wallet not connected</p>
        </>
      ) : (
        <>
          <ConnectedIdentity address={address} />
          <p className="text-3xl font-bold text-white break-words">{solHeadline}</p>
          {!loading && statusLine ? (
            <p className="mt-2 text-sm text-gray-300">{statusLine}</p>
          ) : null}
          {loading ? <TokenSkeleton /> : (
            <div className="mt-3">
              {held.map(({ token, raw }) => (
                <div key={token.mint} className="flex min-h-11 items-center justify-between gap-3 border-b border-gray-700/50 py-2">
                  <div className="min-w-0">
                    <p className="font-medium text-white">{token.symbol}</p>
                    <p className="truncate text-xs text-gray-400">{token.name}</p>
                  </div>
                  <p className="shrink-0 font-mono text-sm text-gray-200">{displayAmount(raw, token.decimals)}</p>
                </div>
              ))}
              {(failed || tokensUnavailable) ? (
                <div className="mt-3">
                  <p className="text-sm text-gray-300">Balances could not be loaded. Check the connection and try again.</p>
                  <button
                    type="button"
                    onClick={() => query.refetch()}
                    className="mt-3 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy shadow-lg shadow-cyan/40 transition hover:bg-white"
                  >
                    Retry
                  </button>
                </div>
              ) : null}
              {!failed && tokensPartial ? (
                <p className="mt-3 text-sm text-gray-400">Some token balances are unavailable. Tap Refresh balances to try again.</p>
              ) : null}
              {fundingHints ? (
                <div className="mt-4 rounded-xl border border-gray-700 bg-gray-900/70 p-4">
                  <p className="text-sm font-medium text-white">No tokens yet</p>
                  <p className="mt-2 text-sm text-gray-300">
                    Send a little SOL to the address above from an exchange or another Solana wallet, then tap Refresh balances.
                    This page only reads the wallet. It cannot transfer funds.
                  </p>
                  <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-gray-400">
                    Hand-checked tokens this page tracks
                  </p>
                  <TrackedTokenList />
                  <p className="mt-3 text-xs text-gray-400">
                    Tokens outside this list stay hidden, even if the wallet holds them.
                  </p>
                </div>
              ) : null}
              {!fundingHints && balancesReady && held.length === 0 ? (
                <div className="mt-4">
                  <p className="text-sm text-gray-300">No tokens yet</p>
                  <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                    Hand-checked tokens this page tracks
                  </p>
                  <TrackedTokenList />
                </div>
              ) : null}
              {!fundingHints && held.length > 0 ? (
                <p className="mt-3 text-xs text-gray-400">
                  Hand-checked list only. Other tokens in this wallet stay hidden.
                </p>
              ) : null}
            </div>
          )}
        </>
      )}
    </div>
  );
}
