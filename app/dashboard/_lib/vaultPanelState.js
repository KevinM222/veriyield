import {
  AAVE_BASE_SEPOLIA_FAUCET_URL,
  AAVE_FAUCET_LINK_LABEL,
  BASE_SEPOLIA_DROPDOWN_HINT,
  testUsdcFaucetDetail,
} from "./firstRun";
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
  disconnected: "Connect a wallet, then choose Base Sepolia in the network menu.",
  wrongNetwork: BASE_SEPOLIA_DROPDOWN_HINT,
  inactiveDetail: "Deposit and withdraw stay off until a broadcast deployment is published for Base Sepolia.",
  loading: "Reading vault balances…",
  readError: "The vault balances could not be read. Try again.",
  zeroUsdc: `This wallet has 0 vault USDC on Base Sepolia. ${testUsdcFaucetDetail()}`,
  noShares: "No vault shares yet. Redeem stays off until a deposit confirms.",
  needsAllowance: "USDC allowance does not cover this amount.",
  paused: "Deposits are unavailable. The vault may be paused, or the USDC price feed is stale, so the deposit limit is 0.",
  retry: "Retry",
  explorer: "View transaction on BaseScan",
};

export const FEED_STALE_AFTER_SECONDS = 90_000n;

export const DEPOSIT_LIMIT_COPY = {
  paused: "Deposits are paused. The pause window is still in the future.",
  stale: "Deposits are unavailable because the USDC/USD price is older than 25 hours.",
  cap: "Deposits are unavailable because the vault is at its deposit cap.",
  unknown: "Deposits are unavailable.",
};

/**
 * Why maxDeposit is 0. Pause is checked before a stale feed, and a stale
 * feed before a full cap, matching the deposit hook. Age equal to 25 hours
 * is still fresh. Missing facts stay unknown instead of guessing.
 */
export function classifyDepositLimit({
  maxDeposit,
  pausedUntil,
  nowSeconds,
  feedUpdatedAt,
  cap,
  totalAssets,
} = {}) {
  if (typeof maxDeposit !== "bigint" || maxDeposit !== 0n) return null;
  let now;
  try {
    now = BigInt(nowSeconds);
  } catch {
    return "unknown";
  }
  if (typeof pausedUntil === "bigint" && pausedUntil > now) return "paused";
  if (
    typeof feedUpdatedAt === "bigint"
    && feedUpdatedAt > 0n
    && feedUpdatedAt <= now
    && now - feedUpdatedAt > FEED_STALE_AFTER_SECONDS
  ) {
    return "stale";
  }
  if (typeof cap === "bigint" && typeof totalAssets === "bigint" && totalAssets >= cap) return "cap";
  return "unknown";
}

