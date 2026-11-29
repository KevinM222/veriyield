'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSelectedWalletAccount } from '@solana/react';
import { Wallet } from 'lucide-react';
import { readSolanaBalances } from '../_lib/balances';
import { formatAmount, shortenAddress } from '../_lib/format';
import { sumListedBalances } from '../_lib/holdings';
import { SOL_DECIMALS, SOLANA_TOKENS } from '../_lib/tokens';
import { useSolanaRpc, useSolanaSessionReady, useSolanaSessionUnavailable } from './SolanaProvider';

function displayAmount(raw, decimals) {
  const formatted = formatAmount(raw, decimals);
  return formatted == null ? 'unavailable' : formatted;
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
    !sessionReady || (!query.data && (query.isPending || query.isFetching))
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

  return (
    <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl hover:shadow-cyan-500/20 transition-all duration-300">
      <h2 className="text-lg mb-3 flex items-center gap-2 text-cyan-400">
        <Wallet size={20} /> Solana Portfolio
      </h2>
      {sessionUnavailable ? (
        <>
          <p className="text-3xl font-bold text-white">Balances unavailable.</p>
          {address ? (
            <p className="text-xs text-gray-400 mt-3">
              {shortenAddress(address)} · mainnet · read-only
            </p>
          ) : (
            <p className="text-xs text-gray-400 mt-3">Read-only mainnet balances</p>
          )}
        </>
      ) : !address ? (
        <>
          <p className="text-3xl font-bold text-white">Connect wallet</p>
          <p className="text-sm text-gray-300 mt-3">Connect a Solana wallet to view balances.</p>
          <p className="text-xs text-gray-400 mt-3">Wallet not connected</p>
        </>
      ) : (
        <>
          <p className="text-3xl font-bold text-white">{solHeadline}</p>
          <div className="mt-3 space-y-1">
            {loading ? <p className="text-sm text-gray-400">…</p> : null}
            {!loading && held.map(({ token, raw }) => (
              <p key={token.mint} className="text-sm text-gray-300" title={token.name}>
                {displayAmount(raw, token.decimals)} {token.symbol}
              </p>
            ))}
            {!loading && (failed || tokensUnavailable) ? (
              <p className="text-sm text-gray-400">Token balances unavailable.</p>
            ) : null}
            {!loading && !failed && tokensPartial ? (
              <p className="text-sm text-gray-400">Some token balances are unavailable.</p>
            ) : null}
            {!loading && !failed && !tokensUnavailable && !tokensPartial && held.length === 0 ? (
              <p className="text-sm text-gray-400">No tokens yet</p>
            ) : null}
          </div>
          <p className="text-xs text-gray-400 mt-3">
            {shortenAddress(address)} · mainnet · read-only
          </p>
        </>
      )}
    </div>
  );
}
