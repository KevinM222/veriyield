"use client";

import Link from "next/link";
import { Globe } from "lucide-react";
import { useChainStatus } from "../_hooks/useChainStatus";

function statusClasses(displayStatus) {
  if (displayStatus === "live") {
    return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  }
  if (displayStatus === "coming_soon") {
    return "border-cyan-500/30 bg-cyan-500/10 text-cyan-200";
  }
  if (displayStatus === "retired") {
    return "border-gray-600 bg-gray-800/80 text-gray-400";
  }
  if (displayStatus === "solana_separate") {
    return "border-purple-400/40 bg-purple-500/15 text-purple-200";
  }
  return "border-amber-500/40 bg-amber-500/15 text-amber-200";
}

function shortAddr(addr) {
  if (typeof addr !== "string" || addr.length < 12) return null;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function ChainStatusListView({ loading, error, stale, chains }) {
  const hasSolanaEntry = Array.isArray(chains) && chains.some((c) => c?.type === "svm");

  return (
    <section
      aria-labelledby="network-status-heading"
      className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-5 sm:p-6 rounded-2xl border border-cyan-500/20 shadow-xl mb-8"
      data-testid="chain-status-section"
    >
      <div className="mb-4">
        <h2 id="network-status-heading" className="text-lg font-semibold text-cyan-400 flex items-center gap-2">
          <Globe size={18} aria-hidden="true" />
          <span>Network Availability</span>
        </h2>
        <p className="text-xs text-gray-400 mt-1 break-words">
          Display-only deployment status verified from published manifests and live reads.
          {stale ? " · Stale" : ""}
        </p>
      </div>

      {loading ? (
        <p role="status" aria-live="polite" className="text-sm text-gray-400">
          Checking network deployments…
        </p>
      ) : error ? (
        <p role="status" aria-live="polite" className="text-sm text-gray-400">
          Network deployment status is unavailable right now.
        </p>
      ) : (
        <ul className="space-y-2.5">
          {chains.map((chain) => {
            const vaultShort = shortAddr(chain.vault);
            const explorerVault = chain.explorer && chain.vault && chain.type === "evm"
              ? `${chain.explorer}/address/${chain.vault}`
              : null;
            return (
              <li
                key={`${chain.type}-${chain.chainId}-${chain.version ?? "default"}`}
                data-testid={`chain-row-${chain.chainId}`}
                className="min-w-0 rounded-xl border border-gray-700/70 bg-slate-950/60 px-4 py-3 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-white break-words">
                    {chain.name}
                    {chain.version ? <span className="text-xs text-gray-400 ml-1.5">{chain.version}</span> : null}
                  </p>
                  <p className="text-xs text-gray-400 break-words">
                    {chain.type === "svm" ? "Solana" : `Chain ${chain.chainId}`}
                    {vaultShort ? ` · Vault ${vaultShort}` : ""}
                  </p>
                  {explorerVault ? (
                    <a
                      href={explorerVault}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center text-xs text-cyan underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                    >
                      View vault on explorer
                    </a>
                  ) : null}
                  {chain.type === "svm" ? (
                    <Link
                      href="/solana"
                      className="inline-flex min-h-11 items-center text-xs text-cyan underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                    >
                      Open Solana Dashboard
                    </Link>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusClasses(chain.displayStatus)}`}
                    data-testid={`chain-badge-${chain.chainId}`}
                  >
                    {chain.label}
                  </span>
                  {chain.coverageBadge ? (
                    <span
                      className="max-w-[12rem] rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-right text-xs font-medium text-amber-200 break-words"
                      data-testid={`chain-coverage-${chain.chainId}`}
                    >
                      {chain.coverageBadge}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}

          {!hasSolanaEntry ? (
            <li
              data-testid="chain-row-solana-slot"
              className="min-w-0 rounded-xl border border-gray-700/70 bg-slate-950/60 px-4 py-3 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-white">Solana</p>
                <p className="text-xs text-gray-400 break-words">
                  Managed on the separate Solana dashboard.
                </p>
                <Link
                  href="/solana"
                  className="inline-flex min-h-11 items-center text-xs text-cyan underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                >
                  Open Solana Dashboard
                </Link>
              </div>
              <span className="shrink-0 rounded-full border border-purple-400/40 bg-purple-500/15 px-2.5 py-0.5 text-xs font-medium text-purple-200">
                Solana dashboard
              </span>
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
}

export function ChainStatusList() {
  const status = useChainStatus();
  return <ChainStatusListView {...status} />;
}
