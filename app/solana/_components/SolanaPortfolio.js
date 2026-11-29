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
  const solText = !address
    ? null
    : loading
      ? '…'
      : failed || !snapshot?.sol?.ok
        ? 'unavailable'
        : displayAmount(snapshot.sol.raw, SOL_DECIMALS);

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
    <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl">
      <h2 className="text-lg mb-3 flex items-center gap-2 text-cyan">
        <Wallet size={20} /> Solana Portfolio
      </h2>
      {sessionUnavailable ? (
        <>
          {address ? (
            <p className="text-xs text-gray-400 mb-4">
              {shortenAddress(address)} · mainnet · read-only
            </p>
          ) : null}
          <p className="text-sm text-gray-300">Balances unavailable.</p>
        </>
      ) : !address ? (
        <p className="text-sm text-gray-300">Connect a Solana wallet to view balances.</p>
      ) : (
        <>
          <p className="text-xs text-gray-400 mb-4">
            {shortenAddress(address)} · mainnet · read-only
          </p>
          <div className="flex items-center justify-between border-b border-gray-700/50 py-2">
            <span className="font-medium">SOL</span>
            <span className="font-mono text-sm">{solText}</span>
          </div>
          {loading ? (
            <div className="flex items-center justify-between py-2 text-sm text-gray-300">
              <span>Tokens</span>
              <span>…</span>
            </div>
          ) : null}
          {!loading && held.map(({ token, raw }) => (
            <div key={token.mint} className="flex items-center justify-between border-b border-gray-700/50 py-2">
              <span className="font-medium" title={token.name}>{token.symbol}</span>
              <span className="font-mono text-sm">{displayAmount(raw, token.decimals)}</span>
            </div>
          ))}
          {!loading && (failed || tokensUnavailable) ? (
            <p className="mt-4 text-sm text-gray-300">Token balances unavailable.</p>
          ) : null}
          {!loading && !failed && tokensPartial ? (
            <p className="mt-4 text-sm text-gray-300">Some token balances are unavailable.</p>
          ) : null}
          {!loading && !failed && !tokensUnavailable && !tokensPartial && held.length === 0 ? (
            <p className="mt-4 text-sm text-gray-300">No listed tokens in this wallet.</p>
          ) : null}
        </>
      )}
    </div>
  );
}