function depositLimitPresentation(input, maxDeposit) {
  const facts = input.depositLimitFacts;
  if (!facts || typeof facts !== "object") {
    return { id: "paused", text: VAULT_COPY.paused };
  }
  const reason = classifyDepositLimit({ maxDeposit, ...facts });
  if (reason === "stale") return { id: "feed-stale", text: DEPOSIT_LIMIT_COPY.stale };
  if (reason === "cap") return { id: "cap-full", text: DEPOSIT_LIMIT_COPY.cap };
  if (reason === "paused") return { id: "paused", text: DEPOSIT_LIMIT_COPY.paused };
  return { id: "paused", text: DEPOSIT_LIMIT_COPY.unknown };
}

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
  const busy = Boolean(phase) || Boolean(input.stalled);
  const readStatus = input.readStatus || (canRead ? "loading" : "off");
  const usdc = canRead ? bigintOrNull(input.usdcBalance) : null;
  const shares = canRead ? bigintOrNull(input.shares) : null;
  const allowance = canRead ? bigintOrNull(input.allowance) : null;
  const maxDeposit = canRead ? bigintOrNull(input.maxDeposit) : null;
  const maxWithdraw = canRead ? bigintOrNull(input.maxWithdraw) : null;
  const maxRedeem = canRead ? bigintOrNull(input.maxRedeem) : null;
  const outcome = input.outcome && typeof input.outcome === "object" ? input.outcome : null;
  const txHash = typeof outcome?.hash === "string" ? outcome.hash : "";
  const explorerUrl = canRead && outcome?.ok === true ? sepoliaTxUrl(txHash) : null;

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
  const readsReady = canRead && readStatus === "ready";
  const readsFailed = canRead && readStatus === "error";
  const outsideHint = !connected
    ? VAULT_COPY.disconnected
    : !onSepolia
      ? (phase ? NETWORK_CHANGED_MESSAGE : VAULT_COPY.wrongNetwork)
      : "";

  function typed(text) {
    return String(text ?? "").trim().length > 0;
  }

  // A typed amount on a closed gate must not say the limit is still loading.
  function gateHint(text, blocker, readyHint) {
    if (!typed(text)) return "";
    if (outsideHint) return outsideHint;
    if (readsFailed) return VAULT_COPY.readError;
    if (!readsReady) return blocker;
    return readyHint;
  }

  const depositHint = gateHint(
    depositText,
    depositBlocker,
    maxDeposit === 0n
      ? depositLimitPresentation(input, maxDeposit).text
      : depositBlocker
        || (depositNeedsApproval ? VAULT_COPY.needsAllowance : ""),
  );
  const withdrawHint = gateHint(
    withdrawText,
    withdrawBlocker,
    shares === 0n
      ? VAULT_COPY.noShares
      : withdrawBlocker
        || (!withdrawLoss.ok ? withdrawLoss.error : "")
        || (withdrawClamped?.clamped ? `Limited to ${formatTokenAmount(withdrawClamped.assets)} USDC.` : ""),
  ) || (!typed(withdrawText) && !withdrawLoss.ok ? withdrawLoss.error : "");
  const redeemHint = gateHint(
    redeemText,
    redeemBlocker,
    shares === 0n
      ? VAULT_COPY.noShares
      : redeemBlocker || (redeemLoss.ok ? "" : redeemLoss.error),
  ) || (!typed(redeemText) && !redeemLoss.ok ? redeemLoss.error : "");

  const depositPending = phase.startsWith("approve") || phase.startsWith("deposit") ? (PHASE_LABEL[phase] || "") : "";
  const withdrawPending = phase.startsWith("withdraw") ? (PHASE_LABEL[phase] || "") : "";
  const redeemPending = phase.startsWith("redeem") ? (PHASE_LABEL[phase] || "") : "";

  const actionsReady = readsReady && !busy;
  const holdsShares = shares != null && shares > 0n;
  const buttons = {
    deposit: buttonState({
      enabled: actionsReady && !depositBlocker,
      label: actionsReady && !depositBlocker && depositNeedsApproval ? "Approve, then deposit" : "Deposit",
      pending: depositPending,
      hint: depositHint,
    }),
    withdraw: buttonState({
      enabled: actionsReady && holdsShares && !withdrawBlocker && withdrawLoss.ok,
      label: withdrawParsed.ok ? withdrawSubmitLabel(withdrawParsed.amount, maxWithdraw) : "Withdraw",
      pending: withdrawPending,
      hint: withdrawHint,
    }),
    redeem: buttonState({
      enabled: actionsReady && holdsShares && !redeemBlocker && redeemLoss.ok,
      label: "Redeem",
      pending: redeemPending,
      hint: redeemHint,
    }),
    redeemAll: buttonState({
      enabled: actionsReady && redeemLoss.ok && holdsShares && maxRedeem != null && maxRedeem > 0n,
      label: "Redeem all",
      pending: "",
      hint: "",
    }),
  };

  const readyBalances = canRead && readStatus === "ready";
  const limit = readyBalances && maxDeposit === 0n ? depositLimitPresentation(input, maxDeposit) : null;
  const notices = [];
  if (limit) {
    notices.push({ id: limit.id, text: limit.text });
  }
  if (readyBalances && usdc === 0n) {
    notices.push({
      id: "zero-usdc",
      text: VAULT_COPY.zeroUsdc,
      href: AAVE_BASE_SEPOLIA_FAUCET_URL,
      hrefLabel: AAVE_FAUCET_LINK_LABEL,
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
  } else if (limit) {
    id = limit.id;
    copy = limit.text;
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
    retry: {
      // Read errors, failed or timed-out transactions, and a wallet request
      // that never answered all offer Retry.
      visible: id === "read-error" || id === "failed" || (Boolean(input.stalled) && canRead),
      enabled: !phase && (id === "read-error" || id === "failed" || Boolean(input.stalled)),
      label: VAULT_COPY.retry,
    },
    buttons,
    faucetUrl: AAVE_BASE_SEPOLIA_FAUCET_URL,
    faucetLabel: AAVE_FAUCET_LINK_LABEL,
  };
}

export function vaultNoticeKey({ address, chainId, connected } = {}) {
  if (!connected) return "";
  const who = typeof address === "string" ? address.toLowerCase() : "";
  if (!who) return "";
  return `${who}:${chainId ?? ""}`;
}

/** A receipt belongs on screen only for the account and chain that produced it. */
export function vaultNoticeVisible(noticeKey, account) {
  const current = vaultNoticeKey(account);
  return Boolean(noticeKey) && noticeKey === current;
}

/**
 * Panel notice for one user action. Starting an action drops the previous
 * message. A wallet or validation error is one string, not a second copy.
 */
export function reduceVaultNotice(_state, event) {
  if (!event || event.type === "start") {
    return { message: "", tone: "", outcome: null };
  }
  if (event.type === "local-error") {
    return { message: event.message || "", tone: "error", outcome: null };
  }
  if (event.type === "flow-error") {
    const message = event.message || "";
    return {
      message,
      tone: "error",
      outcome: { ok: false, message, hash: event.hash || "" },
    };
  }
  if (event.type === "flow-ok") {
    const message = event.message || "";
    return {
      message,
      tone: "ok",
      outcome: { ok: true, message, hash: event.hash || "" },
    };
  }
  return { message: "", tone: "", outcome: null };
}
