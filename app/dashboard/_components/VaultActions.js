"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePublicClient, useReadContracts, useWriteContract } from "wagmi";
import {
  BASE_SEPOLIA_CHAIN_ID,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  USDC_DECIMALS,
  WITHDRAW_DEFAULT_MAX_LOSS_BPS,
  canSubmitAmount,
  clampWithdrawAssets,
  erc20Abi,
  formatTokenAmount,
  needsApproval,
  parseTokenAmount,
  redeemMaxShares,
  runVaultFlow,
  vaultLifecycleEntry,
  withdrawSubmitLabel,
  testnetVaultGate,
  vaultUserAbi,
  vaultWrite,
} from "../_lib/vaultActions";
import { deriveVaultPanelState, reduceVaultNotice } from "../_lib/vaultPanelState";
import { bigintReadLabel } from "../_lib/statusCopy";
import {
  classifyContractRead,
  classifyShareValueRead,
  depositLimitText,
  formatPositionStats,
} from "../_lib/positionReadout";
import { VaultPanelView } from "./VaultPanelView";
import { useDepositLimitReason } from "../_hooks/useDepositLimitReason";
import { bindRefetchOnWindowFocus, notifyVaultReads } from "../_lib/vaultReads";
import { vaultNoticeKey, vaultNoticeVisible } from "../_lib/vaultPanelState";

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

  const publicClient = usePublicClient({ chainId: BASE_SEPOLIA_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();

  const [depositText, setDepositText] = useState("");
  const [withdrawText, setWithdrawText] = useState("");
  const [redeemText, setRedeemText] = useState("");
  const [withdrawLoss, setWithdrawLoss] = useState(String(WITHDRAW_DEFAULT_MAX_LOSS_BPS));
  const [redeemLoss, setRedeemLoss] = useState(String(REDEEM_DEFAULT_MAX_LOSS_BPS));
  const [phase, setPhase] = useState("");
  const [storedMessage, setMessage] = useState("");
  const [tone, setTone] = useState("");
  const [outcome, setOutcome] = useState(null);
  const [noticeKey, setNoticeKey] = useState("");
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
    query: { enabled: canRead, refetchInterval: 20_000, refetchOnWindowFocus: true },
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
  const sharesRead = classifyContractRead(readsPending ? undefined : data?.[2], {
    pending: readsPending,
    failed: readsFailed,
  });
  const sharePending = Boolean(shareValueQuery.isPlaceholderData) || !Array.isArray(shareValueQuery.data);
  const shareFailed = Boolean(shareValueQuery.isError) && sharePending && !shareValueQuery.isPlaceholderData;
  const shareValueRead = classifyShareValueRead({
    shares: sharesRead,
    assetsEntry: sharePending ? undefined : shareValueQuery.data?.[0],
    pending: sharePending,
    failed: shareFailed,
  });
  const usdcRead = classifyContractRead(readsPending ? undefined : data?.[0], {
    pending: readsPending,
    failed: readsFailed,
  });
  const position = formatPositionStats({
    shares: sharesRead,
    shareValue: shareValueRead,
    usdc: usdcRead,
  });
  const refreshReads = useCallback(async () => {
    try {
      await Promise.all([refetch(), refetchShares()]);
    } catch {
      // A failed read must not hide the transaction message.
    } finally {
      notifyVaultReads();
    }
  }, [refetch, refetchShares]);

  useEffect(() => bindRefetchOnWindowFocus(typeof window === "undefined" ? null : window, () => {
    void refreshReads();
  }), [refreshReads]);

  useEffect(() => {
    if (!phase || chainId === BASE_SEPOLIA_CHAIN_ID) return;
    void refreshReads();
  }, [chainId, phase, refreshReads]);

  const busy = Boolean(phase);
  const withdrawParsed = parseTokenAmount(withdrawText);

  function showNotice(next) {
    setNoticeKey(vaultNoticeKey({ address, chainId, connected: isConnected }));
    setMessage(next.message);
    setTone(next.tone);
    setOutcome(next.outcome);
  }

  async function execute(kind, write, amountLabel, approveLabel, needsApprove, approveAmount) {
    if (!gate.enabled || !canRead || !address || busy) return;
    if (!write?.ok) {
      showNotice(reduceVaultNotice(null, { type: "local-error", message: write?.error || "Transaction failed." }));
      return;
    }
    if (!publicClient) {
      showNotice(reduceVaultNotice(null, { type: "local-error", message: "Transaction failed." }));
      return;
    }

    const flowToken = flowTokenRef.current + 1;
    flowTokenRef.current = flowToken;
    showNotice(reduceVaultNotice(null, { type: "start" }));
    let submittedHash = "";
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
        const pending = vaultLifecycleEntry({ phase: next, hash: submittedHash });
        if (pending) onActivity?.(pending.event, pending.detail, pending.chainId);
      },
      writeContract: async (request) => {
        const hash = await writeContractAsync({
          address: request.address,
          abi: request.functionName === "approve" ? erc20Abi : vaultUserAbi,
          functionName: request.functionName,
          args: request.args,
          chainId: request.chainId,
          account: request.account,
        });
        if (typeof hash === "string") submittedHash = hash;
        return hash;
      },
      waitForReceipt: (hash) => publicClient.waitForTransactionReceipt({ hash }),
      refreshReads,
      onActivity,
    });
    if (flowTokenRef.current !== flowToken) return;
    const lifecycle = vaultLifecycleEntry({
      kind,
      error: result.ok ? "" : result.error,
      hash: submittedHash,
    });
    if (lifecycle) onActivity?.(lifecycle.event, lifecycle.detail, lifecycle.chainId);
    if (result.ok) {
      showNotice(reduceVaultNotice(null, { type: "flow-ok", message: result.message, hash: submittedHash }));
      if (kind === "deposit") setDepositText("");
      if (kind === "withdraw") setWithdrawText("");
      if (kind === "redeem") setRedeemText("");
      return;
    }
    showNotice(reduceVaultNotice(null, { type: "flow-error", message: result.error, hash: submittedHash }));
  }

  async function runWrite(kind, text, lossText, limit, balance) {
    if (!gate.enabled || !canRead || !address || busy) return;
    showNotice(reduceVaultNotice(null, { type: "start" }));
    const parsed = parseTokenAmount(text, USDC_DECIMALS);
    const blocker = kind === "withdraw"
      ? withdrawFieldBlocker(text, parsed, limit)
      : actionBlocker(text, parsed, limit, balance);
    if (blocker) {
      showNotice(reduceVaultNotice(null, { type: "local-error", message: blocker }));
      return;
    }
    if (kind === "deposit" && allowance == null) {
      showNotice(reduceVaultNotice(null, { type: "local-error", message: "USDC allowance is unavailable." }));
      return;
    }
    let assets = parsed.amount;
    if (kind === "withdraw") {
      const clamped = clampWithdrawAssets(parsed.amount, limit);
      if (!clamped.ok) {
        showNotice(reduceVaultNotice(null, { type: "local-error", message: clamped.error }));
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
    showNotice(reduceVaultNotice(null, { type: "start" }));
    const write = redeemMaxShares({
      shares,
      maxRedeem,
      receiver: address,
      owner: address,
      maxLoss: redeemLoss,
    });
    if (!write.ok) {
      showNotice(reduceVaultNotice(null, { type: "local-error", message: write.error }));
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

  const entryFailed = Array.isArray(data) && data.some((entry) => !entry || entry.status === "failure");
  let readStatus = "off";
  if (canRead) {
    if (readsFailed || (entryFailed && !readsPending)) readStatus = "error";
    else if (readsPending) readStatus = "loading";
    else readStatus = "ready";
  }

  const noticeOn = vaultNoticeVisible(noticeKey, { address, chainId, connected: isConnected });
  const message = noticeOn ? storedMessage : "";
  const panel = deriveVaultPanelState({
    gateEnabled: gate.enabled,
    gateLabel: gate.label,
    connected: isConnected,
    address,
    chainId,
    readStatus,
    usdcBalance,
    allowance,
    shares,
    maxDeposit,
    maxWithdraw,
    maxRedeem,
    phase: noticeOn ? phase : "",
    outcome: noticeOn ? outcome : null,
    depositText,
    withdrawText,
    redeemText,
    withdrawLoss,
    redeemLoss,
    depositLimitFacts: useDepositLimitReason({
      chainId,
      active: canRead && maxDeposit === 0n,
    }),
  });
  const withdrawLabel = withdrawParsed.ok
    ? withdrawSubmitLabel(withdrawParsed.amount, maxWithdraw)
    : "Withdraw";

  return (
    <VaultPanelView
      state={panel}
      stats={canRead ? {
        usdc: position.usdc.text,
        shares: position.shares.text,
        shareValue: position.shareValue.text,
        maxDeposit: depositLimitText(data?.[3], { pending: readsPending, failed: readsFailed }),
        maxWithdraw: labeledRead(4, { unit: "USDC", zeroMeansUnavailable: true }),
        maxRedeem: labeledRead(5, { unit: "shares", zeroMeansUnavailable: true }),
        pending: (readsPending && !readsFailed) || position.loading,
      } : null}
      feedback={message ? { tone, text: message } : null}
      depositText={depositText}
      withdrawText={withdrawText}
      redeemText={redeemText}
      withdrawLoss={withdrawLoss}
      redeemLoss={redeemLoss}
      withdrawLabel={withdrawLabel}
      maxLabel="Redeem all"
      onDepositText={setDepositText}
      onWithdrawText={setWithdrawText}
      onRedeemText={setRedeemText}
      onWithdrawLoss={setWithdrawLoss}
      onRedeemLoss={setRedeemLoss}
      onDeposit={() => runWrite("deposit", depositText, "", maxDeposit, usdcBalance)}
      onWithdraw={() => runWrite("withdraw", withdrawText, withdrawLoss, maxWithdraw, undefined)}
      onRedeem={() => runWrite("redeem", redeemText, redeemLoss, maxRedeem, shares)}
      onRedeemAll={runRedeemAll}
      onRetry={() => { void refreshReads(); }}
    />
  );
}
