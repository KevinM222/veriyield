"use client";

import { Activity, Bot, RefreshCw, ShieldAlert } from "lucide-react";
import { useAgentOverview } from "../_hooks/useAgentOverview";
import { useChainStatus } from "../_hooks/useChainStatus";

const CARD_ICONS = {
  sentinel: ShieldAlert,
  keeper: Activity,
  rebalancer: RefreshCw,
  trading: Bot,
};

function badgeClasses(tone) {
  if (tone === "live") {
    return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  }
  if (tone === "warn" || tone === "preview") {
    return "border-amber-500/40 bg-amber-500/15 text-amber-200";
  }
  return "border-gray-600 bg-gray-800/80 text-gray-300";
}

function PnlPeriodBlock({ period }) {
  return (
    <div className="rounded-xl border border-gray-700/70 bg-gray-950/50 p-3 space-y-1">
      <p className="text-xs font-semibold text-cyan-300">{period.label}</p>
      <p className="text-xs text-gray-300 break-words">
        PnL: <span className="text-white font-medium">{period.pnlUsdc}</span>
        {period.pnlPct !== "—" ? ` (${period.pnlPct})` : ""}
      </p>
      {period.reason ? <p className='text-xs text-gray-400 break-words'>{period.reason}</p> : null}
      <p className="text-xs text-gray-300 break-words">
        Max drawdown: <span className="text-white">{period.maxDrawdownPct}</span>
      </p>
      <p className="text-xs text-gray-300 break-words">
        Shadow mainnet (simulated):{" "}
        <span className="text-white">{period.shadowMainnetPnlUsdc}</span>
        {period.shadowMainnetPnlPct !== "—" ? ` (${period.shadowMainnetPnlPct})` : ""}
      </p>
      <p className="text-xs text-gray-400 break-words">
        {period.markLabel ?? "Mark"}: {period.markPrice} · Source: {period.markSource} · Age: {period.markAge}
      </p>
    </div>
  );
}

export function AgentStatusCardsView({ loading, modeBanner, stale, refreshFailedMessage, vaultShort, chainId, cards }) {
  return (
    <section
      aria-labelledby="agent-status-heading"
      className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-5 sm:p-6 rounded-2xl border border-cyan-500/20 shadow-xl mb-8"
      data-testid="agent-status-section"
    >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h2 id="agent-status-heading" className="text-lg font-semibold text-cyan-400">
            Agent Status
          </h2>
          <p className="text-xs text-gray-400 mt-1 break-words">
            Read-only status from Chainlink agent telemetry and on-chain activity.
            {vaultShort ? ` Vault ${vaultShort}` : ""}
            {chainId ? ` · Chain ${chainId}` : ""}
            {stale ? " · Stale" : ""}
          </p>
        </div>
      </div>

      {loading ? (
        <p role="status" aria-live="polite" className="text-sm text-gray-400">
          Reading agent status…
        </p>
      ) : (
        <>
          {refreshFailedMessage ? (
            <p
              role="status"
              aria-live="polite"
              className="mb-4 rounded-xl border border-gray-600 bg-gray-800/80 px-3 py-2 text-xs text-gray-200 break-words"
              data-testid="agent-refresh-failed"
            >
              {refreshFailedMessage}
            </p>
          ) : null}

          {modeBanner ? (
            <p
              role="status"
              aria-live="polite"
              className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 break-words"
              data-testid="agent-mode-banner"
            >
              {modeBanner}
            </p>
          ) : null}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {cards.map((card) => {
              const Icon = CARD_ICONS[card.key] || Activity;
              return (
                <article
                  key={card.key}
                  data-testid={`agent-card-${card.key}`}
                  className="min-w-0 rounded-xl border border-cyan-500/20 bg-slate-950/60 p-4 flex flex-col gap-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                        <Icon size={16} className="text-cyan-400 shrink-0" aria-hidden="true" />
                        <span className="break-words">{card.title}</span>
                      </h3>
                      <p className="text-xs text-gray-400 mt-0.5 break-words">{card.subtitle}</p>
                    </div>
                    <span
                      className={`max-w-full rounded-full border px-2.5 py-0.5 text-xs font-medium break-words ${badgeClasses(refreshFailedMessage && card.badge.tone === "live" ? "stale" : card.badge.tone)}`}
                      data-testid={`agent-badge-${card.key}`}
                    >
                      {card.badge.label}
                    </span>
                  </div>
                  {card.statusReason ? (
                    <p className='text-xs text-amber-200 break-words'>{card.statusReason}</p>
                  ) : null}

                  <dl className="space-y-1.5 text-xs">
                    <div className="flex flex-wrap justify-between gap-x-2">
                      <dt className="text-gray-400">Heartbeat</dt>
                      <dd className="text-gray-200">{card.heartbeatAge}</dd>
                    </div>

                    <div className="space-y-0.5">
                      <dt className="text-gray-400">Last action</dt>
                      <dd className="text-gray-200 break-words">
                        {card.lastAction ? (
                          <>
                            <span>{card.lastAction.type}</span>
                            {card.lastAction.age && card.lastAction.age !== "—" ? (
                              <span className="text-gray-400"> · {card.lastAction.age}</span>
                            ) : null}
                            {card.lastAction.txUrl ? (
                              <div>
                                <a
                                  href={card.lastAction.txUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex min-h-11 items-center text-cyan underline break-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                                >
                                  Tx {card.lastAction.txShort}
                                </a>
                              </div>
                            ) : card.lastAction.txShort ? (
                              <span className="text-gray-400"> · Tx {card.lastAction.txShort}</span>
                            ) : null}
                          </>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </dd>
                    </div>

                    <div className="space-y-0.5">
                      <dt className="text-gray-400">Limits in effect</dt>
                      <dd className="text-gray-200 space-y-0.5">
                        {card.limits.length > 0 ? (
                          card.limits.map((lim) => (
                            <p key={`${lim.label}-${lim.value}`} className="break-words">
                              <span className="text-gray-400">{lim.label}:</span> {lim.value}
                            </p>
                          ))
                        ) : (
                          <span className="text-gray-400">Unavailable</span>
                        )}
                      </dd>
                    </div>
                  </dl>

                  {card.key === "trading" && card.tradingPnl ? (
                    <div className="space-y-2 pt-1 border-t border-gray-800" data-testid="trading-pnl-block">
                      <PnlPeriodBlock period={card.tradingPnl.daily} />
                      <PnlPeriodBlock period={card.tradingPnl.sinceStart} />
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

export function AgentStatusCards() {
  const chainStatus = useChainStatus();
  const overview = useAgentOverview(chainStatus.explorerByChainId);
  return <AgentStatusCardsView {...overview} />;
}
