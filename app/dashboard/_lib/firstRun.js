import { BASE_SEPOLIA_CHAIN_ID, readTestnetVaultDeployment } from "./vaultDeployments";
import { formatTokenAmount } from "./vaultActions";

/** Aave faucet once Test Mode is on. Query params do not turn Test Mode on. */
export const AAVE_BASE_SEPOLIA_FAUCET_URL = "https://app.aave.com/faucet/?marketName=proto_base_sepolia_v3";

export const AAVE_FAUCET_LINK_LABEL = "Aave Base Sepolia faucet";

/** Manifest USDC the vault accepts. Not hardcoded a second time. */
export function vaultUsdcAddress() {
  const usdc = readTestnetVaultDeployment().usdc;
  return typeof usdc === "string" ? usdc : "";
}

export function testUsdcFaucetDetail() {
  const token = vaultUsdcAddress();
  const tokenLine = token
    ? `The vault token is Aave mock USDC ${token} (6 decimals). If the balance looks blank, import that address with 6 decimals.`
    : "The vault token is the Aave mock USDC in the Base Sepolia deployment (6 decimals).";
  return `Get Base Sepolia ETH for gas first, unless your wallet sponsors gas. Aave asks you to connect the same wallet again. That is expected. In Aave Settings, turn Test Mode on first. Confirm the page says Base Sepolia Faucet. Click Faucet on the USDC row and confirm in your wallet. Do not use faucet.circle.com or a Circle or Coinbase 20 USDC faucet. That mints a different token this vault will not accept. ${tokenLine}`;
}

export const FIRST_RUN_DISMISS_KEY = "veriyield.firstRun.dismissed.v1";

/** Completed Base Sepolia steps that the session log would otherwise forget. */
export const FIRST_RUN_PROGRESS_PREFIX = "veriyield.firstRun.progress.v1.";

export function emptyFirstRunProgress() {
  return { deposit: false, activity: false, redeem: false };
}

export const BASE_SEPOLIA_DROPDOWN_HINT = "The testnet vault is on Base Sepolia. Choose Base Sepolia in the network dropdown at the top of the page.";

export const CONNECTING_TITLE = "Connecting… check your wallet";

/**
 * Wagmi's mount probe sets status to "connecting" before any wallet prompt.
 * That flash has no account and happens before the probe has settled.
 * A later "connecting" status, a connector message, or an account is a real attempt.
 */
export function connectionAttemptInFlight(input = {}) {
  const status = typeof input.status === "string" ? input.status : "";
  if (status !== "connecting" && status !== "reconnecting") return false;
  if (input.userConnect === true || input.connectPending === true) return true;
  if (input.connector) return true;
  if (input.address) return true;
  if (input.probeSettled === true) return true;
  return false;
}

const STEPS = [
  {
    id: "connect",
    title: "Connect a wallet",
    detail: "Use the connect button in the header.",
  },
  {
    id: "network",
    title: "Pick Base Sepolia",
    detail: BASE_SEPOLIA_DROPDOWN_HINT,
  },
  {
    id: "usdc",
    title: "Get test USDC",
    detail: testUsdcFaucetDetail(),
    href: AAVE_BASE_SEPOLIA_FAUCET_URL,
    hrefLabel: AAVE_FAUCET_LINK_LABEL,
  },
  {
    id: "deposit",
    title: "Deposit a small amount",
    detail: "In the Testnet vault panel, deposit a small amount. Approve USDC if the wallet asks, then confirm the deposit.",
  },
  {
    id: "activity",
    title: "See it in the activity log",
    detail: "The activity log records the USDC approval and the deposit, including the transaction hash.",
  },
  {
    id: "redeem",
    title: "Withdraw or redeem",
    detail: "After the deposit, withdraw or redeem in the Testnet vault panel. An exact withdraw can revert from Aave rounding. Redeem all uses every share with the max loss shown on the Redeem card. The default is 10 bps, the cap is 100 bps, and 10000 bps is not allowed.",
  },
];

function hasEvent(entries, name) {
  return Array.isArray(entries) && entries.some((entry) => entry && entry.event === name);
}

function bigintOrNull(value) {
  return typeof value === "bigint" ? value : null;
}

export function shortAddress(address) {
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) return "";
  return `${address.slice(0, 4)}…${address.slice(-2)}`;
}

/**
 * Ordered first-run steps. A step is done only from a connected wallet,
 * the Base Sepolia chain, a real balance read, or a session activity entry.
 * A missing read is loading, never a fake zero.
 */
