import { AAVE_BASE_SEPOLIA_FAUCET_URL } from "./firstRun";
import {
  BASE_SEPOLIA_CHAIN_ID,
  NETWORK_CHANGED_MESSAGE,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  canSubmitAmount,
  clampWithdrawAssets,
  formatTokenAmount,
  needsApproval,
  parseTokenAmount,
  selectMaxLoss,
  withdrawSubmitLabel,
} from "./vaultActions";

export const SEPOLIA_TX_EXPLORER = "https://sepolia.basescan.org/tx/";

export const VAULT_COPY = {
  disconnected: "Connect a wallet, then switch to Base Sepolia.",
  wrongNetwork: "This wallet is on a different network. Switch to Base Sepolia to use the testnet vault.",
  inactiveDetail: "Deposit and withdraw stay off until a broadcast deployment is published for Base Sepolia.",
  loading: "Reading vault balances…",
  readError: "The vault balances could not be read. Try again.",
  zeroUsdc: "This wallet has 0 test USDC on Base Sepolia. Open the Aave faucet, turn testnet mode on, choose Base Sepolia, and mint USDC.",
  noShares: "No vault shares yet. Redeem stays off until a deposit confirms.",
  paused: "Deposits are unavailable. The vault may be paused, or the USDC price feed is stale, so the deposit limit is 0.",
  retry: "Retry",
  switchIdle: "Switch to Base Sepolia",
  switching: "Switching to Base Sepolia…",
  explorer: "View transaction on BaseScan",
};

export const PHASE_LABEL = {
  approve: "Approve USDC in your wallet…",
  "approve-pending": "Approval pending…",
  deposit: "Confirm the deposit in your wallet…",
  "deposit-pending": "Deposit pending…",
  withdraw: "Confirm the withdrawal in your wallet…",
  "withdraw-pending": "Withdrawal pending…",
  redeem: "Confirm the redeem in your wallet…",
  "redeem-pending": "Redeem pending…",
};

function bigintOrNull(value) {
  return typeof value === "bigint" ? value : null;
}

export function sepoliaTxUrl(hash) {
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return null;
  return `${SEPOLIA_TX_EXPLORER}${hash}`;
}

function fieldBlocker(kind, text, parsed, limit, balance) {
  if (!String(text ?? "").trim()) return "Enter an amount.";
  if (!parsed.ok) return parsed.error;
  if (kind === "withdraw") {
    const clamped = clampWithdrawAssets(parsed.amount, limit);
    return clamped.ok ? "" : clamped.error;
  }
  const limitCheck = canSubmitAmount(parsed.amount, limit);
  if (!limitCheck.ok) return limitCheck.error;
  if (balance === null) return "Balances are still loading.";
  if (typeof balance === "bigint" && parsed.amount > balance) return "Amount is above your balance.";
  return "";
}

function buttonState({ enabled, label, pending, hint }) {
  return {
    enabled: Boolean(enabled),
    label,
    pending: pending || "",
    shownLabel: pending || label,
    hint: hint || "",
  };
}

/**
 * Vault panel state. Button enabled flags follow the same gates as the
 * panel: connected on Base Sepolia, a broadcast manifest, no in-flight
 * phase, a parsed amount, and the vault limit. Flow code still re-checks
 * before it sends a transaction.
 */
