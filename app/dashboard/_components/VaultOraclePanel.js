"use client";

import { oracleHealth } from "../_lib/oracleHealth";
import { vaultStatusCopy } from "../_lib/positionReadout";
import { useVaultHookState } from "../_hooks/useVaultHookState";

function Line({ children, muted, live }) {
  return (
    <p
      className={`text-xs ${muted ? "text-gray-400" : "text-gray-300"}`}
      role={live ? "status" : undefined}
      aria-live={live ? "polite" : undefined}
    >
      {children}
    </p>
  );
}

export function VaultOraclePanel({ chainId, chainlink, peg }) {
  const { deployment, hook, enabled } = useVaultHookState(chainId);
  const health = oracleHealth(chainId, chainlink, peg);
  const statusCopy = vaultStatusCopy(chainId, deployment.status);

  return (
    <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
      <h2 className="text-sm mb-2 text-cyan-400">Vault</h2>
      <div className="space-y-1">
        <Line>
          Status: {deployment.label}
          {statusCopy.suffix}
        </Line>
        {statusCopy.pointer ? <Line>{statusCopy.pointer}</Line> : null}
        {enabled && hook?.status === "live" ? (
          <Line live>
            Hook cap {hook.cap != null ? hook.cap.toString() : "Unavailable"}
            {hook.launchUnpaused === false ? " · deposits not unpaused" : null}
            {hook.pausedUntil != null && hook.pausedUntil > 0n ? " · pause window set" : null}
          </Line>
        ) : enabled && hook?.status === "loading" ? (
          <Line muted live>Loading hook state…</Line>
        ) : enabled && hook?.status === "unavailable" ? (
          <Line muted live>Hook state is unavailable.</Line>
        ) : null}
        <Line muted={health.peg.status !== "live"}>
          {health.peg.text}
          {health.peg.live && health.peg.inBand === false ? " · oracle would block a depeg" : null}
        </Line>
        <Line muted={health.sequencer.status !== "live" && health.sequencer.status !== "none"}>
          {health.sequencer.text}
        </Line>
        <Line muted={health.freshness.status !== "live"}>
          {health.freshness.text}
        </Line>
        {!enabled ? (
          <Line muted>On-chain vault reads stay off until official Base or Base Sepolia addresses are published.</Line>
        ) : null}
      </div>
    </div>
  );
}