export function deriveFirstRunSteps(input = {}) {
  const accountPending = connectionAttemptInFlight(input);
  const connected = Boolean(input.connected && input.address) && !accountPending;
  const onSepolia = connected && Number(input.chainId) === BASE_SEPOLIA_CHAIN_ID;
  const readStatus = input.readStatus || "off";
  const usdc = bigintOrNull(input.usdcBalance);
  const shares = bigintOrNull(input.shares);
  const allowance = bigintOrNull(input.allowance);
  const entries = Array.isArray(input.activityEntries) ? input.activityEntries : [];
  const remembered = input.remembered && typeof input.remembered === "object"
    ? input.remembered
    : emptyFirstRunProgress();
  const depositInLog = hasEvent(entries, "Deposit");
  const approvalInLog = hasEvent(entries, "USDC approval");
  // A cleared log must not undo a deposit, activity, or redeem that already happened.
  const redeemed = hasEvent(entries, "Redeem") || remembered.redeem === true;
  const holdsShares = onSepolia && shares != null && shares > 0n;
  const holdsUsdc = onSepolia && usdc != null && usdc > 0n;
  const deposited = depositInLog || holdsShares || redeemed || remembered.deposit === true;
  const activitySeen = depositInLog || redeemed || remembered.activity === true || holdsShares;
  const obtainedUsdc = holdsUsdc || deposited;
  const ready = onSepolia && readStatus === "ready";

  const flags = {
    connect: connected ? "done" : "todo",
    network: onSepolia ? "done" : "todo",
    usdc: "todo",
    deposit: deposited ? "done" : "todo",
    activity: activitySeen ? "done" : "todo",
    redeem: redeemed ? "done" : "todo",
  };

  if (obtainedUsdc) flags.usdc = "done";
  else if (onSepolia && (readStatus === "loading" || readStatus === "idle")) flags.usdc = "loading";
  else if (onSepolia && readStatus === "error" && usdc == null) flags.usdc = "error";
  else if (onSepolia && usdc === 0n) flags.usdc = "todo";

  if (redeemed) {
    flags.deposit = "done";
    flags.usdc = "done";
    flags.activity = "done";
  }

  const templates = STEPS.map((step) => ({ ...step }));
  if (accountPending) {
    templates[0].title = CONNECTING_TITLE;
    templates[0].detail = "Connecting… check your wallet";
  } else if (connected) {
    templates[0].title = "Wallet connected";
    const short = shortAddress(input.address);
    if (short) templates[0].detail = short;
  }
  if (onSepolia) templates[1].detail = "This wallet is on Base Sepolia.";

  let blocker = null;
  const steps = templates.map((step, index) => {
    const flag = flags[step.id];
    if (flag === "done") return { ...step, status: "done", statusLabel: "Done", waitingOn: "" };
    if (blocker) {
      return {
        ...step,
        status: "upcoming",
        statusLabel: "To do",
        waitingOn: `After step ${blocker.number}: ${blocker.title}`,
      };
    }
    blocker = { number: index + 1, title: step.title };
    if (flag === "loading") return { ...step, status: "loading", statusLabel: "Checking", waitingOn: "" };
    return { ...step, status: "current", statusLabel: "Now", waitingOn: "" };
  });

  const usdcStep = steps.find((step) => step.id === "usdc");
  if (usdcStep && usdcStep.status === "loading") {
    usdcStep.detail = "Checking your Base Sepolia USDC balance…";
  } else if (usdcStep && usdcStep.status === "current" && onSepolia && readStatus === "error" && usdc == null && !obtainedUsdc) {
    usdcStep.detail = "The USDC balance could not be read. That is not a zero balance. Retry the vault read, then check this step again.";
  } else if (usdcStep && ready && usdc != null) {
    const line = `Wallet USDC on Base Sepolia: ${formatTokenAmount(usdc)}.`;
    usdcStep.detail = usdc === 0n && usdcStep.status !== "done"
      ? `${line} ${testUsdcFaucetDetail()}`
      : line;
  }

  const depositStep = steps.find((step) => step.id === "deposit");
  if (depositStep && (depositStep.status === "current" || depositStep.status === "loading" || ready)) {
    if (input.gateEnabled === false) {
      depositStep.detail = "The Testnet vault panel stays off until a Base Sepolia broadcast is published.";
    } else if (allowance != null && allowance > 0n) {
      depositStep.detail = "USDC is already approved for the vault. Deposit a small amount in the Testnet vault panel.";
    } else if (allowance === 0n) {
      depositStep.detail = "The vault will ask you to approve USDC, then confirm the deposit. Stay on Base Sepolia until both prompts finish.";
    } else if (approvalInLog && !depositInLog) {
      depositStep.detail = "USDC approval is in the activity log. Confirm the deposit next.";
    }
    if (ready && allowance != null && depositStep.status !== "done") {
      depositStep.detail = `USDC allowance for the vault: ${formatTokenAmount(allowance)}. ${depositStep.detail}`;
    }
  }
  if (depositStep && depositStep.status === "done" && onSepolia && shares != null) {
    depositStep.detail = `You hold ${formatTokenAmount(shares)} shares from a deposit.`;
  }

  const activityStep = steps.find((step) => step.id === "activity");
  if (activityStep && ready) {
    if (activityStep.status === "done" && holdsShares && !depositInLog && !redeemed) {
      activityStep.detail = "You hold shares from a deposit. The activity log is kept on this device only.";
    } else if (activityStep.status === "done") {
      activityStep.detail = "The deposit is in the activity log.";
    } else if (holdsShares && !depositInLog) {
      activityStep.detail = "Vault shares show a deposit. The activity log does not have that deposit yet.";
    } else if (!depositInLog) {
      activityStep.detail = "No deposit is in the activity log yet. The activity log records the USDC approval and the deposit, including the transaction hash.";
    }
  }

  const redeemStep = steps.find((step) => step.id === "redeem");
  if (redeemStep && (redeemed || (onSepolia && shares != null))) {
    const sharesLine = `Vault shares: ${formatTokenAmount(shares)}.`;
    const loss = "The default is 10 bps, the cap is 100 bps, and 10000 bps is not allowed.";
    // A redeem that just landed still has the previous share balance until the
    // refetch returns. Keep the done sentence, and wait for the fresh read
    // before quoting a share count. A balance from another chain is not quoted.
    const sharesAreFresh = onSepolia && shares != null && input.sharesFresh !== false;
    if (redeemed) {
      redeemStep.detail = sharesAreFresh ? `${sharesLine} Redeemed. ${loss}` : `Redeemed. ${loss}`;
    } else if (shares === 0n) redeemStep.detail = `${sharesLine} Withdraw and redeem stay off until a deposit confirms. ${loss}`;
    else redeemStep.detail = `${sharesLine} Withdraw or redeem in the Testnet vault panel. ${loss}`;
  }

  const current = steps.find((step) => step.status === "current" || step.status === "loading") || null;
  return {
    steps,
    currentId: current ? current.id : null,
    complete: steps.every((step) => step.status === "done"),
  };
}

