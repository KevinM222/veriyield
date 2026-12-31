"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePublicClient, useReadContracts, useWriteContract } from "wagmi";
import {
  BASE_SEPOLIA_CHAIN_ID,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  USDC_DECIMALS,
  WITHDRAW_DEFAULT_MAX_LOSS_BPS,
  canSubmitAmount,
  txFailureMessage,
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
  REPLACED_TX_MESSAGE,
} from "../_lib/vaultActions";
import { deriveVaultPanelState, reduceVaultNotice } from "../_lib/vaultPanelState";
import {
  actionLimitText,
  classifyContractRead,
  classifyShareValueRead,
  depositLimitText,
  formatPositionStats,
} from "../_lib/positionReadout";
import { VaultPanelView } from "./VaultPanelView";
import { useDepositLimitReason } from "../_hooks/useDepositLimitReason";
import { BETA_ACK_REASON, betaDepositChainId } from "../_lib/betaDisclaimer";
import { BetaDepositAck, useBetaDepositAck } from "./BetaDepositAck";
import { bindRefetchOnWindowFocus, notifyVaultReads } from "../_lib/vaultReads";
import { vaultNoticeKey, vaultNoticeVisible } from "../_lib/vaultPanelState";
import {
  NO_WALLET_RESPONSE,
  isNoWalletResponse,
  RECEIPT_NOT_CONFIRMED,
  isReceiptTimeout,
  retryPlan,
  stalledOwnerChanged,
  waitForReceiptBounded,
  waitForWalletAnswer,
} from "../_lib/walletWait";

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

