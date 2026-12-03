"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePublicClient, useReadContracts, useSwitchChain, useWriteContract } from "wagmi";
import {
  BASE_SEPOLIA_CHAIN_ID,
  REDEEM_ALL_HINT,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  USDC_DECIMALS,
  WITHDRAW_DEFAULT_MAX_LOSS_BPS,
  WITHDRAW_ROUNDING_HINT,
  canSubmitAmount,
  clampWithdrawAssets,
  erc20Abi,
  formatTokenAmount,
  needsApproval,
  parseTokenAmount,
  redeemMaxShares,
  runVaultFlow,
  selectMaxLoss,
  withdrawSubmitLabel,
  testnetVaultGate,
  vaultUserAbi,
  vaultWrite,
} from "../_lib/vaultActions";
import { bigintReadLabel, humanizeWalletError } from "../_lib/statusCopy";

const PHASE_LABEL = {
  approve: "Approve USDC in your wallet…",
  "approve-pending": "Approval pending…",
  deposit: "Confirm the deposit in your wallet…",
  "deposit-pending": "Deposit pending…",
  withdraw: "Confirm the withdrawal in your wallet…",
  "withdraw-pending": "Withdrawal pending…",
  redeem: "Confirm the redeem in your wallet…",
  "redeem-pending": "Redeem pending…",
};

function pickBigint(data, index) {
  const entry = data?.[index];
  return entry && entry.status === "success" && typeof entry.result === "bigint" ? entry.result : null;
}

function actionBlocker(text, parsed, limit, balance) {
  if (!String(text ?? "").trim()) return "Enter an amount.";
  if (!parsed.ok) return parsed.error;
  const limitCheck = canSubmitAmount(parsed.amount, limit);
  if (!limitCheck.ok) return limitCheck.error;
  if (balance === null) return "Balances are still loading.";
  if (typeof balance === "bigint" && parsed.amount > balance) return "Amount is above your balance.";
  return "";
}

function withdrawFieldBlocker(text, parsed, maxWithdraw) {
  if (!String(text ?? "").trim()) return "Enter an amount.";
  if (!parsed.ok) return parsed.error;
  const clamped = clampWithdrawAssets(parsed.amount, maxWithdraw);
  return clamped.ok ? "" : clamped.error;
}

