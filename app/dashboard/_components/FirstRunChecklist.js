"use client";

import { useEffect, useMemo, useState } from "react";
import { useConnectors, useReadContracts } from "wagmi";
import {
  browserLocalStorage,
  deriveFirstRunSteps,
  emptyFirstRunProgress,
  firstRunSummary,
  mergeFirstRunProgress,
  progressFromSteps,
  readFirstRunDismissed,
  readFirstRunProgress,
  writeFirstRunDismissed,
  writeFirstRunProgress,
} from "../_lib/firstRun";
import { subscribeVaultReads } from "../_lib/vaultReads";
import { DetailsSection } from "./PlainHelp";
import {
  BASE_SEPOLIA_CHAIN_ID,
  erc20Abi,
  testnetVaultGate,
  vaultUserAbi,
} from "../_lib/vaultActions";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950";

function pickBigint(data, index) {
  const entry = data?.[index];
  return entry && entry.status === "success" && typeof entry.result === "bigint" ? entry.result : null;
}

export function FirstRunChecklist({ connected, address, chainId, status, activityEntries, connector }) {
  const connectors = useConnectors();
  const [userConnect, setUserConnect] = useState(false);
  const [connectPhase, setConnectPhase] = useState("startup");
  useEffect(() => {
    const onMessage = (message) => {
      if (message?.type === "connecting") setUserConnect(true);
    };
    for (const item of connectors) item.emitter?.on?.("message", onMessage);
    return () => {
      for (const item of connectors) item.emitter?.off?.("message", onMessage);
    };
  }, [connectors]);
  useEffect(() => {
    setConnectPhase((phase) => {
      if (phase === "settled") return phase;
      if (status === "connecting" || status === "reconnecting") return "probing";
      if (phase === "probing" && (status === "disconnected" || status === "connected")) return "settled";
      return phase;
    });
  }, [status]);
  const gate = testnetVaultGate();
  const onSepolia = chainId === BASE_SEPOLIA_CHAIN_ID;
  const canRead = Boolean(gate.enabled && connected && onSepolia && address);
  const [dismissed, setDismissed] = useState(null);
  const [memory, setMemory] = useState({ address: "", progress: emptyFirstRunProgress() });
  const addressKey = typeof address === "string" ? address.toLowerCase() : "";
  const remembered = memory.address === addressKey
    ? memory.progress
    : readFirstRunProgress(browserLocalStorage(), addressKey);

  useEffect(() => {
    setDismissed(readFirstRunDismissed(browserLocalStorage()));
  }, []);

  const reads = useMemo(() => {
    if (!canRead) return [];
    const usdc = { address: gate.usdc, abi: erc20Abi, chainId: BASE_SEPOLIA_CHAIN_ID };
    const vault = { address: gate.vault, abi: vaultUserAbi, chainId: BASE_SEPOLIA_CHAIN_ID };
    return [
      { ...usdc, functionName: "balanceOf", args: [address] },
      { ...usdc, functionName: "allowance", args: [address, gate.vault] },
      { ...vault, functionName: "balanceOf", args: [address] },
    ];
  }, [address, canRead, gate.usdc, gate.vault]);

  const { data, isError, isFetching, isPlaceholderData, refetch } = useReadContracts({
    contracts: reads,
    query: {
      enabled: canRead,
      refetchInterval: 20_000,
      // Visibility changes still refetch. A wallet popup only fires window focus.
      refetchOnWindowFocus: true,
    },
  });

  useEffect(() => subscribeVaultReads(() => { void refetch(); }), [refetch]);

  const pending = Boolean(isPlaceholderData) || !Array.isArray(data);
  const failed = Boolean(isError) && !Array.isArray(data) && !isPlaceholderData;
  const entryFailed = Array.isArray(data) && data.some((entry) => !entry || entry.status === "failure");
  let readStatus = "off";
  if (canRead) {
    if (failed || entryFailed) readStatus = "error";
    else if (pending) readStatus = "loading";
    else readStatus = "ready";
  }

  const model = deriveFirstRunSteps({
    connected,
    address,
    chainId,
    status,
    connector,
    userConnect,
    probeSettled: connectPhase === "settled",
    gateEnabled: gate.enabled,
    readStatus,
    usdcBalance: canRead && !pending ? pickBigint(data, 0) : null,
    allowance: canRead && !pending ? pickBigint(data, 1) : null,
    shares: canRead && !pending ? pickBigint(data, 2) : null,
    activityEntries,
    remembered,
    sharesFresh: !isFetching,
  });
  const live = progressFromSteps(model);
  const depositDone = live.deposit;
  const activityDone = live.activity;
  const redeemDone = live.redeem;

  useEffect(() => {
    if (!addressKey) return undefined;
    const stored = readFirstRunProgress(browserLocalStorage(), addressKey);
    const next = mergeFirstRunProgress(stored, {
      deposit: depositDone,
      activity: activityDone,
      redeem: redeemDone,
    });
    if (
      next.deposit === stored.deposit
      && next.activity === stored.activity
      && next.redeem === stored.redeem
    ) return undefined;
    writeFirstRunProgress(browserLocalStorage(), addressKey, next);
    setMemory({ address: addressKey, progress: next });
    return undefined;
  }, [addressKey, depositDone, activityDone, redeemDone]);

  function remember(next) {
    writeFirstRunDismissed(browserLocalStorage(), next);
    setDismissed(next);
  }

  if (dismissed == null) return null;

  if (dismissed) {
    return (
      <div className="mb-6">
        <button
          type="button"
          onClick={() => remember(false)}
          className={`min-h-11 text-sm text-cyan underline px-1 ${focusRing}`}
        >
          Show setup steps
        </button>
      </div>
    );
  }

  const summary = firstRunSummary(model);

  return (
    <section aria-labelledby="first-run-title" data-connect-phase={connectPhase} className="min-w-0 mb-8 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 id="first-run-title" className="text-sm text-cyan-400">First run on Base Sepolia</h2>
          <p className="text-xs text-gray-400 mt-1">Follows your wallet and network.</p>
        </div>
        <button
          type="button"
          onClick={() => remember(true)}
          className={`min-h-11 shrink-0 bg-slate-700 text-white px-4 py-2 rounded-lg text-sm font-semibold ${focusRing}`}
        >
          Dismiss
        </button>
      </div>
      <p role="status" aria-live="polite" className="text-sm text-gray-300 mt-3">{summary}</p>
      <ol className="mt-4 space-y-3">
        {model.steps.map((step, index) => {
          const open = step.status === "current" || step.status === "loading";
          return (
            <li
              key={step.id}
              aria-current={open ? "step" : undefined}
              className="min-w-0 rounded-xl border border-gray-700 p-3"
            >
              <p className="text-sm text-white break-words">
                <span className="text-cyan-300 mr-2">{index + 1}. {step.statusLabel}</span>
                {step.title}
              </p>
              {step.id === "usdc" ? (
                <div className={`text-xs mt-1 break-words ${step.status === "upcoming" ? "text-gray-500" : "text-gray-400"}`}>
                  Get free test USDC from the Aave faucet.
                  {step.waitingOn ? <span className="mt-1 block">{step.waitingOn}</span> : null}
                  {step.href ? (
                    <>
                      {" "}
                      <a href={step.href} target="_blank" rel="noreferrer" className={`inline-flex min-h-11 items-center text-cyan underline break-all ${focusRing}`}>
                        {step.hrefLabel}
                      </a>
                    </>
                  ) : null}
                  <DetailsSection title="Details: faucet steps">
                    <p className="text-xs text-gray-400 break-words">{step.detail}</p>
                  </DetailsSection>
                </div>
              ) : (
              <p className={`text-xs mt-1 break-words ${step.status === "upcoming" ? "text-gray-500" : "text-gray-400"}`}>
                {step.detail}
                {step.waitingOn ? <span className="mt-1 block">{step.waitingOn}</span> : null}
                {step.href ? (
                  <>
                    {" "}
                    <a href={step.href} target="_blank" rel="noreferrer" className={`inline-flex min-h-11 items-center text-cyan underline break-all ${focusRing}`}>
                      {step.hrefLabel}
                    </a>
                  </>
                ) : null}
              </p>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