export function firstRunSummary(model) {
  const connect = model?.steps?.find((step) => step.id === "connect");
  if (connect?.title === CONNECTING_TITLE) return "Connecting… check your wallet.";
  if (!connect || connect.status !== "done") {
    return `Current step: ${connect?.title || "Connect a wallet"}.`;
  }
  const short = typeof connect.detail === "string" && connect.detail.startsWith("0x") ? connect.detail : "";
  const who = short ? `Wallet connected (${short}).` : "Wallet connected.";
  if (model.complete) return `${who} Setup complete. You can dismiss this checklist.`;
  const current = model.steps.find((step) => step.id === model.currentId);
  return current ? `${who} Current step: ${current.title}.` : who;
}

export function readFirstRunDismissed(storage) {
  if (!storage || typeof storage.getItem !== "function") return false;
  try {
    return storage.getItem(FIRST_RUN_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeFirstRunDismissed(storage, dismissed) {
  if (!storage || typeof storage.setItem !== "function" || typeof storage.removeItem !== "function") return false;
  try {
    if (dismissed) storage.setItem(FIRST_RUN_DISMISS_KEY, "1");
    else storage.removeItem(FIRST_RUN_DISMISS_KEY);
    return true;
  } catch {
    return false;
  }
}

export function browserLocalStorage() {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function firstRunProgressKey(address) {
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) return "";
  return `${FIRST_RUN_PROGRESS_PREFIX}${address.toLowerCase()}.${BASE_SEPOLIA_CHAIN_ID}`;
}

export function readFirstRunProgress(storage, address) {
  const key = firstRunProgressKey(address);
  if (!key || !storage || typeof storage.getItem !== "function") return emptyFirstRunProgress();
  try {
    const parsed = JSON.parse(storage.getItem(key) || "");
    if (!parsed || typeof parsed !== "object") return emptyFirstRunProgress();
    return {
      deposit: parsed.deposit === true,
      activity: parsed.activity === true,
      redeem: parsed.redeem === true,
    };
  } catch {
    return emptyFirstRunProgress();
  }
}

export function writeFirstRunProgress(storage, address, progress) {
  const key = firstRunProgressKey(address);
  if (!key || !storage || typeof storage.setItem !== "function") return false;
  const next = {
    deposit: progress?.deposit === true,
    activity: progress?.activity === true,
    redeem: progress?.redeem === true,
  };
  try {
    storage.setItem(key, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function mergeFirstRunProgress(current, next) {
  return {
    deposit: Boolean(current?.deposit || next?.deposit),
    activity: Boolean(current?.activity || next?.activity),
    redeem: Boolean(current?.redeem || next?.redeem),
  };
}

export function progressFromSteps(model) {
  const done = (id) => Boolean(model?.steps?.some((step) => step.id === id && step.status === "done"));
  return {
    deposit: done("deposit"),
    activity: done("activity"),
    redeem: done("redeem"),
  };
}
