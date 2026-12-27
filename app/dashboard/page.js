'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useAccount, useBalance, useChainId, useReadContracts } from 'wagmi';
import { ChainlinkEthUsdLine } from './_lib/useChainlinkEthUsd';
import { ChainlinkStatusLines } from './_lib/useChainlinkStatus';
import { parseUnits } from 'viem';
import { useChainlinkPrices, usdcPegStatus, formatUsd, usdNotional } from './_hooks/useChainlinkPrices';
import { hasAnyPriceFeed } from './_lib/chainlinkFeeds';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Shield, Activity, TrendingUp, Zap, Wallet } from 'lucide-react';
import { ActivityLogList, useActivityLog } from './_lib/useActivityLog';
import { useAaveUsdcSupplyApy } from './_hooks/useAaveUsdcSupplyApy';
import { VaultOraclePanel } from './_components/VaultOraclePanel';
import { VaultActions } from './_components/VaultActions';
import { FirstRunChecklist } from './_components/FirstRunChecklist';
import { unsupportedNetworkCopy } from './_lib/vaultActions';
import { portfolioTokensForChain } from './_lib/baseSepoliaPortfolio';
import { withBaseSepoliaAaveTokens } from './_lib/baseSepoliaAaveTokens';
import { BASE_SEPOLIA_CHAIN_ID } from './_lib/vaultDeployments';
import { allListedBalancesZero, balanceEntriesFromReads, holdingsStatusMessage, portfolioListedHoldings, portfolioNativeSymbol } from './_lib/portfolioBalances';
import { portfolioHeadline, portfolioHeadlineChoices, portfolioVisibleHoldings, showNativeNotional } from './_lib/statusCopy';
import { VaultAccounting } from './_components/VaultAccounting';
import { subscribeVaultReads } from './_lib/vaultReads';
import { guardrailCardExposure, guardrailSessionCopy, readGuardrails, writeGuardrails } from './_lib/guardrailSession';
import { aaveRateDetail, networkActionMode, simulatedActionCopy, simulatedModalTitle } from './_lib/liveSurfaces';
import { selectorChainList } from './_lib/selectorChains';
import { useVaultHistory } from './_hooks/useVaultHistory';
import { useVaultLimits } from './_hooks/useVaultLimits';
import { useAgentStatus } from './_hooks/useAgentStatus';
import { portfolioSnapshotReady, readQueryAccount } from './_lib/portfolioBalances';
import { DetailsSection, InfoTip } from './_components/PlainHelp';

const mockPerformance = [
  { day: 'Day 1', value: 10000 },
  { day: 'Day 7', value: 10120 },
  { day: 'Day 14', value: 10280 },
  { day: 'Day 21', value: 10450 },
  { day: 'Day 30', value: 10620 },
];

const ROBINHOOD_CHAIN_ID = 4663;

