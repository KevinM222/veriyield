"use client";

import { useVaultAccounting } from "../_hooks/useVaultAccounting";
import { useRealizedVaultApy } from "../_hooks/useRealizedVaultApy";

export function VaultAccountingView({ model }) {
  if (!model?.visible) return null;
  return (
    <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
      <h2 className="text-sm mb-2 text-cyan-400">Vault accounting</h2>
      <div className="space-y-1" role="status" aria-live="polite" aria-busy={model.status === "loading" ? "true" : "false"}>
        <p className="text-sm text-gray-300">Price per share: {model.pricePerShare}</p>
        <p className="text-sm text-gray-300">Assets for 1.0 share (convertToAssets): {model.converted}</p>
        <p className="text-sm text-gray-300">Total assets: {model.totalAssetsText}</p>
        {model.realizedApy ? <p className="text-sm text-gray-300">{model.realizedApy}</p> : null}
      </div>
    </section>
  );
}

export function VaultAccounting({ chainId }) {
  const model = useVaultAccounting(chainId);
  const realizedApy = useRealizedVaultApy(chainId);
  return <VaultAccountingView model={{ ...model, realizedApy: model.visible ? realizedApy : "" }} />;
}
