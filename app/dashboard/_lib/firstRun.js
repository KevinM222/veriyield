import { BASE_SEPOLIA_CHAIN_ID } from "./vaultDeployments";

/** Aave faucet from docs/sepolia-first-run.md. Turn testnet mode on and choose Base Sepolia. */
export const AAVE_BASE_SEPOLIA_FAUCET_URL = "https://app.aave.com/faucet";

export const FIRST_RUN_DISMISS_KEY = "veriyield.firstRun.dismissed.v1";

const STEPS = [
  {
    id: "connect",
    title: "Connect a wallet",
    detail: "Use the connect button in the header.",
  },
  {
    id: "network",
    title: "Pick Base Sepolia",
    detail: "The testnet vault is on Base Sepolia. Choose Base Sepolia in the network button.",
  },
  {
    id: "usdc",
    title: "Get test USDC",
    detail: "Open the Aave faucet, turn testnet mode on, choose Base Sepolia, and mint USDC. Test USDC has no monetary value.",
    href: AAVE_BASE_SEPOLIA_FAUCET_URL,
    hrefLabel: "Aave Base Sepolia faucet",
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
    title: "Redeem",
    detail: "Redeem shares with the max loss shown on the Redeem card. The default is 10 bps, the cap is 100 bps, and 10000 bps is not allowed.",
  },
];

function hasEvent(entries, name) {
  return Array.isArray(entries) && entries.some((entry) => entry && entry.event === name);
}

function bigintOrNull(value) {
  return typeof value === "bigint" ? value : null;
}

/**
 * Ordered first-run steps. A step is done only from a connected wallet,
 * the Base Sepolia chain, a real balance read, or a session activity entry.
 * A missing read is loading, never a fake zero.
 */
export function deriveFirstRunSteps(input = {}) {
  const connected = Boolean(input.connected && input.address);
  const onSepolia = connected && Number(input.chainId) === BASE_SEPOLIA_CHAIN_ID;
  const readStatus = input.readStatus || "off";
  const usdc = bigintOrNull(input.usdcBalance);
  const shares = bigintOrNull(input.shares);
  const allowance = bigintOrNull(input.allowance);
  const entries = Array.isArray(input.activityEntries) ? input.activityEntries : [];
  const depositInLog = hasEvent(entries, "Deposit");
  const approvalInLog = hasEvent(entries, "USDC approval");
  const redeemed = hasEvent(entries, "Redeem");
  const holdsShares = shares != null && shares > 0n;
  const holdsUsdc = usdc != null && usdc > 0n;
  const deposited = depositInLog || holdsShares || redeemed;
  const obtainedUsdc = holdsUsdc || deposited;

  const flags = {
    connect: connected ? "done" : "todo",
    network: onSepolia ? "done" : "todo",
    usdc: "todo",
    deposit: deposited ? "done" : "todo",
    activity: depositInLog || redeemed ? "done" : "todo",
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

  let seenOpen = false;
  const steps = STEPS.map((step) => {
    const flag = flags[step.id];
    if (flag === "done") return { ...step, status: "done" };
    if (seenOpen) return { ...step, status: "upcoming" };
    seenOpen = true;
    if (flag === "loading") return { ...step, status: "loading" };
    if (flag === "error") return { ...step, status: "current" };
    return { ...step, status: "current" };
  });

  const usdcStep = steps.find((step) => step.id === "usdc");
  if (usdcStep && usdcStep.status === "loading") {
    usdcStep.detail = "Checking your Base Sepolia USDC balance…";
  } else if (usdcStep && usdcStep.status === "current" && onSepolia && readStatus === "error" && usdc == null && !obtainedUsdc) {
    usdcStep.detail = "The USDC balance could not be read. That is not a zero balance. Retry the vault read, then check this step again.";
  }

  const depositStep = steps.find((step) => step.id === "deposit");
  if (depositStep && (depositStep.status === "current" || depositStep.status === "loading")) {
    if (input.gateEnabled === false) {
      depositStep.detail = "The Testnet vault panel stays off until a Base Sepolia broadcast is published.";
    } else if (allowance != null && allowance > 0n) {
      depositStep.detail = "USDC is already approved for the vault. Deposit a small amount in the Testnet vault panel.";
    } else if (allowance === 0n) {
      depositStep.detail = "The vault will ask you to approve USDC, then confirm the deposit. Stay on Base Sepolia until both prompts finish.";
    } else if (approvalInLog && !depositInLog) {
      depositStep.detail = "USDC approval is in the activity log. Confirm the deposit next.";
    }
  }

  const current = steps.find((step) => step.status === "current" || step.status === "loading") || null;
  return {
    steps,
    currentId: current ? current.id : null,
    complete: steps.every((step) => step.status === "done"),
  };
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
