'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { Wallet } from 'lucide-react';
import { readSolanaAssets, readSolanaBalances } from '../_lib/balances';
import { formatDisplayAmount, formatUpdatedAt, shortenAddress } from '../_lib/format';
import { buildPortfolioValue, asTokenRaw } from '../_lib/valuation';
import { sumListedBalances } from '../_lib/holdings';
import {
  decorateHoldings,
  filterHoldings,
  sortHoldings,
  withHoldingShares,
} from '../_lib/holdingsView';
import {
  balanceViewState,
  collectHeldTokens,
  describeHeldToken,
  heldTokenAmountText,
  presentHoldings,
  shouldRefreshOnFocus,
} from '../_lib/tokenMeta';
import { portfolioStatusLine, showFundingHints } from '../_lib/portfolioStatus';
import { loadKamino } from '../_lib/kaminoClient';
import { SOL_DECIMALS, SOLANA_TOKENS } from '../_lib/tokens';
import { applyDasMetadata, parseDasAssetList } from '../_lib/dasMeta';
import { clearClientReadsForAddress, clientReadKey, coalesceClientRead } from '../_lib/clientReads';
import { useSolanaPoll } from '../_lib/useSolanaPoll';
import { clearScheduledCopy, scheduleCopyReset } from '../_lib/copyReset';
import { glossaryText } from '../_lib/glossary';
import { CopyAddressButton } from './CopyAddressButton';
import { SolanaInfoTip } from './SolanaInfoTip';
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
  const assets = useQuery({
    queryKey: ['solana-assets', address],
    enabled: Boolean(address && sessionReady),
    staleTime: 20_000,
    retry: 1,
    refetchOnWindowFocus: false,
    queryFn: () => readSolanaAssets(address),
  });
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(0);
  const [holdingSort, setHoldingSort] = useState('value');
  const [holdingFilter, setHoldingFilter] = useState('all');
  const [hideSmall, setHideSmall] = useState(false);
  const [openMint, setOpenMint] = useState('');
  const [copiedMint, setCopiedMint] = useState('');
  const lastFocusRefresh = useRef(0);
  const copyTimer = useRef(0);
  useEffect(() => () => clearScheduledCopy(copyTimer.current, window.clearTimeout), []);
  const refetchBalances = useRef(() => {});
  refetchBalances.current = () => {
    if (address && sessionReady) {
      clearClientReadsForAddress(address);
      query.refetch();
    }
  };
  useSolanaPoll(Boolean(address && sessionReady), () => refetchBalances.current());

  useEffect(() => {
    setNow(Date.now());
    const clock = window.setInterval(() => setNow(Date.now()), 60_000);
    function syncOnline() {
      setOffline(typeof navigator !== 'undefined' && navigator.onLine === false);
    }
    function onVisible() {
      if (document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const clockNow = Date.now();
      const last = Math.max(lastFocusRefresh.current || 0, query.dataUpdatedAt || 0);
      if (!shouldRefreshOnFocus(last, clockNow)) return;
      lastFocusRefresh.current = clockNow;
      refetchBalances.current();
    }
    syncOnline();
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(clock);
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [address, query.dataUpdatedAt, sessionReady]);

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
  const dasByMint = parseDasAssetList(assets.data?.assets || []);
  const displayTokens = snapshot
    ? presentHoldings(collectHeldTokens([
      splOk ? snapshot.spl.accounts : [],
      token2022Ok ? snapshot.token2022.accounts : [],
    ]).map((row) => applyDasMetadata({
      ...describeHeldToken(row.mint, row.decimals),
      raw: row.raw,
      program: row.program,
    }, dasByMint)))
    : { rows: [], hiddenUnverified: 0 };
  const view = balanceViewState({
    loading,
    failed,
    offline,
    updatedAt: query.dataUpdatedAt,
    now,
  });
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
  const prices = useQuery({
    queryKey: ['solana-prices'],
    queryFn: async () => {
      return coalesceClientRead(clientReadKey(['prices']), async () => {
        const response = await fetch('/api/solana-prices', {
          credentials: 'same-origin',
          signal: AbortSignal.timeout(12_000),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok || !body?.ok) throw new Error('unavailable');
        return body;
      });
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
  const valuation = address && snapshot ? buildPortfolioValue({
    solRaw: snapshot.sol?.ok ? asTokenRaw(snapshot.sol.raw) : null,
    holdings: held,
    positions: kamino.data?.positions || [],
    products: kamino.data?.products || [],
    prices: prices.data?.prices || {},
    tokens: SOLANA_TOKENS,
  }) : null;
  const solUsd = valuation?.lines.find((line) => line.key === 'sol')?.label;
  const priceNote = prices.isError
    ? 'USD prices are unavailable. Token amounts are still shown.'
    : prices.data
      ? 'Prices are delayed and estimated.'
      : '';
  const holdingRows = withHoldingShares(decorateHoldings(displayTokens.rows, prices.data?.prices || {}));
  const visibleHoldings = sortHoldings(
    filterHoldings(holdingRows, { filter: holdingFilter, hideSmall }),
    holdingSort,
  );

  async function copyMint(mint) {
    if (!mint || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(mint);
      setCopiedMint(mint);
      copyTimer.current = scheduleCopyReset(
        copyTimer.current,
        window.clearTimeout,
        window.setTimeout,
        1500,
        () => setCopiedMint((current) => (current === mint ? '' : current)),
      );
    } catch {
      setCopiedMint('');
    }
  }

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
              onClick={() => refetchBalances.current()}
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
          <p className="text-sm text-gray-300 mt-3">Balances could not be loaded. Check the connection and try again.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-3 min-h-11 rounded-lg bg-cyan px-5 text-sm font-semibold text-navy shadow-lg shadow-cyan/40 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
          >
            Retry
          </button>
        </>
      ) : !address ? (
        <>
          <p className="text-3xl font-bold text-white">Connect wallet</p>
          <p className="text-sm text-gray-300 mt-3">Connect a Solana wallet to view balances.</p>
          <p className="text-xs text-gray-400 mt-3">Wallet not connected</p>
          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
              Hand-checked tokens this page tracks
            </p>
            <TrackedTokenList />
          </div>
        </>
      ) : (
        <>
          <ConnectedIdentity address={address} />
          <p className="text-3xl font-bold text-white break-words">{solHeadline}</p>
          {solUsd ? <p className="text-sm text-gray-300">{solUsd}</p> : null}
          {priceNote ? <p className="mt-2 text-xs text-gray-400" role="status" aria-live="polite">{priceNote}</p> : null}
          {view.message ? <p className="mt-2 text-sm text-gray-300" role="status" aria-live="polite">{view.message}</p> : null}
          {!loading && statusLine ? (
            <p className="mt-2 text-sm text-gray-300">{statusLine}</p>
          ) : null}
          {loading ? <TokenSkeleton /> : (
            <div className="mt-3 min-w-0">
              {displayTokens.rows.length > 0 ? (
                <div className="mb-3 min-w-0 space-y-2">
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Sort tokens">
                    {[['value', 'USD value'], ['amount', 'Amount'], ['name', 'Name']].map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={holdingSort === value}
                        onClick={() => setHoldingSort(value)}
                        className={`min-h-11 rounded-lg px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan ${holdingSort === value ? 'bg-cyan text-navy' : 'border border-gray-600 bg-gray-800 text-white'}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter tokens">
                    {[['all', 'All'], ['verified', 'Verified'], ['unverified', 'Unverified']].map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={holdingFilter === value}
                        onClick={() => setHoldingFilter(value)}
                        className={`min-h-11 rounded-lg px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan ${holdingFilter === value ? 'bg-cyan text-navy' : 'border border-gray-600 bg-gray-800 text-white'}`}
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      type="button"
                      aria-pressed={hideSmall}
                      onClick={() => setHideSmall((current) => !current)}
                      className={`min-h-11 rounded-lg px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan ${hideSmall ? 'bg-cyan text-navy' : 'border border-gray-600 bg-gray-800 text-white'}`}
                    >
                      Hide small balances
                    </button>
                    <span className="inline-flex items-center text-xs text-gray-400">
                      Verified
                      <SolanaInfoTip term="Verified" text={glossaryText('verified')} />
                    </span>
                  </div>
                </div>
              ) : null}
              {displayTokens.rows.length > 0 && visibleHoldings.length === 0 ? (
                <p className="text-sm text-gray-200" role="status">No tokens match</p>
              ) : null}
              {visibleHoldings.map((token) => {
                const open = openMint === token.mint;
                const detailId = `holding-detail-${token.mint}`;
                return (
                  <div key={token.mint} className="min-w-0 border-b border-gray-700/50 py-2">
                    <div className="flex min-h-11 min-w-0 items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        {token.verified && token.image ? (
                          <img src={token.image} alt="" className="h-8 w-8 shrink-0 rounded-full bg-gray-800 object-cover" />
                        ) : (
                          <span aria-hidden="true" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-800 text-xs font-semibold text-cyan">{token.initials}</span>
                        )}
                        <div className="min-w-0">
                          <p className="font-medium text-white">{token.symbol}</p>
                          <p className="truncate text-xs text-gray-400">{token.verified ? token.name : 'Unverified token'}</p>
                          <p className="truncate text-xs text-gray-400" title={token.mint}>{token.mintShort}</p>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono text-sm text-gray-200">{heldTokenAmountText(token)}</p>
                        <p className="text-xs text-gray-400">{token.usdLabel || (token.verified ? (valuation?.lines.find((line) => line.key === token.mint)?.label || (prices.isError ? 'USD unavailable' : '')) : 'Not priced')}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={detailId}
                      onClick={() => setOpenMint(open ? '' : token.mint)}
                      className="mt-1 min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                    >
                      {open ? 'Hide details' : 'Details'}
                    </button>
                    {open ? (
                      <div id={detailId} className="mt-2 min-w-0">
                        <p className="inline-flex flex-wrap items-center break-all text-xs text-gray-200">
                          Mint {token.mint}
                          <SolanaInfoTip term="Mint" text={glossaryText('mint')} />
                        </p>
                        <button
                          type="button"
                          aria-label={copiedMint === token.mint ? 'Copied mint' : `Copy mint ${token.mintShort}`}
                          onClick={() => copyMint(token.mint)}
                          className="mt-1 min-h-11 rounded-lg border border-gray-600 bg-gray-800 px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                        >
                          {copiedMint === token.mint ? 'Copied' : 'Copy'}
                        </button>
                        <p className="mt-1 text-sm text-gray-200">{token.decimals == null ? 'Decimals unavailable' : `Decimals ${token.decimals}`}</p>
                        {token.program ? (
                          <p className="inline-flex flex-wrap items-center text-sm text-gray-200">
                            Token program {token.program}
                            <SolanaInfoTip term="Token program" text={glossaryText('tokenProgram')} />
                          </p>
                        ) : null}
                        <p className="inline-flex flex-wrap items-center text-sm text-gray-200">
                          {token.verified ? 'Verified' : 'Unverified'}
                          <SolanaInfoTip term="Verified" text={glossaryText('verified')} />
                        </p>
                        {token.share ? <p className="text-sm text-gray-200">Share of verified USD {token.share}</p> : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
              {displayTokens.hiddenUnverified > 0 ? (
                <p className="mt-3 text-xs text-gray-400">{displayTokens.hiddenUnverified} more unverified tokens are not listed. Their names were not checked.</p>
              ) : null}
              {(view.kind === 'error' || tokensUnavailable) ? (
                <div className="mt-3">
                  <p className="text-sm text-gray-300">{view.kind === 'error' ? view.message : 'Token balances could not be loaded. Check the connection and try again.'}</p>
                  <button
                    type="button"
                    onClick={() => refetchBalances.current()}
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
          {valuation ? (
            <div className="mt-4">
              <p className="text-sm text-gray-200">Wallet plus Kamino {valuation.totalLabel || 'USD unavailable'}</p>
              {valuation.partial ? (
                <p className="mt-1 text-xs text-gray-400">Some USD values are missing. Token amounts above stay visible.</p>
              ) : null}
              {valuation.annualLabel ? (
                <p className="mt-1 text-sm text-gray-300">Estimated annual yield on Kamino positions {valuation.annualLabel}. This is an estimate from the displayed supply APY.</p>
              ) : null}
              {valuation.allocation.length ? (
                <ul aria-label="Portfolio allocation" className="mt-3 space-y-2">
                  {valuation.allocation.map((line) => (
                    <li key={`${line.kind}:${line.key}`}>
                      <div className="flex min-h-11 items-center justify-between gap-3 text-sm text-gray-200">
                        <span className="min-w-0 truncate">{line.symbol} · {line.kind}</span>
                        <span className="shrink-0">{line.percent} · {line.label}</span>
                      </div>
                      <div className="h-2 rounded bg-gray-800" aria-hidden="true">
                        <div className="h-2 rounded bg-cyan" style={{ width: line.percent }} />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
