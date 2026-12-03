"use client";

import { useEffect, useMemo, useState } from "react";
import { useReadContracts } from "wagmi";
import {
  browserLocalStorage,
  deriveFirstRunSteps,
  readFirstRunDismissed,
  writeFirstRunDismissed,
} from "../_lib/firstRun";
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

const STATUS_LABEL = {
  done: "Done",
  current: "Now",
  loading: "Checking",
  upcoming: "Later",
};

export function FirstRunChecklist({ connected, address, chainId, activityEntries }) {
  const gate = testnetVaultGate();
  const onSepolia = chainId === BASE_SEPOLIA_CHAIN_ID;
  const canRead = Boolean(gate.enabled && connected && onSepolia && address);
  const [dismissed, setDismissed] = useState(null);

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

  const { data, isError, isPlaceholderData } = useReadContracts({
    contracts: reads,
    query: { enabled: canRead, refetchInterval: 20_000 },
  });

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
    gateEnabled: gate.enabled,
    readStatus,
    usdcBalance: canRead && !pending ? pickBigint(data, 0) : null,
    allowance: canRead && !pending ? pickBigint(data, 1) : null,
    shares: canRead && !pending ? pickBigint(data, 2) : null,
    activityEntries,
  });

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

  const summary = model.complete
    ? "Setup complete. You can dismiss this checklist."
    : `Current step: ${model.steps.find((step) => step.id === model.currentId)?.title || "Connect a wallet"}.`;

  return (
    <section aria-labelledby="first-run-title" className="min-w-0 mb-8 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 id="first-run-title" className="text-sm text-cyan-400">First run on Base Sepolia</h2>
          <p className="text-xs text-gray-400 mt-1">Steps follow this wallet, the selected network, and vault reads. Nothing here is sample data.</p>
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
                <span className="text-cyan-300 mr-2">{index + 1}. {STATUS_LABEL[step.status] || step.status}</span>
                {step.title}
              </p>
              {open || step.href ? (
                <p className="text-xs text-gray-400 mt-1 break-words">
                  {open ? step.detail : null}
                  {step.href ? (
                    <>
                      {open ? " " : null}
                      <a href={step.href} target="_blank" rel="noreferrer" className={`inline-flex min-h-11 items-center text-cyan underline break-all ${focusRing}`}>
                        {step.hrefLabel}
                      </a>
                    </>
                  ) : null}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