export function VaultActions({ chainId, address, isConnected, onActivity }) {
  const gate = testnetVaultGate();
  const onSepolia = chainId === BASE_SEPOLIA_CHAIN_ID;
  const canRead = Boolean(gate.enabled && isConnected && onSepolia && address);

  const { switchChain, isPending: isSwitching } = useSwitchChain();
  const publicClient = usePublicClient({ chainId: BASE_SEPOLIA_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();

  const [depositText, setDepositText] = useState("");
  const [withdrawText, setWithdrawText] = useState("");
  const [redeemText, setRedeemText] = useState("");
  const [withdrawLoss, setWithdrawLoss] = useState(String(WITHDRAW_DEFAULT_MAX_LOSS_BPS));
  const [redeemLoss, setRedeemLoss] = useState(String(REDEEM_DEFAULT_MAX_LOSS_BPS));
  const [phase, setPhase] = useState("");
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState("");
  const chainIdRef = useRef(chainId);
  chainIdRef.current = chainId;
  const flowTokenRef = useRef(0);

  const reads = useMemo(() => {
    if (!canRead) return [];
    const vault = { address: gate.vault, abi: vaultUserAbi, chainId: BASE_SEPOLIA_CHAIN_ID };
    const usdc = { address: gate.usdc, abi: erc20Abi, chainId: BASE_SEPOLIA_CHAIN_ID };
    return [
      { ...usdc, functionName: "balanceOf", args: [address] },
      { ...usdc, functionName: "allowance", args: [address, gate.vault] },
      { ...vault, functionName: "balanceOf", args: [address] },
      { ...vault, functionName: "maxDeposit", args: [address] },
      { ...vault, functionName: "maxWithdraw", args: [address] },
      { ...vault, functionName: "maxRedeem", args: [address] },
    ];
  }, [address, canRead, gate.usdc, gate.vault]);

  const { data, refetch, isError, isPlaceholderData } = useReadContracts({
    contracts: reads,
    query: { enabled: canRead, refetchInterval: 20_000 },
  });

  const usdcBalance = canRead ? pickBigint(data, 0) : null;
  const allowance = canRead ? pickBigint(data, 1) : null;
  const shares = canRead ? pickBigint(data, 2) : null;
  const maxDeposit = canRead ? pickBigint(data, 3) : null;
  const maxWithdraw = canRead ? pickBigint(data, 4) : null;
  const maxRedeem = canRead ? pickBigint(data, 5) : null;

  const shareValueQuery = useReadContracts({
    contracts: canRead && shares != null
      ? [{
        address: gate.vault,
        abi: vaultUserAbi,
        chainId: BASE_SEPOLIA_CHAIN_ID,
        functionName: "convertToAssets",
        args: [shares],
      }]
      : [],
    query: { enabled: canRead && shares != null },
  });
  const refetchShares = shareValueQuery.refetch;
  const readsPending = Boolean(isPlaceholderData) || !Array.isArray(data);
  const readsFailed = Boolean(isError) && !Array.isArray(data) && !isPlaceholderData;
  function labeledRead(index, options = {}) {
    return bigintReadLabel(readsPending ? undefined : data[index], {
      queryError: readsFailed,
      hasData: !readsPending,
      format: formatTokenAmount,
      ...options,
    });
  }
  let shareValueText = "…";
  if (readsFailed) {
    shareValueText = "Unavailable";
  } else if (!readsPending && data[2]?.status === "success" && typeof data[2].result === "bigint") {
    const sharePending = Boolean(shareValueQuery.isPlaceholderData) || !Array.isArray(shareValueQuery.data);
    const shareFailed = Boolean(shareValueQuery.isError) && sharePending && !shareValueQuery.isPlaceholderData;
    shareValueText = bigintReadLabel(sharePending ? undefined : shareValueQuery.data[0], {
      queryError: shareFailed,
      hasData: !sharePending,
      format: formatTokenAmount,
      unit: "USDC",
    });
  } else if (!readsPending) {
    shareValueText = "Unavailable";
  }
  const refreshReads = useCallback(async () => {
    try {
      await Promise.all([refetch(), refetchShares()]);
    } catch {
      // A failed read must not hide the transaction message.
    }
  }, [refetch, refetchShares]);

  useEffect(() => {
    if (!phase || chainId === BASE_SEPOLIA_CHAIN_ID) return;
    void refreshReads();
  }, [chainId, phase, refreshReads]);

  const busy = Boolean(phase) || isSwitching;
  const depositParsed = parseTokenAmount(depositText);
  const withdrawParsed = parseTokenAmount(withdrawText);
  const redeemParsed = parseTokenAmount(redeemText);
  const depositBlocker = actionBlocker(depositText, depositParsed, maxDeposit, usdcBalance);
  const withdrawBlocker = withdrawFieldBlocker(withdrawText, withdrawParsed, maxWithdraw);
  const redeemBlocker = actionBlocker(redeemText, redeemParsed, maxRedeem, shares);
  const withdrawLossChoice = selectMaxLoss("withdraw", withdrawLoss);
  const redeemLossChoice = selectMaxLoss("redeem", redeemLoss);
  const depositNeedsApproval = depositParsed.ok && needsApproval(allowance, depositParsed.amount);
  const withdrawClamped = withdrawParsed.ok ? clampWithdrawAssets(withdrawParsed.amount, maxWithdraw) : null;

  async function execute(kind, write, amountLabel, approveLabel, needsApprove, approveAmount) {
    if (!gate.enabled || !canRead || !address || busy) return;
    if (!write?.ok) {
      setTone("error");
      setMessage(write?.error || "Transaction failed.");
      return;
    }
    if (!publicClient) {
      setTone("error");
      setMessage("Transaction failed.");
      return;
    }

    const flowToken = flowTokenRef.current + 1;
    flowTokenRef.current = flowToken;
    setMessage("");
    const result = await runVaultFlow({
      kind,
      needsApprove,
      approveAmount,
      approveLabel,
      amountLabel,
      account: address,
      vault: gate.vault,
      usdc: gate.usdc,
      functionName: write.functionName,
      args: write.args,
      chainId: () => chainIdRef.current,
      isAborted: () => flowTokenRef.current !== flowToken,
      ownsFlow: () => flowTokenRef.current === flowToken,
      onPhase: (next) => {
        if (flowTokenRef.current !== flowToken) return;
        setPhase(next);
      },
      writeContract: (request) => writeContractAsync({
        address: request.address,
        abi: request.functionName === "approve" ? erc20Abi : vaultUserAbi,
        functionName: request.functionName,
        args: request.args,
        chainId: request.chainId,
        account: request.account,
      }),
      waitForReceipt: (hash) => publicClient.waitForTransactionReceipt({ hash }),
      refreshReads,
      onActivity,
    });
    if (flowTokenRef.current !== flowToken) return;
    if (result.ok) {
      setTone("ok");
      setMessage(result.message);
      if (kind === "deposit") setDepositText("");
      if (kind === "withdraw") setWithdrawText("");
      if (kind === "redeem") setRedeemText("");
      return;
    }
    setTone("error");
    setMessage(result.error);
  }

  async function runWrite(kind, text, lossText, limit, balance) {
    if (!gate.enabled || !canRead || !address || busy) return;
    const parsed = parseTokenAmount(text, USDC_DECIMALS);
    const blocker = kind === "withdraw"
      ? withdrawFieldBlocker(text, parsed, limit)
      : actionBlocker(text, parsed, limit, balance);
    if (blocker) {
      setTone("error");
      setMessage(blocker);
      return;
    }
    if (kind === "deposit" && allowance == null) {
      setTone("error");
      setMessage("USDC allowance is unavailable.");
      return;
    }
    let assets = parsed.amount;
    if (kind === "withdraw") {
      const clamped = clampWithdrawAssets(parsed.amount, limit);
      if (!clamped.ok) {
        setTone("error");
        setMessage(clamped.error);
        return;
      }
      assets = clamped.assets;
    }
    const write = vaultWrite(kind, {
      assets,
      shares: parsed.amount,
      receiver: address,
      owner: address,
      maxLoss: lossText,
    });
    const unit = kind === "redeem" ? "shares" : "USDC";
    const submitted = kind === "withdraw" ? assets : parsed.amount;
    await execute(
      kind,
      write,
      `${formatTokenAmount(submitted)} ${unit}`,
      `${formatTokenAmount(parsed.amount)} USDC`,
      kind === "deposit" && needsApproval(allowance, parsed.amount),
      parsed.amount,
    );
  }

  async function runRedeemAll() {
    if (!gate.enabled || !canRead || !address || busy) return;
    const write = redeemMaxShares({
      shares,
      maxRedeem,
      receiver: address,
      owner: address,
      maxLoss: redeemLoss,
    });
    if (!write.ok) {
      setTone("error");
      setMessage(write.error);
      return;
    }
    await execute(
      "redeem",
      write,
      `${formatTokenAmount(write.shares)} shares`,
      "",
      false,
      0n,
    );
  }

  if (!gate.enabled) {
    return (
      <section className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
        <h2 className="text-sm mb-2 text-cyan-400">Testnet vault</h2>
        <p className="text-sm text-gray-300">{gate.label}</p>
        <p className="text-xs text-gray-400 mt-2">Deposit and withdraw stay off until a broadcast deployment is published for Base Sepolia.</p>
        <div className="mt-4 flex flex-col sm:flex-row gap-3">
          <button type="button" disabled aria-label="Deposit unavailable until the Base Sepolia vault is deployed" className="bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Deposit</button>
          <button type="button" disabled aria-label="Withdraw unavailable until the Base Sepolia vault is deployed" className="bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Withdraw</button>
          <button type="button" disabled aria-label="Redeem unavailable until the Base Sepolia vault is deployed" className="bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Redeem</button>
        </div>
      </section>
    );
  }

  return (
    <section className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
      <h2 className="text-sm mb-2 text-cyan-400">Testnet vault</h2>
      <p className="text-xs text-gray-400 mb-3">Base Sepolia USDC vault. Amounts use 6 decimals. Nothing here runs on any other network.</p>

      {!isConnected && (
        <p role="status" aria-live="polite" className="text-sm text-gray-300 mb-3">Connect a wallet, then switch to Base Sepolia.</p>
      )}
      {isConnected && !onSepolia && (
        <div className="mb-3">
          <p role="status" aria-live="polite" className="text-sm text-gray-300 mb-2">Use the network button to switch to Base Sepolia.</p>
          <button
            type="button"
            disabled={busy}
            aria-busy={isSwitching}
            aria-label={isSwitching ? "Switching to Base Sepolia" : "Switch to Base Sepolia"}
            onClick={() => switchChain(
              { chainId: BASE_SEPOLIA_CHAIN_ID },
              {
                onError(error) {
                  setTone("error");
                  setMessage(humanizeWalletError(error));
                },
              },
            )}
            className="bg-cyan text-black px-4 py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isSwitching ? "Switching to Base Sepolia…" : "Switch to Base Sepolia"}
          </button>
        </div>
      )}

      {canRead && (
        <div className="space-y-1 mb-4" role="status" aria-live="polite" aria-busy={readsPending}>
          <p className="text-sm text-gray-300">Wallet USDC: {labeledRead(0, { unit: "USDC" })}</p>
          <p className="text-sm text-gray-300">Vault shares: {labeledRead(2)}</p>
          <p className="text-sm text-gray-300">Share value: {shareValueText}</p>
          <p className="text-xs text-gray-400">Deposit limit: {labeledRead(3, { unit: "USDC", zeroMeansUnavailable: true })}</p>
          <p className="text-xs text-gray-400">Withdraw limit: {labeledRead(4, { unit: "USDC", zeroMeansUnavailable: true })}</p>
          <p className="text-xs text-gray-400">Redeem limit: {labeledRead(5, { unit: "shares", zeroMeansUnavailable: true })}</p>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <ActionField
          title="Deposit"
          text={depositText}
          onText={setDepositText}
          placeholder="USDC amount"
          hint={depositBlocker && depositText.trim() ? depositBlocker : ""}
          disabled={!canRead || busy || Boolean(depositBlocker)}
          pending={phase.startsWith("approve") || phase.startsWith("deposit") ? PHASE_LABEL[phase] : ""}
          label={depositNeedsApproval ? "Approve and deposit" : "Deposit"}
          onSubmit={() => runWrite("deposit", depositText, "", maxDeposit, usdcBalance)}
        />
        <ActionField
          title="Withdraw"
          text={withdrawText}
          onText={setWithdrawText}
          placeholder="USDC assets"
          hint={
            withdrawBlocker && withdrawText.trim()
              ? withdrawBlocker
              : !withdrawLossChoice.ok
                ? withdrawLossChoice.error
                : withdrawClamped?.clamped
                  ? `Limited to ${formatTokenAmount(withdrawClamped.assets)} USDC.`
                  : ""
          }
          extraNote={WITHDRAW_ROUNDING_HINT}
          lossLabel="Max loss (bps)"
          lossValue={withdrawLoss}
          onLoss={setWithdrawLoss}
          lossNote="Default 0 bps. 10000 bps is not allowed."
          disabled={!canRead || busy || Boolean(withdrawBlocker) || !withdrawLossChoice.ok}
          pending={phase.startsWith("withdraw") ? PHASE_LABEL[phase] : ""}
          label={withdrawParsed.ok ? withdrawSubmitLabel(withdrawParsed.amount, maxWithdraw) : "Withdraw"}
          onSubmit={() => runWrite("withdraw", withdrawText, withdrawLoss, maxWithdraw, undefined)}
        />
        <ActionField
          title="Redeem"
          text={redeemText}
          onText={setRedeemText}
          placeholder="Shares"
          hint={redeemBlocker && redeemText.trim() ? redeemBlocker : (redeemLossChoice.ok ? "" : redeemLossChoice.error)}
          lossLabel="Max loss (bps)"
          lossValue={redeemLoss}
          onLoss={setRedeemLoss}
          extraNote={REDEEM_ALL_HINT}
          lossNote={`Default ${REDEEM_DEFAULT_MAX_LOSS_BPS.toString()} bps (0.10%). 10000 bps is not allowed.`}
          disabled={!canRead || busy || Boolean(redeemBlocker) || !redeemLossChoice.ok}
          pending={phase.startsWith("redeem") ? PHASE_LABEL[phase] : ""}
          label="Redeem"
          onSubmit={() => runWrite("redeem", redeemText, redeemLoss, maxRedeem, shares)}
          onMax={runRedeemAll}
          maxLabel="Redeem all"
          maxDisabled={!canRead || busy || !redeemLossChoice.ok || shares == null || shares <= 0n || maxRedeem == null || maxRedeem <= 0n}
        />
      </div>

      {phase ? <p role="status" aria-live="polite" aria-busy="true" className="text-sm text-cyan-300 mt-3">{PHASE_LABEL[phase]}</p> : null}
      {message ? (
        <p role={tone === "error" ? "alert" : "status"} aria-live={tone === "error" ? "assertive" : "polite"} className={`text-sm mt-3 ${tone === "error" ? "text-amber-200" : "text-gray-300"}`}>{message}</p>
      ) : null}
    </section>
  );
}

function ActionField({
  title,
  text,
  onText,
  placeholder,
  hint,
  extraNote,
  lossLabel,
  lossValue,
  onLoss,
  lossNote,
  disabled,
  pending,
  label,
  onSubmit,
  onMax,
  maxLabel,
  maxDisabled,
}) {
  return (
    <div className="p-3 bg-gray-900/80 rounded-xl border border-gray-700">
      <h3 className="text-sm font-semibold text-white mb-2">{title}</h3>
      <input
        type="text"
        inputMode="decimal"
        aria-label={placeholder || title}
        aria-invalid={Boolean(hint)}
        value={text}
        onChange={(event) => onText(event.target.value)}
        placeholder={placeholder}
        disabled={Boolean(pending)}
        className="w-full p-2 bg-gray-800 rounded-lg text-white border border-gray-600 disabled:opacity-60"
      />
      {lossLabel ? (
        <label className="block mt-2 text-xs text-gray-400">
          {lossLabel}
          <input
            type="text"
            inputMode="numeric"
            aria-label={lossLabel}
            value={lossValue}
            onChange={(event) => onLoss(event.target.value)}
            disabled={Boolean(pending)}
            className="mt-1 w-full p-2 bg-gray-800 rounded-lg text-white border border-gray-600 disabled:opacity-60"
          />
        </label>
      ) : null}
      {lossNote ? <p className="text-xs text-gray-500 mt-1">{lossNote}</p> : null}
      {extraNote ? <p className="text-xs text-gray-500 mt-1">{extraNote}</p> : null}
      {hint ? <p id={`vault-${title}-hint`} role="status" aria-live="polite" className="text-xs text-gray-300 mt-2">{hint}</p> : null}
      <div className="mt-3 flex gap-2">
        {onMax ? (
          <button
            type="button"
            disabled={maxDisabled}
            aria-label={maxLabel || "Max"}
            onClick={onMax}
            className="px-3 bg-slate-700 text-white py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"
          >
            {maxLabel || "Max"}
          </button>
        ) : null}
        <button
          type="button"
          disabled={disabled}
          aria-busy={Boolean(pending)}
          aria-label={pending || label}
          aria-describedby={hint ? `vault-${title}-hint` : undefined}
          onClick={onSubmit}
          className="flex-1 bg-cyan text-black py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"
        >
          {pending || label}
        </button>
      </div>
    </div>
  );
}