export function deriveVaultPanelState(input = {}) {
  const gateEnabled = Boolean(input.gateEnabled);
  const gateLabel = input.gateLabel || "Testnet vault not deployed yet";
  const connected = Boolean(input.connected);
  const address = input.address || "";
  const onSepolia = Number(input.chainId) === BASE_SEPOLIA_CHAIN_ID;
  const canRead = Boolean(gateEnabled && connected && onSepolia && address);
  const phase = typeof input.phase === "string" ? input.phase : "";
  const switching = Boolean(input.switching);
  const busy = Boolean(phase) || switching;
  const readStatus = input.readStatus || (canRead ? "loading" : "off");
  const usdc = canRead ? bigintOrNull(input.usdcBalance) : null;
  const shares = canRead ? bigintOrNull(input.shares) : null;
  const allowance = canRead ? bigintOrNull(input.allowance) : null;
  const maxDeposit = canRead ? bigintOrNull(input.maxDeposit) : null;
  const maxWithdraw = canRead ? bigintOrNull(input.maxWithdraw) : null;
  const maxRedeem = canRead ? bigintOrNull(input.maxRedeem) : null;
  const outcome = input.outcome && typeof input.outcome === "object" ? input.outcome : null;
  const txHash = typeof outcome?.hash === "string" ? outcome.hash : "";
  const explorerUrl = outcome?.ok === true ? sepoliaTxUrl(txHash) : null;

  const depositText = input.depositText ?? "";
  const withdrawText = input.withdrawText ?? "";
  const redeemText = input.redeemText ?? "";
  const depositParsed = parseTokenAmount(depositText);
  const withdrawParsed = parseTokenAmount(withdrawText);
  const redeemParsed = parseTokenAmount(redeemText);
  const depositBlocker = fieldBlocker("deposit", depositText, depositParsed, maxDeposit, usdc);
  const withdrawBlocker = fieldBlocker("withdraw", withdrawText, withdrawParsed, maxWithdraw, usdc);
  const redeemBlocker = fieldBlocker("redeem", redeemText, redeemParsed, maxRedeem, shares);
  const withdrawLoss = selectMaxLoss("withdraw", input.withdrawLoss ?? "");
  const redeemLoss = selectMaxLoss("redeem", input.redeemLoss ?? String(REDEEM_DEFAULT_MAX_LOSS_BPS));
  const depositNeedsApproval = depositParsed.ok && needsApproval(allowance, depositParsed.amount);
  const withdrawClamped = withdrawParsed.ok ? clampWithdrawAssets(withdrawParsed.amount, maxWithdraw) : null;

  const depositHint = depositBlocker && String(depositText).trim() ? depositBlocker : "";
  const withdrawHint = withdrawBlocker && String(withdrawText).trim()
    ? withdrawBlocker
    : !withdrawLoss.ok
      ? withdrawLoss.error
      : withdrawClamped?.clamped
        ? `Limited to ${formatTokenAmount(withdrawClamped.assets)} USDC.`
        : "";
  const redeemHint = redeemBlocker && String(redeemText).trim()
    ? redeemBlocker
    : (redeemLoss.ok ? "" : redeemLoss.error);

  const depositPending = phase.startsWith("approve") || phase.startsWith("deposit") ? (PHASE_LABEL[phase] || "") : "";
  const withdrawPending = phase.startsWith("withdraw") ? (PHASE_LABEL[phase] || "") : "";
  const redeemPending = phase.startsWith("redeem") ? (PHASE_LABEL[phase] || "") : "";

  const buttons = {
    deposit: buttonState({
      enabled: canRead && !busy && !depositBlocker,
      label: depositNeedsApproval ? "Approve and deposit" : "Deposit",
      pending: depositPending,
      hint: depositHint,
    }),
    withdraw: buttonState({
      enabled: canRead && !busy && !withdrawBlocker && withdrawLoss.ok,
      label: withdrawParsed.ok ? withdrawSubmitLabel(withdrawParsed.amount, maxWithdraw) : "Withdraw",
      pending: withdrawPending,
      hint: withdrawHint,
    }),
    redeem: buttonState({
      enabled: canRead && !busy && !redeemBlocker && redeemLoss.ok,
      label: "Redeem",
      pending: redeemPending,
      hint: redeemHint,
    }),
    redeemAll: buttonState({
      enabled: canRead && !busy && redeemLoss.ok && shares != null && shares > 0n && maxRedeem != null && maxRedeem > 0n,
      label: "Redeem all",
      pending: "",
      hint: "",
    }),
  };

  const readyBalances = canRead && readStatus === "ready";
  const notices = [];
  if (readyBalances && maxDeposit === 0n) {
    notices.push({ id: "paused", text: VAULT_COPY.paused });
  }
  if (readyBalances && usdc === 0n) {
    notices.push({
      id: "zero-usdc",
      text: VAULT_COPY.zeroUsdc,
      href: AAVE_BASE_SEPOLIA_FAUCET_URL,
      hrefLabel: "Aave Base Sepolia faucet",
    });
  }
  if (readyBalances && shares === 0n) {
    notices.push({ id: "no-shares", text: VAULT_COPY.noShares });
  }

  let id = "ready";
  let copy = "";
  let detail = "";
  if (!gateEnabled) {
    id = "inactive";
    copy = gateLabel;
    detail = VAULT_COPY.inactiveDetail;
  } else if (!connected) {
    id = "disconnected";
    copy = VAULT_COPY.disconnected;
  } else if (!onSepolia && phase) {
    id = "switch-chain-mid-flow";
    copy = NETWORK_CHANGED_MESSAGE;
  } else if (!onSepolia) {
    id = "wrong-network";
    copy = VAULT_COPY.wrongNetwork;
  } else if (phase.startsWith("approve")) {
    id = "pending-approve";
    copy = PHASE_LABEL[phase] || "Approve USDC in your wallet…";
  } else if (phase.startsWith("deposit")) {
    id = "pending-deposit";
    copy = PHASE_LABEL[phase] || "Deposit pending…";
  } else if (phase.startsWith("withdraw")) {
    id = "pending-withdraw";
    copy = PHASE_LABEL[phase] || "Withdrawal pending…";
  } else if (phase.startsWith("redeem")) {
    id = "pending-redeem";
    copy = PHASE_LABEL[phase] || "Redeem pending…";
  } else if (readStatus === "error") {
    id = "read-error";
    copy = VAULT_COPY.readError;
  } else if (readStatus === "loading" || readStatus === "idle") {
    id = "loading";
    copy = VAULT_COPY.loading;
  } else if (outcome && outcome.ok === false && outcome.message) {
    id = "failed";
    copy = outcome.message;
  } else if (outcome && outcome.ok === true && outcome.message) {
    id = "confirmed";
    copy = outcome.message;
  } else if (readyBalances && maxDeposit === 0n) {
    id = "paused";
    copy = VAULT_COPY.paused;
  } else if (readyBalances && usdc === 0n) {
    id = "zero-usdc";
    copy = VAULT_COPY.zeroUsdc;
  } else if (readyBalances && shares === 0n) {
    id = "no-shares";
    copy = VAULT_COPY.noShares;
  }

  const primaryNotice = notices.find((notice) => notice.text === copy);
  const extraNotices = primaryNotice ? notices.filter((notice) => notice !== primaryNotice) : notices;

  return {
    id,
    copy,
    detail,
    notices: id === "inactive" || id === "disconnected" || id === "wrong-network" || id === "switch-chain-mid-flow" ? [] : extraNotices,
    explorerUrl,
    explorerLabel: VAULT_COPY.explorer,
    txHash: explorerUrl ? txHash : "",
    ariaLive: id === "failed" ? "assertive" : "polite",
    showStats: canRead,
    switchChain: {
      visible: gateEnabled && connected && !onSepolia,
      enabled: gateEnabled && connected && !onSepolia && !busy,
      busy: switching,
      label: switching ? VAULT_COPY.switching : VAULT_COPY.switchIdle,
    },
    retry: {
      visible: id === "read-error",
      enabled: id === "read-error" && !busy,
      label: VAULT_COPY.retry,
    },
    buttons,
    faucetUrl: AAVE_BASE_SEPOLIA_FAUCET_URL,
  };
}