export function VaultActions({ chainId, address, isConnected, onActivity, vaultManifest }) {
  const gate = testnetVaultGate();
  const ackChainId = betaDepositChainId({
    chainId,
    connected: isConnected,
    vaultChainId: vaultManifest ? (vaultManifest.chainId ?? null) : gate.chainId,
  });
  const betaAck = useBetaDepositAck({ address, chainId: ackChainId, connected: isConnected });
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
  // The wallet request or receipt the panel is still tracking after a timeout.
  // Retry reads this so it never sends a second transaction.
  const trackedRef = useRef(null);
  const [stalled, setStalled] = useState(false);
  const stalledOwnerRef = useRef(null);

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


  // If the account, network, or connection changes while the panel is stalled,
  // drop the stalled flow so the buttons are usable again. Nothing is resent.
  // A late answer from the old flow is ignored because the flow token moves on.
  useEffect(() => {
    if (!stalled && !phase) return;
    if (!stalledOwnerChanged(stalledOwnerRef.current, { address, chainId, connected: isConnected })) return;
    flowTokenRef.current += 1;
    trackedRef.current = null;
    stalledOwnerRef.current = null;
    setStalled(false);
    setPhase("");
  }, [stalled, phase, address, chainId, isConnected]);

  const busy = Boolean(phase);
  const withdrawParsed = parseTokenAmount(withdrawText);

  function showNotice(next) {
    setNoticeKey(vaultNoticeKey({ address, chainId, connected: isConnected }));
    setMessage(next.message);
    setTone(next.tone);
    setOutcome(next.outcome);
  }


  // After a wallet timeout the original request keeps running. If it answers
  // later, adopt that answer: track its receipt, or report the wallet error.
  // Nothing is sent again.
  function adoptLateAnswer(slot, flowToken, kind) {
    if (!slot || slot.adopted) return;
    slot.adopted = true;
    slot.answer.then(
      async (hash) => {
        if (flowTokenRef.current !== flowToken) return;
        if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return;
        slot.hash = hash;
        await settleTrackedReceipt(hash, slot.step, kind, flowToken);
      },
      (error) => {
        if (flowTokenRef.current !== flowToken) return;
        trackedRef.current = null;
        setStalled(false);
        setPhase("");
        const message = txFailureMessage(error, slot.step === "approve" ? "deposit" : slot.step);
        showNotice(reduceVaultNotice(null, { type: "flow-error", message }));
      },
    );
  }

  async function settleTrackedReceipt(hash, step, kind, flowToken) {
    if (flowTokenRef.current !== flowToken) return;
    setStalled(false);
    setPhase(step === "approve" ? "approve-pending" : `${step}-pending`);
    let receipt = null;
    let failure = null;
    try {
      receipt = await waitForReceiptBounded(publicClient.waitForTransactionReceipt({ hash }));
    } catch (error) {
      failure = error;
    }
    if (flowTokenRef.current !== flowToken) return;
    setPhase("");
    await refreshReads();
    // The account or network can change while the reads refresh. If a newer
    // flow owns the panel now, do not write any state for this old flow.
    if (flowTokenRef.current !== flowToken) return;
    // Only a receipt timeout or a receipt read error leaves the result
    // unknown, so only those stall the panel for a Retry re-check.
    if (failure || !receipt) {
      trackedRef.current = { kind: "receipt", hash, step };
      stalledOwnerRef.current = { address, chainId, connected: isConnected };
      setStalled(true);
      const message = isReceiptTimeout(failure)
        ? RECEIPT_NOT_CONFIRMED
        : failure ? txFailureMessage(failure, kind) : RECEIPT_NOT_CONFIRMED;
      showNotice(reduceVaultNotice(null, { type: "flow-error", message, hash }));
      return;
    }
    // A reverted receipt is final: show the failure, do not stall.
    if (receipt.status !== "success") {
      trackedRef.current = null;
      setStalled(false);
      showNotice(reduceVaultNotice(null, { type: "flow-error", message: "Transaction failed.", hash }));
      return;
    }
    // A replaced or cancelled transaction returns a receipt for another hash.
    const receiptHash = typeof receipt.transactionHash === "string" ? receipt.transactionHash : "";
    if (receiptHash && receiptHash.toLowerCase() !== String(hash).toLowerCase()) {
      trackedRef.current = null;
      setStalled(false);
      showNotice(reduceVaultNotice(null, { type: "flow-error", message: REPLACED_TX_MESSAGE, hash }));
      return;
    }
    trackedRef.current = null;
    if (step === "approve") {
      showNotice(reduceVaultNotice(null, {
        type: "flow-ok",
        message: "USDC approval confirmed. Tap Deposit to continue.",
        hash,
      }));
      return;
    }
    const label = step === "withdraw" ? "Withdrawal" : step === "redeem" ? "Redeem" : "Deposit";
    showNotice(reduceVaultNotice(null, { type: "flow-ok", message: `${label} confirmed.`, hash }));
    if (step === "deposit") setDepositText("");
    if (step === "withdraw") setWithdrawText("");
    if (step === "redeem") setRedeemText("");
  }

  async function onRetry() {
    const slot = trackedRef.current;
    const plan = retryPlan({
      hash: slot?.hash || "",
      walletPending: slot?.kind === "wallet" && !slot.settled,
    });
    if (plan === "receipt") {
      const flowToken = flowTokenRef.current;
      await settleTrackedReceipt(slot.hash, slot.step || "deposit", slot.step || "deposit", flowToken);
      return;
    }
    if (plan === "wait") {
      // The wallet request is still open. Keep waiting on it. Do not resend.
      setStalled(false);
      setPhase(slot.step === "approve" ? "approve" : slot.step);
      showNotice(reduceVaultNotice(null, { type: "start" }));
      // Capture the flow token before waiting. If the account or network
      // changes and a new flow starts meanwhile, this answer belongs to the
      // old flow and must not touch the new one.
      const flowToken = flowTokenRef.current;
      try {
        const hash = await waitForWalletAnswer(slot.answer);
        if (flowTokenRef.current !== flowToken) return;
        slot.settled = true;
        if (typeof hash === "string") slot.hash = hash;
        await settleTrackedReceipt(hash, slot.step, slot.step, flowToken);
      } catch (error) {
        if (flowTokenRef.current !== flowToken) return;
        if (isNoWalletResponse(error)) {
          setPhase("");
          stalledOwnerRef.current = { address, chainId, connected: isConnected };
          setStalled(true);
          showNotice(reduceVaultNotice(null, { type: "flow-error", message: NO_WALLET_RESPONSE }));
          return;
        }
        slot.settled = true;
        trackedRef.current = null;
        setPhase("");
        setStalled(false);
        showNotice(reduceVaultNotice(null, { type: "flow-error", message: txFailureMessage(error, slot.step) }));
      }
      return;
    }
    trackedRef.current = null;
    setStalled(false);
    showNotice(reduceVaultNotice(null, { type: "start" }));
    await refreshReads();
  }

  async function execute(kind, write, amountLabel, approveLabel, needsApprove, approveAmount) {
    if (!gate.enabled || !canRead || !address || busy || stalled) return;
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
    stalledOwnerRef.current = { address, chainId, connected: isConnected };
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
        const answer = writeContractAsync({
          address: request.address,
          abi: request.functionName === "approve" ? erc20Abi : vaultUserAbi,
          functionName: request.functionName,
          args: request.args,
          chainId: request.chainId,
          account: request.account,
        });
        const slot = {
          kind: "wallet",
          step: request.functionName === "approve" ? "approve" : kind,
          answer,
          hash: "",
          settled: false,
          adopted: false,
        };
        trackedRef.current = slot;
        answer.then(
          (hash) => {
            slot.settled = true;
            if (typeof hash === "string") slot.hash = hash;
          },
          () => {
            slot.settled = true;
          },
        );
        let hash;
        try {
          hash = await waitForWalletAnswer(answer);
        } catch (error) {
          if (isNoWalletResponse(error)) slot.timedOut = true;
          throw error;
        }
        if (typeof hash === "string") submittedHash = hash;
        return hash;
      },
      waitForReceipt: async (hash, step) => {
        const receiptStep = typeof step === "string" ? step : kind;
        if (typeof hash === "string") submittedHash = hash;
        const receipt = publicClient.waitForTransactionReceipt({ hash });
        // A newer flow may own the panel after an account or network change.
        // Do not replace its tracked request with this old flow's receipt.
        if (flowTokenRef.current === flowToken) {
          trackedRef.current = { kind: "receipt", hash, step: receiptStep, receipt };
        }
        return receipt;
      },
      refreshReads,
      onActivity,
    });
    if (flowTokenRef.current !== flowToken) return;
    if (result.error === NO_WALLET_RESPONSE) {
      // Keep the phase so the buttons stay off until Retry. A second tap
      // while the first wallet request is open could send twice.
      stalledOwnerRef.current = { address, chainId, connected: isConnected };
      setStalled(true);
      const slot = trackedRef.current;
      if (slot?.kind === "wallet") adoptLateAnswer(slot, flowToken, kind);
      showNotice(reduceVaultNotice(null, { type: "flow-error", message: NO_WALLET_RESPONSE, hash: submittedHash }));
      return;
    }
    if (result.ok || !submittedHash) trackedRef.current = null;
    else if (trackedRef.current?.kind === "receipt") trackedRef.current.step = trackedRef.current.step || kind;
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
    if (!gate.enabled || !canRead || !address || busy || stalled) return;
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
    if (!gate.enabled || !canRead || !address || busy || stalled) return;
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
    stalled: noticeOn && stalled,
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

  const depositBlockedByAck = betaAck.blocked;
  const gatedPanel = depositBlockedByAck
    ? {
        ...panel,
        buttons: {
          ...panel.buttons,
          deposit: {
            ...panel.buttons.deposit,
            enabled: false,
            hint: BETA_ACK_REASON,
          },
        },
      }
    : panel;

  return (
    <>
    <BetaDepositAck
      visible={betaAck.required}
      checked={betaAck.acknowledged}
      onChange={betaAck.setAck}
    />
    <VaultPanelView
      state={gatedPanel}
      stats={canRead ? {
        usdc: position.usdc.text,
        shares: position.shares.text,
        shareValue: position.shareValue.text,
        maxDeposit: depositLimitText(data?.[3], { pending: readsPending, failed: readsFailed }),
        maxWithdraw: actionLimitText(data?.[4], "USDC", { pending: readsPending, failed: readsFailed }),
        maxRedeem: actionLimitText(data?.[5], "vyUSDC-test", { pending: readsPending, failed: readsFailed }),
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
      onDeposit={() => { if (depositBlockedByAck) return; runWrite("deposit", depositText, "", maxDeposit, usdcBalance); }}
      onWithdraw={() => runWrite("withdraw", withdrawText, withdrawLoss, maxWithdraw, undefined)}
      onRedeem={() => runWrite("redeem", redeemText, redeemLoss, maxRedeem, shares)}
      onRedeemAll={runRedeemAll}
      onRetry={() => { void onRetry(); }}
    />
    </>
  );
}