const tokensByChain = {
  1: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
    { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
    { symbol: 'DAI', address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', decimals: 18 },
    { symbol: 'WETH', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', decimals: 18 },
    { symbol: 'LINK', address: '0x514910771AF9Ca656af840dff83E8264EcF986CA', decimals: 18 },
  ],
  8453: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
    { symbol: 'USDT', address: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', decimals: 6 },
    { symbol: 'DAI', address: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', decimals: 18 },
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
    { symbol: 'cbBTC', address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8 },
  ],
  42161: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6 },
    { symbol: 'USD₮0', address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', decimals: 6 },
    { symbol: 'DAI', address: '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', decimals: 18 },
    { symbol: 'WETH', address: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', decimals: 18 },
    { symbol: 'ARB', address: '0x912CE59144191C1204E64559FE8253a0e49E6548', decimals: 18 },
  ],
  10: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', decimals: 6 },
    { symbol: 'USDT', address: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', decimals: 6 },
    { symbol: 'DAI', address: '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', decimals: 18 },
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
    { symbol: 'OP', address: '0x4200000000000000000000000000000000000042', decimals: 18 },
  ],
  137: [
    { symbol: 'POL', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', decimals: 6 },
    { symbol: 'USDT0', address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', decimals: 6 },
    { symbol: 'DAI', address: '0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063', decimals: 18 },
    { symbol: 'WETH', address: '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', decimals: 18 },
    { symbol: 'WPOL', address: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', decimals: 18 },
  ],
  43114: [
    { symbol: 'AVAX', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', decimals: 6 },
    { symbol: 'USDt', address: '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', decimals: 6 },
    { symbol: 'DAI.e', address: '0xd586E7F844cEa2F87f50152665BCbc2C279D8d70', decimals: 18 },
    { symbol: 'WAVAX', address: '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', decimals: 18 },
  ],
  // Official contracts only. WETH and USDG (Global Dollar, 6 decimals):
  // https://docs.robinhood.com/chain/contracts/ — no Circle USDC, USDT, or DAI.
  [ROBINHOOD_CHAIN_ID]: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'WETH', address: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73', decimals: 18 },
    { symbol: 'USDG', address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', decimals: 6 },
  ],
};

const erc20Abi = [
  {
    constant: true,
    inputs: [{ name: '_owner', type: 'address' }],
    name: 'balanceOf',
    outputs: [{ name: 'balance', type: 'uint256' }],
    type: 'function',
  },
];

function normalizeAmount(value) {
  let normalized = String(value ?? '').trim();
  if (normalized.startsWith('.')) normalized = `0${normalized}`;
  if (normalized.endsWith('.')) normalized = normalized.slice(0, -1);
  return normalized;
}

function amountShapeError(value) {
  const trimmed = String(value ?? '').trim();
  if (trimmed === '') return 'Enter an amount.';
  if (trimmed.startsWith('-')) return 'Amount must be greater than zero.';
  const normalized = normalizeAmount(trimmed);
  if (!/^\d+(\.\d+)?$/.test(normalized)) return 'Enter a valid amount.';
  if (/^0+(\.0+)?$/.test(normalized)) return 'Amount must be greater than zero.';
  return '';
}

function sameBalances(left, right) {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    const a = left[key];
    const b = right[key];
    if (!b || a.display !== b.display || a.ok !== b.ok || a.raw !== b.raw || a.decimals !== b.decimals) return false;
  }
  return true;
}

function validateAction({ kind, connected, supported, amount, loading, balance }) {
  if (connected && !supported) return "This network isn't supported.";
  if (!connected) return `Connect a wallet to ${kind}.`;
  const shape = amountShapeError(amount);
  if (shape) return shape;
  if (loading) return 'Loading balance…';
  if (!balance || !balance.ok || balance.raw == null) return 'Balance unavailable.';
  try {
    const raw = parseUnits(normalizeAmount(amount), balance.decimals);
    if (raw <= 0n) return 'Amount must be greater than zero.';
    if (raw > balance.raw) return 'Amount exceeds available balance.';
  } catch {
    return 'Enter a valid amount.';
  }
  return '';
}



function priceStatusCopy(status) {
  if (status === 'loading') return '…';
  if (status === 'none') return 'no feed on this network';
  if (status === 'stale') return 'stale';
  if (status === 'unavailable') return 'Unavailable';
  return null;
}

function quoteToken(token, entry, chainlink) {
  if (chainlink.status === 'loading') return { status: 'loading' };
  const quote = chainlink.priceForSymbol(token.symbol);
  if (quote.status === 'loading') return { status: 'loading', pair: quote.pair };
  if (!entry || !entry.ok || entry.raw == null) {
    return { status: quote.status === 'none' ? 'none' : (quote.status === 'live' ? 'unavailable' : (quote.status || 'unavailable')), pair: quote.pair };
  }
  if (quote.status !== 'live') return { status: quote.status || 'unavailable', pair: quote.pair };
  const usd = usdNotional(entry.raw, entry.decimals, quote.answer, quote.decimals);
  if (usd == null) return { status: 'unavailable', pair: quote.pair };
  return { status: 'live', pair: quote.pair, usd, display: formatUsd(usd) };
}

function LiveFeedLabel() {
  return <span className="text-xs text-gray-500">Chainlink Data Feeds</span>;
}

export default function Dashboard() {
  const { address, isConnected, chainId: walletChainId, status, connector } = useAccount();
  const configChainId = useChainId();
  // useChainId() only tracks chains in the wagmi config. On an unsupported
  // network it stays on the last configured chain, so use the wallet chain.
  const activeChainId = isConnected ? walletChainId : configChainId;
  const networkSupported = activeChainId != null && Boolean(tokensByChain[activeChainId]);
  const chainTokens = useMemo(
    () => withBaseSepoliaAaveTokens(
      activeChainId,
      portfolioTokensForChain(
        activeChainId,
        networkSupported ? tokensByChain[activeChainId] : [],
      ),
    ),
    [activeChainId, networkSupported],
  );
  const portfolioSupported = chainTokens.length > 0;
  const chainlink = useChainlinkPrices(activeChainId);
  const aaveApy = useAaveUsdcSupplyApy(activeChainId);
  const vaultHistory = useVaultHistory(activeChainId);
  const vaultLimits = useVaultLimits(activeChainId);
  const agentStatus = useAgentStatus(activeChainId);

  const actionsBlocked = isConnected && !networkSupported;
  const actionMode = networkActionMode(activeChainId, networkSupported);
  const activity = useActivityLog({
    address,
    chainId: isConnected ? activeChainId : null,
    isConnected,
    status,
  });

  const {
    data: nativeBalance,
    isError: nativeIsError,
    isPlaceholderData: nativeIsPlaceholder,
    queryKey: nativeQueryKey,
    refetch: refetchNative,
  } = useBalance({
    address,
    ...(portfolioSupported ? { chainId: activeChainId } : {}),
  });
  const [risk, setRisk] = useState('Balanced');
  const [maxExposure, setMaxExposure] = useState('30');
  const [draftRisk, setDraftRisk] = useState('Balanced');
  const [draftExposure, setDraftExposure] = useState('30');
  useEffect(() => {
    const saved = readGuardrails(window.sessionStorage);
    setRisk(saved.risk);
    setMaxExposure(saved.maxExposure);
    setDraftRisk(saved.risk);
    setDraftExposure(saved.maxExposure);
  }, []);
  const [showDeposit, setShowDeposit] = useState(false);
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [showGuardrails, setShowGuardrails] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [depositAsset, setDepositAsset] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [balanceSnapshot, setBalanceSnapshot] = useState({
    chainId: null,
    address: '',
    status: 'idle',
    bySymbol: {},
  });

  const availableAssets = (networkSupported ? tokensByChain[activeChainId] : []).map((token) => token.symbol);
  const selectedAsset = availableAssets.includes(depositAsset)
    ? depositAsset
    : (availableAssets[0] || '');

  const contracts = chainTokens
    .filter((token) => token.address)
    .map((token) => ({
      address: token.address,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [address],
      chainId: activeChainId,
    }));

  const {
    data: erc20Data,
    isError: erc20IsError,
    isPlaceholderData: erc20IsPlaceholder,
    queryKey: erc20QueryKey,
    refetch: refetchErc20,
  } = useReadContracts({
    contracts,
    query: { enabled: Boolean(isConnected && address && portfolioSupported) },
  });

  const nativeRead = readQueryAccount(nativeQueryKey);
  const erc20Read = readQueryAccount(erc20QueryKey);
  const accountKey = typeof address === 'string' ? address.toLowerCase() : '';

  useEffect(() => subscribeVaultReads(() => {
    void refetchNative();
    void refetchErc20();
  }), [refetchErc20, refetchNative]);

  useEffect(() => {
    if (!isConnected || !address || !portfolioSupported || activeChainId == null) {
      setBalanceSnapshot((prev) => {
        const nextChain = activeChainId ?? null;
        if (
          prev.status === 'idle'
          && prev.chainId === nextChain
          && prev.address === accountKey
          && Object.keys(prev.bySymbol).length === 0
        ) return prev;
        return { chainId: nextChain, address: accountKey, status: 'idle', bySymbol: {} };
      });
      return;
    }

    const tokens = chainTokens;
    const erc20Tokens = tokens.filter((token) => token.address);
    const nativeAccount = typeof nativeRead.address === 'string' ? nativeRead.address.toLowerCase() : '';
    const erc20Account = typeof erc20Read.address === 'string' ? erc20Read.address.toLowerCase() : '';
    const nativeSettled = nativeRead.chainId === activeChainId
      && nativeAccount === accountKey
      && !nativeIsPlaceholder
      && (nativeIsError || nativeBalance != null);
    const erc20Settled = erc20Tokens.length === 0
      || (erc20Read.chainId === activeChainId
        && erc20Account === accountKey
        && !erc20IsPlaceholder
        && (erc20IsError || erc20Data != null));

    if (!nativeSettled || !erc20Settled) {
      setBalanceSnapshot((prev) => {
        if (
          prev.chainId === activeChainId
          && prev.address === accountKey
          && prev.status === 'loading'
          && Object.keys(prev.bySymbol).length === 0
        ) return prev;
        return { chainId: activeChainId, address: accountKey, status: 'loading', bySymbol: {} };
      });
      return;
    }

    const bySymbol = balanceEntriesFromReads({
      tokens,
      nativeValue: nativeBalance?.value,
      nativeDecimals: nativeBalance?.decimals,
      nativeIsError,
      erc20Data,
      erc20IsError,
    });

    setBalanceSnapshot((prev) => {
      if (
        prev.chainId === activeChainId
        && prev.address === accountKey
        && prev.status === 'ready'
        && sameBalances(prev.bySymbol, bySymbol)
      ) return prev;
      return { chainId: activeChainId, address: accountKey, status: 'ready', bySymbol };
    });
  }, [
    accountKey,
    activeChainId,
    address,
    erc20Data,
    erc20IsError,
    erc20IsPlaceholder,
    erc20Read.address,
    erc20Read.chainId,
    isConnected,
    nativeBalance,
    nativeIsError,
    nativeIsPlaceholder,
    chainTokens,
    nativeRead.address,
    nativeRead.chainId,
    portfolioSupported,
  ]);

  useEffect(() => {
    const symbols = (tokensByChain[activeChainId] || []).map((token) => token.symbol);
    if (symbols.length === 0) return;
    setDepositAsset((current) => (symbols.includes(current) ? current : symbols[0]));
  }, [activeChainId]);

  const balancesReady = portfolioSnapshotReady({
    connected: isConnected,
    portfolioSupported,
    snapshot: balanceSnapshot,
    chainId: activeChainId,
    address,
  });
  const visibleBalances = balancesReady ? balanceSnapshot.bySymbol : {};
  const balancesLoading = Boolean(isConnected && portfolioSupported && !balancesReady);
  const selectedBalance = selectedAsset ? visibleBalances[selectedAsset] : undefined;

  const depositError = validateAction({
    kind: 'deposit',
    connected: isConnected,
    supported: networkSupported,
    amount: depositAmount,
    loading: balancesLoading,
    balance: selectedBalance,
  });
  const withdrawError = validateAction({
    kind: 'withdraw',
    connected: isConnected,
    supported: networkSupported,
    amount: withdrawAmount,
    loading: balancesLoading,
    balance: selectedBalance,
  });

  const nativeToken = chainTokens.find((token) => token.address == null);
  const nativeEntry = nativeToken ? visibleBalances[nativeToken.symbol] : undefined;

  const availableText = !selectedAsset
    ? ''
    : !isConnected
      ? '—'
      : balancesLoading
        ? '…'
        : (selectedBalance?.ok && typeof selectedBalance.raw === 'bigint' ? selectedBalance.display : 'Unavailable');

  const portfolioHoldings = balancesReady
    ? portfolioListedHoldings(chainTokens, visibleBalances)
    : null;
  const holdingsNote = portfolioHoldings
    ? holdingsStatusMessage({
      anyFailed: portfolioHoldings.anyFailed,
      heldCount: portfolioHoldings.held.length,
      nativeRaw: nativeEntry?.ok ? nativeEntry.raw : null,
    })
    : '';

  const pricesLoading = chainlink.status === 'loading';
  const nativeQuote = nativeToken
    ? quoteToken(nativeToken, nativeEntry, chainlink)
    : { status: pricesLoading ? 'loading' : (hasAnyPriceFeed(activeChainId) ? 'unavailable' : 'none') };
  const heldQuotes = (portfolioHoldings?.held || []).map((token) => {
    const meta = chainTokens.find((item) => item.symbol === token.symbol);
    const entry = visibleBalances[token.symbol];
    return { ...token, quote: meta ? quoteToken(meta, entry, chainlink) : { status: 'none' } };
  });
  const usdParts = [];
  if (balancesReady && nativeQuote.status === 'live') usdParts.push(nativeQuote.usd);
  for (const row of heldQuotes) {
    if (row.quote.status === 'live') usdParts.push(row.quote.usd);
  }
  const anyLiveUsd = usdParts.length > 0;
  const anyMissingUsd = Boolean(balancesReady && (
    (nativeToken && nativeEntry?.ok && nativeQuote.status !== 'live')
    || heldQuotes.some((row) => row.quote.status !== 'live')
  ));
  const zeroBalances = allListedBalancesZero(chainTokens, visibleBalances, balancesReady);
  const totalUsdDisplay = anyLiveUsd
    ? formatUsd(usdParts.reduce((sum, value) => sum + value, 0))
    : zeroBalances ? formatUsd(0) : null;
  const nativeSymbol = portfolioNativeSymbol(nativeToken?.symbol, nativeBalance?.symbol);
  const nativeIsZero = Boolean(nativeEntry?.ok && nativeEntry.raw === 0n);
  const usdcEntry = visibleBalances.USDC;
  const heldPriced = heldQuotes.some((row) => row.quote.status === 'live');
  const headlineChoices = portfolioHeadlineChoices({
    nativeIsZero,
    totalUsd: totalUsdDisplay || '',
    usdcText: nativeIsZero && usdcEntry?.ok && usdcEntry.raw > 0n ? `${usdcEntry.display} USDC` : '',
    heldPriced,
  });
  const displayBalance = portfolioHeadline({
    connected: isConnected,
    loading: Boolean(isConnected && portfolioSupported && balancesLoading),
    entry: nativeEntry,
    symbol: nativeSymbol,
    totalUsd: headlineChoices.totalUsd,
    usdcText: headlineChoices.usdcText,
  });
  const nativeLine = nativeIsZero && nativeEntry?.ok ? `${nativeEntry.display} ${nativeSymbol}` : '';
  const visibleHoldings = portfolioVisibleHoldings({
    nativeLine,
    headline: displayBalance,
    held: heldQuotes,
  });
  const portfolioStatusText = !isConnected
    ? 'Wallet not connected'
    : !portfolioSupported
      ? unsupportedNetworkCopy(activeChainId, 'Unsupported network')
      : balancesLoading
        ? 'Loading balance…'
        : nativeEntry?.ok
          ? ''
          : 'Unavailable';
  const peg = usdcPegStatus(pricesLoading ? { status: 'loading' } : chainlink.usdcUsd);

  return (
    <main className="dashboard-shell min-h-screen min-w-0 overflow-x-clip bg-gradient-to-br from-slate-950 via-gray-900 to-black text-white p-4 sm:p-6 max-w-7xl mx-auto">
      <header className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-4xl sm:text-5xl font-extrabold bg-gradient-to-r from-cyan via-blue-200 to-purple-200 bg-clip-text text-transparent break-words">VeriYield</h1>
          <p className="mt-1 flex flex-col gap-1 text-sm text-cyan-300/70 sm:block">
            <span className="break-words">Verified SI Agents for Multi-Chain Yield</span>
            <Link href="/solana" className="inline-flex min-h-11 items-center text-cyan hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan sm:ml-3">Solana Dashboard</Link>
          </p>
        </div>
        <div className="max-w-full min-w-0">
          <ConnectButton />
        </div>
      </header>

      <FirstRunChecklist
        connected={isConnected}
        address={address}
        chainId={activeChainId}
        status={status}
        connector={connector}
        activityEntries={activity.entries}
      />

      {feedback && (
        <div role="status" aria-live="polite" className="mb-6 p-4 bg-gradient-to-r from-cyan-500/20 to-blue-500/20 text-cyan-300 rounded-xl text-sm border border-cyan-500/40 flex items-center gap-2">
          <Zap size={16} /> {feedback}
        </div>
      )}

      {/* CRE Verified stays preview copy. The Aave line is a supply rate, not vault earnings. */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
        <div className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl hover:shadow-cyan-500/20 transition-all duration-300">
          <h2 className="text-lg mb-3 flex items-center gap-2 text-cyan-400"><Wallet size={20} /> Portfolio</h2>
          {isConnected && !portfolioSupported ? (
            <p className="text-sm text-gray-300">{unsupportedNetworkCopy(activeChainId, "This network isn't supported. Switch to a supported network to see balances.")}</p>
          ) : (
            <p className="text-3xl font-bold text-white" aria-busy={displayBalance === '…' ? 'true' : undefined}>
              {displayBalance === '…' ? (
                <>
                  <span className="inline-block h-9 w-40 max-w-full animate-pulse rounded-md bg-slate-700/80 align-middle" aria-hidden="true" />
                  <span className="sr-only">{displayBalance}</span>
                </>
              ) : displayBalance}
            </p>
          )}
          {showNativeNotional({
            connected: isConnected,
            supported: portfolioSupported,
            quoteLive: nativeQuote.status === 'live',
            nativeIsZero,
          }) && (
            <p className="text-sm text-gray-300 mt-1">
              {nativeQuote.display}{' '}
              <LiveFeedLabel />
            </p>
          )}
          {isConnected && portfolioSupported && (
            balancesLoading ? (
              <p className="text-sm text-gray-400 mt-3">…</p>
            ) : (
              <div className="mt-3 space-y-1">
                <p className="text-xs text-gray-400">Wallet balances (this network)</p>
                {visibleHoldings.showNative ? (
                  <p className="text-sm text-gray-300">{nativeLine}</p>
                ) : null}
                {visibleHoldings.tokens.map((token) => (
                  <p key={token.symbol} className="text-sm text-gray-300">
                    {token.display} {token.symbol}{token.symbol === 'vyUSDC-test' ? ' · Your vault shares' : ''}
                    {token.quote.status === 'live' ? (
                      <>
                        {' · '}{token.quote.display}{' '}
                        <LiveFeedLabel />
                      </>
                    ) : (
                      <>
                        {' · '}
                        <span className="text-gray-400">{priceStatusCopy(token.quote.status)}</span>
                      </>
                    )}
                  </p>
                ))}
                {holdingsNote ? (
                  <p role="status" aria-live="polite" className="text-sm text-gray-400">{holdingsNote}</p>
                ) : null}
                {totalUsdDisplay ? (
                  <p className="text-sm text-white mt-2">
                    {anyMissingUsd && !zeroBalances ? 'Total USD (partial)' : 'Total USD'} {totalUsdDisplay}
                    {anyLiveUsd ? <>{' '}<LiveFeedLabel /></> : null}
                  </p>
                ) : balancesReady && pricesLoading ? (
                  <p className="text-sm text-gray-400 mt-2">Total USD …</p>
                ) : balancesReady ? (
                  <p className="text-sm text-gray-400 mt-2">
                    Total USD {priceStatusCopy(hasAnyPriceFeed(activeChainId) ? 'unavailable' : 'none')}
                  </p>
                ) : null}
              </div>
            )
          )}
          <p className="text-xs text-gray-300 mt-3">
            {peg.live ? (
              <>{peg.text}{' '}<LiveFeedLabel /></>
            ) : (
              <span className="text-gray-400">{peg.text}</span>
            )}
          </p>
          {activeChainId === ROBINHOOD_CHAIN_ID ? (
            <p className="text-xs text-gray-400 mt-2">Yield is not yet available on Robinhood Chain. USDG is Global Dollar. Tokenized stock assets are not supported or offered.</p>
          ) : null}
          <p className={`text-xs mt-2 ${aaveApy.status === 'live' ? 'text-gray-300' : 'text-gray-400'}`}>
            {aaveApy.text}
            {aaveRateDetail(aaveApy.status)}
          </p>
          {vaultHistory.returnText ? (
            <p className="text-xs text-gray-300 mt-1">{vaultHistory.returnText}</p>
          ) : null}
          {portfolioStatusText ? (
            <p role="status" aria-live="polite" className="text-xs text-gray-400 mt-3">{portfolioStatusText}</p>
          ) : null}
        </div>

        <div className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl hover:shadow-cyan-500/20 transition-all duration-300">
          <h2 className="text-lg mb-3 flex items-center gap-2 text-cyan-400"><Activity size={20} /> SI Agent</h2>
          <ChainlinkStatusLines />
          {agentStatus.mode === "preview" ? null : (
            <>
              {agentStatus.headline ? <p className="text-sm text-gray-300 mt-3">{agentStatus.headline}</p> : null}
              {agentStatus.lines.map((line) => (
                <p key={line} className="text-sm text-gray-300 mt-2">
                  {line}
                  {line.startsWith("Idle ") ? <InfoTip term="idle and in the strategy" text="Idle: USDC sitting in the vault, ready to withdraw. In the strategy: USDC lent out to earn yield." /> : null}
                  {line.startsWith("Allocator") ? <InfoTip term="allocator" text="Allocator: an address allowed to move vault funds between idle and the strategy." /> : null}
                  {line.startsWith("Keeper") || line.startsWith("No keeper") || line.startsWith("Reading keeper") ? <InfoTip term="keeper" text="Keeper: an automated contract allowed to move funds for the strategy. Registered means it is allowed right now." /> : null}
                </p>
              ))}
            </>
          )}
          <DetailsSection>
            <p className="text-xs text-gray-400">Off-chain runner: checks run on the VeriYield server. CRE DON: a Chainlink network of nodes that can run the same checks. The runner is not a CRE DON run.</p>
          </DetailsSection>
          <ChainlinkEthUsdLine key={isConnected ? String(activeChainId) : 'disconnected'} chainId={activeChainId} connected={isConnected} usdcPeg={peg} />
          <p className="text-xs text-emerald-400 mt-3">CRE Verified: Preview, not live</p>
        </div>

        <div className="min-w-0 bg-slate-700 p-6 rounded-2xl border-2 border-slate-200 shadow-xl hover:border-white transition-all duration-300">
          <h2 className="text-lg mb-3 flex items-center gap-2 text-cyan-400"><Shield size={20} /> Risk Profile</h2>
          <p className="text-2xl font-semibold">{risk}</p>
          <p className="text-sm text-gray-300 mt-1">
            {guardrailCardExposure(maxExposure)}
            <InfoTip term="max exposure" text="Preview limit (browser only, not enforced on-chain). It is saved in this browser session only and does not limit any vault transaction." />
          </p>
          {vaultLimits.lines?.length ? (
            <div className="mt-3 space-y-1">
              {vaultLimits.lines.map((line) => (
                <p key={line} className="text-xs text-gray-300 break-words">
                  {line}
                  {line.startsWith("Idle floor") ? <InfoTip term="idle floor" text="Idle floor: the share of vault USDC kept unlent in the vault so withdrawals can be paid quickly." /> : null}
                  {line.startsWith("Epoch move cap") ? <InfoTip term="epoch move cap" text="Epoch move cap: the most the vault may move in one period, and the cooldown is the wait between moves." /> : null}
                  {line.startsWith("Deposit cap") ? <InfoTip term="deposit cap" text="Deposit cap: the most USDC the vault will hold in total." /> : null}
                </p>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => {
              const opening = !showGuardrails;
              if (opening) {
                setDraftRisk(risk);
                setDraftExposure(maxExposure);
              }
              setShowGuardrails(opening);
              setFeedback(opening ? 'Guardrails opened' : 'Guardrails closed');
            }}
            className="mt-4 bg-cyan text-navy text-sm px-5 py-2 rounded-lg font-semibold transition hover:bg-white focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
          >
            Adjust Guardrails
          </button>
          {showGuardrails && (
            <div className="mt-4 p-4 bg-gray-800/90 rounded-xl text-sm border border-cyan-500/30">
              <label className="block mb-1 text-gray-300">Risk Profile</label>
              <select
                value={draftRisk}
                onChange={(e) => setDraftRisk(e.target.value)}
                className="w-full min-h-11 p-2 text-base bg-gray-700 rounded mb-2 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
              >
                <option value="Conservative">Conservative</option>
                <option value="Balanced">Balanced</option>
                <option value="Aggressive">Aggressive</option>
              </select>
              <label className="block mb-1 text-gray-300">Max Exposure (%)</label>
              <input
                type="text"
                inputMode="decimal"
                value={draftExposure}
                onChange={(e) => setDraftExposure(e.target.value)}
                className="w-full min-h-11 p-2 text-base bg-gray-700 rounded mb-2 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
              />
              <p className="text-xs text-gray-400 mb-3">{selectorChainList()}</p>
              <button
                type="button"
                onClick={() => {
                  const trimmed = draftExposure.trim();
                  const numeric = Number(trimmed);
                  if (!/^\d+(\.\d+)?$/.test(trimmed) || numeric < 0 || numeric > 100) {
                    setFeedback('Enter a max exposure from 0 to 100.');
                    return;
                  }
                  const saved = writeGuardrails(window.sessionStorage, { risk: draftRisk, maxExposure: trimmed });
                  if (!saved.ok) {
                    setFeedback('Guardrails could not be saved in this browser session.');
                    return;
                  }
                  setRisk(saved.risk);
                  setMaxExposure(saved.maxExposure);
                  setShowGuardrails(false);
                  setFeedback(`Guardrails saved for this browser session (simulated): ${saved.risk}, max exposure ${saved.maxExposure}%.`);
                  activity.log('Guardrails saved', guardrailSessionCopy(saved.risk, saved.maxExposure));
                }}
                className="w-full bg-cyan text-black py-2 rounded-lg font-semibold"
              >
                Save
              </button>
            </div>
          )}
        </div>
      </div>

      <VaultOraclePanel chainId={activeChainId} chainlink={chainlink} peg={peg} address={address} connected={isConnected} />
      <div id="testnet-vault">
      <VaultActions
        chainId={activeChainId}
        address={address}
        isConnected={isConnected}
        onActivity={activity.log}
      />
      </div>
      <VaultAccounting chainId={activeChainId} />

      {/* On Base Sepolia the Testnet vault panel is the only Deposit and Withdraw. */}
      {actionMode === 'vault-panel' ? null : (
      <div className="mb-8">
        <div className="flex flex-col sm:flex-row gap-4">
          <button
            type="button"
            disabled={actionsBlocked && actionMode !== 'vault-panel'}
            onClick={() => {
              if (actionMode === 'vault-panel') {
                setShowDeposit(false);
                setShowWithdraw(false);
                document.getElementById('testnet-vault')?.scrollIntoView({ block: 'start' });
                setFeedback('Use the Testnet vault panel for a Base Sepolia deposit or withdraw.');
                return;
              }
              setShowDeposit(!showDeposit);
              setShowWithdraw(false);
              setFeedback(showDeposit ? 'Deposit closed' : 'Deposit opened');
            }}
            className="bg-cyan text-navy px-8 py-4 rounded-xl font-bold text-lg shadow-lg shadow-cyan/40 transition hover:bg-white focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-100 disabled:shadow-none disabled:hover:bg-slate-700 disabled:ring-2 disabled:ring-slate-200"
          >
            Deposit
          </button>
          <button
            type="button"
            disabled={actionsBlocked && actionMode !== 'vault-panel'}
            onClick={() => {
              if (actionMode === 'vault-panel') {
                setShowDeposit(false);
                setShowWithdraw(false);
                document.getElementById('testnet-vault')?.scrollIntoView({ block: 'start' });
                setFeedback('Use the Testnet vault panel for a Base Sepolia deposit or withdraw.');
                return;
              }
              setShowWithdraw(!showWithdraw);
              setShowDeposit(false);
              setFeedback(showWithdraw ? 'Withdraw closed' : 'Withdraw opened');
            }}
            className="min-h-11 bg-gray-800 hover:bg-gray-700 px-8 py-4 rounded-xl font-bold text-lg transition border border-gray-600 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
          >
            Withdraw
          </button>
        </div>

        {actionsBlocked && (
          <p className="mt-4 text-sm text-gray-300">{unsupportedNetworkCopy(activeChainId, "This network isn't supported. Switch to a supported network to deposit or withdraw.")}</p>
        )}

        {showDeposit && actionMode === 'simulated' && (
          <div className="mt-5 p-6 bg-gray-900/90 rounded-2xl border border-cyan-500/40 shadow-2xl">
            <h3 className="text-xl mb-4 font-semibold text-cyan-300">{simulatedModalTitle('deposit')}</h3>
            <label className="block mb-2 text-sm text-gray-300">Asset</label>
            <select value={selectedAsset} onChange={(e) => setDepositAsset(e.target.value)} className="w-full min-h-11 p-3 text-base bg-gray-800 rounded-lg mb-4 text-white border border-cyan-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan">
              {availableAssets.map((asset) => {
                const bal = visibleBalances[asset];
                return (
                  <option key={asset} value={asset}>
                    {asset}{bal ? ` (${bal.display})` : ''}
                  </option>
                );
              })}
            </select>
            {selectedAsset && (
              <p className="text-sm text-cyan-400 mb-3">Available: {availableText} {selectedAsset}</p>
            )}
            <input aria-label={selectedAsset ? `Deposit amount (${selectedAsset})` : 'Deposit amount'} type="text" inputMode="decimal" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder={`Amount (${selectedAsset})`} className="w-full min-h-11 p-3 text-base bg-gray-800 rounded-lg mb-4 text-white border border-cyan-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan" />
            {depositError && (
              <p role="status" aria-live="polite" className="text-sm text-gray-300 -mt-2 mb-4">{depositError}</p>
            )}
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback('Deposit cancelled'); }} className="flex-1 bg-gray-700 py-3 rounded-lg">Cancel</button>
              <button
                type="button"
                disabled={Boolean(depositError)}
                onClick={() => {
                  if (depositError || !selectedAsset) return;
                  const message = simulatedActionCopy('deposit', depositAmount, selectedAsset);
                  activity.log('Simulated deposit', message);
                  setShowDeposit(false);
                  setFeedback(message);
                  setDepositAmount('');
                }}
                aria-label={depositError === 'Loading balance…' ? 'Loading balance before you deposit.' : !isConnected ? 'Connect a wallet to deposit.' : 'Confirm deposit'}
                className="flex-1 bg-cyan text-black py-3 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"
              >
                {depositError === 'Loading balance…' ? 'Loading balance…' : !isConnected ? 'Connect wallet' : 'Confirm'}
              </button>
            </div>
          </div>
        )}

        {showWithdraw && actionMode === 'simulated' && (
          <div className="mt-5 p-6 bg-gray-900/90 rounded-2xl border border-gray-600 shadow-2xl">
            <h3 className="text-xl mb-4 font-semibold">{simulatedModalTitle('withdraw')}</h3>
            {selectedAsset && (
              <p className="text-sm text-cyan-400 mb-3">Available: {availableText} {selectedAsset}</p>
            )}
            <input aria-label={selectedAsset ? `Withdraw amount (${selectedAsset})` : 'Withdraw amount'} type="text" inputMode="decimal" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder={selectedAsset ? `Amount (${selectedAsset})` : 'Amount'} className="w-full min-h-11 p-3 text-base bg-gray-800 rounded-lg mb-4 text-white border border-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan" />
            {withdrawError && (
              <p role="status" aria-live="polite" className="text-sm text-gray-300 -mt-2 mb-4">{withdrawError}</p>
            )}
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback('Withdraw cancelled'); }} className="flex-1 bg-gray-700 py-3 rounded-lg">Cancel</button>
              <button
                type="button"
                disabled={Boolean(withdrawError)}
                onClick={() => {
                  if (withdrawError || !selectedAsset) return;
                  const message = simulatedActionCopy('withdraw', withdrawAmount, selectedAsset);
                  activity.log('Simulated withdrawal', message);
                  setShowWithdraw(false);
                  setFeedback(message);
                  setWithdrawAmount('');
                }}
                aria-label={withdrawError === 'Loading balance…' ? 'Loading balance before you withdraw.' : !isConnected ? 'Connect a wallet to withdraw.' : 'Confirm withdrawal'}
                className="flex-1 bg-cyan text-black py-3 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"
              >
                {withdrawError === 'Loading balance…' ? 'Loading balance…' : !isConnected ? 'Connect wallet' : 'Confirm'}
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
        <h2 className="text-lg mb-2 text-cyan-400">{vaultHistory.view.mode === 'sample' ? 'Sample chart (Preview)' : vaultHistory.view.title}</h2>
        <p className="text-xs text-gray-400 mb-4">{vaultHistory.view.caption}</p>
        {vaultHistory.view.mode === 'loading' ? null : (
        <div className="w-full min-w-0 overflow-hidden">
        <ResponsiveContainer width="100%" height={220}>
          {vaultHistory.view.mode === 'live' ? (
            <LineChart data={vaultHistory.view.points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
              <XAxis dataKey="label" stroke="#94a3b8" fontSize={12} />
              <YAxis stroke="#94a3b8" fontSize={12} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', border: '1px solid #22d3ee', borderRadius: '8px' }} />
              <Line type="monotone" dataKey="value" name="USDC per share" stroke="#22d3ee" strokeWidth={3} dot={{ fill: '#22d3ee', r: 5 }} />
            </LineChart>
          ) : (
            <LineChart data={mockPerformance}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
              <XAxis dataKey="day" stroke="#94a3b8" fontSize={12} />
              <YAxis stroke="#94a3b8" fontSize={12} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', border: '1px solid #22d3ee', borderRadius: '8px' }} />
              <Line type="monotone" dataKey="value" name="Sample index (not a return)" stroke="#22d3ee" strokeWidth={3} dot={{ fill: '#22d3ee', r: 5 }} />
            </LineChart>
          )}
        </ResponsiveContainer>
        </div>
        )}
      </div>

      <ActivityLogList isConnected={isConnected} entries={activity.entries} onClear={activity.clear} status={status} />
    </main>
  );
}
