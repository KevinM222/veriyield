"use client";

import { DetailsSection } from "./PlainHelp";
import { oracleHealth, oracleStatusLines } from "../_lib/oracleHealth";
import { TESTNET_VAULT_LIVE, vaultStatusCopy } from "../_lib/positionReadout";
import { useVaultHookState } from "../_hooks/useVaultHookState";
import { useVaultPosition } from "../_hooks/useVaultPosition";
import { getPriceFeed } from "../_lib/chainlinkFeeds";
import { BASE_SEPOLIA_CHAIN_ID } from "../_lib/vaultDeployments";
import { formatFeedStaleness, formatHookCapLine, presentPositionLines, staleAfterSeconds } from "../_lib/vaultLiveFacts";

function Line({ children, muted, live }) {
  return (
    <p
      className={`text-xs break-words ${muted ? "text-gray-400" : "text-gray-300"}`}
      role={live ? "status" : undefined}
      aria-live={live ? "polite" : undefined}
    >
      {children}
    </p>
  );
}

export function VaultOraclePanel({ chainId, chainlink, peg, address, connected }) {
  const { deployment, hook, enabled } = useVaultHookState(chainId);
  const health = oracleHealth(chainId, chainlink, peg);
  const statusLines = oracleStatusLines(health);
  const statusCopy = vaultStatusCopy(chainId, deployment.status);
  const onSepolia = Number(chainId) === BASE_SEPOLIA_CHAIN_ID;
  const positionLines = presentPositionLines(useVaultPosition(chainId, address, connected));
  const heartbeat = getPriceFeed(chainId, "USDC/USD")?.heartbeat;
  // The sequencer line stays in Details only while it is fine: up, or bypassed
  // on Base Sepolia. Down, loading, unavailable, or no feed shows in the main view.
  const sequencerStatus = health.sequencer?.status;
  const sequencerFine = sequencerStatus === "live" || sequencerStatus === "bypassed";
  const feedLine = formatFeedStaleness({
    quote: chainlink?.usdcUsd,
    nowSeconds: Math.floor(Date.now() / 1000),
    staleAfterSeconds: staleAfterSeconds(heartbeat),
    depositHook: onSepolia,
  });

  return (
    <div className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
      <h2 className="text-lg font-semibold mb-2 text-cyan-400">Vault</h2>
      <div className="space-y-1">
        <Line>
          Status: {deployment.label}
          {statusCopy.suffix}
        </Line>
        {statusCopy.pointer ? <Line>{statusCopy.pointer}</Line> : null}
        {onSepolia && enabled ? positionLines.map((line) => (
          <Line key={line} live>{line}</Line>
        )) : null}
        {enabled && hook?.status === "live" ? (
          <Line live>
            {formatHookCapLine({
              cap: hook.cap,
              remaining: hook.availableDepositLimit,
              launchUnpaused: hook.launchUnpaused,
              pausedUntil: hook.pausedUntil,
            })}
          </Line>
        ) : enabled && hook?.status === "loading" ? (
          <Line muted live>Loading hook state…</Line>
        ) : enabled && hook?.status === "unavailable" ? (
          <Line muted live>Hook state is unavailable.</Line>
        ) : null}
        {statusLines.filter((line) => line.id !== "sequencer").map((line) => (
          <Line key={line.id} muted={line.muted}>
            {line.text}
            {line.id === "peg" && health.peg.live && health.peg.inBand === false ? " · oracle would block a depeg" : null}
          </Line>
        ))}
        {feedLine ? <Line muted={feedLine.status !== "fresh"} live>{feedLine.text}</Line> : null}
        {!sequencerFine ? statusLines.filter((line) => line.id === "sequencer").map((line) => (
          <Line key={line.id} muted={line.muted} live>{line.text}</Line>
        )) : null}
        {sequencerFine && statusLines.some((line) => line.id === "sequencer") ? (
          <DetailsSection>
            {statusLines.filter((line) => line.id === "sequencer").map((line) => (
              <Line key={line.id} muted={line.muted}>{line.text}</Line>
            ))}
            <Line muted>Sequencer check: Base Sepolia has no Chainlink sequencer feed, so the testnet vault skips that check.</Line>
          </DetailsSection>
        ) : null}
        {!enabled ? (
          <Line muted>{TESTNET_VAULT_LIVE}</Line>
        ) : null}
      </div>
    </div>
  );
}
