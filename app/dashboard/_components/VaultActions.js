"use client";

import { useMemo, useState } from "react";
import { usePublicClient, useReadContracts, useSwitchChain, useWriteContract } from "wagmi";
import {
  BASE_SEPOLIA_CHAIN_ID,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  USDC_DECIMALS,
  WITHDRAW_DEFAULT_MAX_LOSS_BPS,
  canSubmitAmount,
  erc20Abi,
  formatTokenAmount,
  needsApproval,
  parseTokenAmount,
  realActivityCopy,
  selectMaxLoss,
  testnetVaultGate,
  txFailureMessage,
  vaultUserAbi,
  vaultWrite,
} from "../_lib/vaultActions";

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

function limitLabel(limit, unit) {
  if (limit == null) return "…";
  if (limit === 0n) return "Unavailable";
  return `${formatTokenAmount(limit)} ${unit}`;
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

  const { data, refetch, isError } = useReadContracts({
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
  const shareValue = canRead ? pickBigint(shareValueQuery.data, 0) : null;

  const busy = Boolean(phase) || isSwitching;
  const depositParsed = parseTokenAmount(depositText);
  const withdrawParsed = parseTokenAmount(withdrawText);
  const redeemParsed = parseTokenAmount(redeemText);
  const depositBlocker = actionBlocker(depositText, depositParsed, maxDeposit, usdcBalance);
  const withdrawBlocker = actionBlocker(withdrawText, withdrawParsed, maxWithdraw, undefined);
  const redeemBlocker = actionBlocker(redeemText, redeemParsed, maxRedeem, shares);
  const withdrawLossChoice = selectMaxLoss("withdraw", withdrawLoss);
  const redeemLossChoice = selectMaxLoss("redeem", redeemLoss);
  const depositNeedsApproval = depositParsed.ok && needsApproval(allowance, depositParsed.amount);

  async function runWrite(kind, text, lossText, limit, balance) {
    if (!gate.enabled || !canRead || !address || busy) return;
    const parsed = parseTokenAmount(text, USDC_DECIMALS);
    const blocker = actionBlocker(text, parsed, limit, balance);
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
    const write = vaultWrite(kind, {
      assets: parsed.amount,
      shares: parsed.amount,
      receiver: address,
      owner: address,
      maxLoss: lossText,
    });
    if (!write.ok) {
      setTone("error");
      setMessage(write.error);
      return;
    }
    if (!publicClient) {
      setTone("error");
      setMessage("Transaction failed.");
      return;
    }

    setMessage("");
    try {
      if (kind === "deposit" && needsApproval(allowance, parsed.amount)) {
        setPhase("approve");
        const approveHash = await writeContractAsync({
          address: gate.usdc,
          abi: erc20Abi,
          functionName: "approve",
          args: [gate.vault, parsed.amount],
          chainId: BASE_SEPOLIA_CHAIN_ID,
        });
        setPhase("approve-pending");
        const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveHash });
        if (approveReceipt.status !== "success") {
          setTone("error");
          setMessage("Transaction failed.");
          return;
        }
        const approval = realActivityCopy("approve", `${formatTokenAmount(parsed.amount)} USDC`, approveHash);
        if (approval) onActivity?.(approval.event, approval.detail);
      }

      setPhase(kind);
      const hash = await writeContractAsync({
        address: gate.vault,
        abi: vaultUserAbi,
        functionName: write.functionName,
        args: write.args,
        chainId: BASE_SEPOLIA_CHAIN_ID,
      });
      setPhase(`${kind}-pending`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") {
        setTone("error");
        setMessage("Transaction failed.");
        return;
      }
      const unit = kind === "redeem" ? "shares" : "USDC";
      const copy = realActivityCopy(kind, `${formatTokenAmount(parsed.amount)} ${unit}`, hash);
      if (copy) onActivity?.(copy.event, copy.detail);
      setTone("ok");
      setMessage(copy ? `${copy.event} confirmed.` : "Transaction confirmed.");
      if (kind === "deposit") setDepositText("");
      if (kind === "withdraw") setWithdrawText("");
      if (kind === "redeem") setRedeemText("");
      await refetch();
      await shareValueQuery.refetch();
    } catch (error) {
      setTone("error");
      setMessage(txFailureMessage(error));
    } finally {
      setPhase("");
    }
  }

  if (!gate.enabled) {
    return (
      <section className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
        <h2 className="text-sm mb-2 text-cyan-400">Testnet vault</h2>
        <p className="text-sm text-gray-300">{gate.label}</p>
        <p className="text-xs text-gray-400 mt-2">Deposit and withdraw stay off until a broadcast deployment is published for Base Sepolia.</p>
        <div className="mt-4 flex flex-col sm:flex-row gap-3">
          <button type="button" disabled className="bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Deposit</button>
          <button type="button" disabled className="bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Withdraw</button>
          <button type="button" disabled className="bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Redeem</button>
        </div>
      </section>
    );
  }

  return (
    <section className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
      <h2 className="text-sm mb-2 text-cyan-400">Testnet vault</h2>
      <p className="text-xs text-gray-400 mb-3">Base Sepolia USDC vault. Amounts use 6 decimals. Nothing here runs on any other network.</p>

      {!isConnected && (
        <p className="text-sm text-gray-300 mb-3">Connect a wallet, then switch to Base Sepolia.</p>
      )}
      {isConnected && !onSepolia && (
        <div className="mb-3">
          <p className="text-sm text-gray-300 mb-2">Use the network button to switch to Base Sepolia.</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => switchChain({ chainId: BASE_SEPOLIA_CHAIN_ID })}
            className="bg-cyan text-black px-4 py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isSwitching ? "Switching to Base Sepolia…" : "Switch to Base Sepolia"}
          </button>
        </div>
      )}

      {canRead && (
        <div className="space-y-1 mb-4">
          <p className="text-sm text-gray-300">Wallet USDC: {usdcBalance == null ? (isError ? "Unavailable" : "…") : `${formatTokenAmount(usdcBalance)} USDC`}</p>
          <p className="text-sm text-gray-300">Vault shares: {shares == null ? (isError ? "Unavailable" : "…") : formatTokenAmount(shares)}</p>
          <p className="text-sm text-gray-300">Share value: {shareValue == null ? "…" : `${formatTokenAmount(shareValue)} USDC`}</p>
          <p className="text-xs text-gray-400">Deposit limit: {limitLabel(maxDeposit, "USDC")}</p>
          <p className="text-xs text-gray-400">Withdraw limit: {limitLabel(maxWithdraw, "USDC")}</p>
          <p className="text-xs text-gray-400">Redeem limit: {limitLabel(maxRedeem, "shares")}</p>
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
          hint={withdrawBlocker && withdrawText.trim() ? withdrawBlocker : (withdrawLossChoice.ok ? "" : withdrawLossChoice.error)}
          lossLabel="Max loss (bps)"
          lossValue={withdrawLoss}
          onLoss={setWithdrawLoss}
          lossNote="Default 0 bps. 10000 bps is not allowed."
          disabled={!canRead || busy || Boolean(withdrawBlocker) || !withdrawLossChoice.ok}
          pending={phase.startsWith("withdraw") ? PHASE_LABEL[phase] : ""}
          label="Withdraw"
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
          lossNote={`Default ${REDEEM_DEFAULT_MAX_LOSS_BPS.toString()} bps (0.10%). 10000 bps is not allowed.`}
          disabled={!canRead || busy || Boolean(redeemBlocker) || !redeemLossChoice.ok}
          pending={phase.startsWith("redeem") ? PHASE_LABEL[phase] : ""}
          label="Redeem"
          onSubmit={() => runWrite("redeem", redeemText, redeemLoss, maxRedeem, shares)}
        />
      </div>

      {phase ? <p className="text-sm text-cyan-300 mt-3">{PHASE_LABEL[phase]}</p> : null}
      {message ? (
        <p className={`text-sm mt-3 ${tone === "error" ? "text-amber-200" : "text-gray-300"}`}>{message}</p>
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
  lossLabel,
  lossValue,
  onLoss,
  lossNote,
  disabled,
  pending,
  label,
  onSubmit,
}) {
  return (
    <div className="p-3 bg-gray-900/80 rounded-xl border border-gray-700">
      <h3 className="text-sm font-semibold text-white mb-2">{title}</h3>
      <input
        type="text"
        inputMode="decimal"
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
            value={lossValue}
            onChange={(event) => onLoss(event.target.value)}
            disabled={Boolean(pending)}
            className="mt-1 w-full p-2 bg-gray-800 rounded-lg text-white border border-gray-600 disabled:opacity-60"
          />
        </label>
      ) : null}
      {lossNote ? <p className="text-xs text-gray-500 mt-1">{lossNote}</p> : null}
      {hint ? <p className="text-xs text-gray-300 mt-2">{hint}</p> : null}
      <button
        type="button"
        disabled={disabled}
        onClick={onSubmit}
        className="mt-3 w-full bg-cyan text-black py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40"
      >
        {pending || label}
      </button>
    </div>
  );
}
