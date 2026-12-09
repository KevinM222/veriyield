import { LOADING_MARK, UNAVAILABLE_LABEL, bigintReadLabel } from "./statusCopy";
import { BASE_SEPOLIA_CHAIN_ID } from "./vaultDeployments";

export const USDC_DECIMALS = 6;
export const BASESCAN_SEPOLIA_TX_PREFIX = "https://sepolia.basescan.org/tx/";

export const NO_VAULT_PUBLISHED = "the official mainnet vault is not deployed";
export const TESTNET_VAULT_LIVE = "The Base Sepolia testnet vault below is live.";
export const TESTNET_PANEL_POINTER = "Use the Testnet vault panel below to see this wallet's position.";

const CONFIRMED_ACTIVITY_EVENTS = new Set([
  "USDC approval",
  "Deposit",
  "Withdrawal",
  "Redeem",
]);

const TX_HASH = /(?:^|[^0-9a-fA-F])(0x[0-9a-fA-F]{64})(?![0-9a-fA-F])/;

/**
 * Format a 6-decimal USDC (or vault-share) amount.
 * Returns null for anything that is not a non-negative bigint so a failed
 * read cannot be shown as a formatted number.
 */
export function formatUsdcAmount(value) {
  if (typeof value !== "bigint" || value < 0n) return null;
  const scale = 10n ** BigInt(USDC_DECIMALS);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  return fraction ? `${whole.toString()}.${fraction}` : whole.toString();
}

/** 6-decimal USDC amount with thousands separators, for the hook cap and deposit limit. */
export function formatUsdcCap(value) {
  const amount = formatUsdcAmount(value);
  if (!amount) return "Unavailable";
  const [whole, fraction] = amount.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${fraction ? `${grouped}.${fraction}` : grouped} USDC`;
}

/** Deposit limit line. Same grouping as the hook cap. A real zero stays Unavailable. */
export function depositLimitText(entry, { pending = false, failed = false } = {}) {
  return bigintReadLabel(pending ? undefined : entry, {
    queryError: failed,
    hasData: !pending,
    zeroMeansUnavailable: true,
    format: formatUsdcCap,
  });
}

/**
 * Withdraw and redeem limits. A successful zero is an empty position.
 * A failed or unfinished read stays Unavailable or loading.
 */
export function actionLimitText(entry, unit, { pending = false, failed = false } = {}) {
  return bigintReadLabel(pending ? undefined : entry, {
    queryError: failed,
    hasData: !pending,
    format: formatUsdcAmount,
    unit,
  });
}

export function classifyContractRead(entry, { pending = false, failed = false } = {}) {
  if (failed) return { state: "failed" };
  if (pending) return { state: "loading" };
  if (entry && entry.status === "success" && typeof entry.result === "bigint" && entry.result >= 0n) {
    return { state: "ready", value: entry.result };
  }
  return { state: "failed" };
}

/**
 * Share value comes from convertToAssets. previewRedeem is not in the vault ABI.
 * A failed or unfinished asset read stays failed or loading. It is never
 * replaced with the share balance.
 */
export function classifyShareValueRead({ shares, assetsEntry, pending = false, failed = false } = {}) {
  if (!shares || shares.state === "loading") return { state: "loading" };
  if (shares.state !== "ready" || typeof shares.value !== "bigint") return { state: "failed" };
  return classifyContractRead(assetsEntry, { pending, failed });
}

export function formatPositionField(read, unit = "") {
  if (!read || read.state === "loading") {
    return { state: "loading", text: LOADING_MARK };
  }
  if (read.state !== "ready" || typeof read.value !== "bigint") {
    return { state: "failed", text: UNAVAILABLE_LABEL };
  }
  const amount = formatUsdcAmount(read.value);
  if (amount == null) return { state: "failed", text: UNAVAILABLE_LABEL };
  const state = read.value === 0n ? "zero" : "ready";
  return { state, text: unit ? `${amount} ${unit}` : amount };
}

export function formatPositionStats({ shares, shareValue, usdc } = {}) {
  const fields = {
    shares: formatPositionField(shares),
    shareValue: formatPositionField(shareValue, "USDC"),
    usdc: formatPositionField(usdc, "USDC"),
  };
  const list = [fields.shares, fields.shareValue, fields.usdc];
  return {
    ...fields,
    empty: list.every((field) => field.state === "zero"),
    failed: list.some((field) => field.state === "failed"),
    loading: list.some((field) => field.state === "loading"),
  };
}

const ACTIVITY_EXPLORERS = {
  1: { prefix: "https://etherscan.io/tx/", label: "View on Etherscan" },
  8453: { prefix: "https://basescan.org/tx/", label: "View on BaseScan" },
  42161: { prefix: "https://arbiscan.io/tx/", label: "View on Arbiscan" },
  10: { prefix: "https://optimistic.etherscan.io/tx/", label: "View on Etherscan" },
  137: { prefix: "https://polygonscan.com/tx/", label: "View on PolygonScan" },
  43114: { prefix: "https://snowtrace.io/tx/", label: "View on Snowtrace" },
  84532: { prefix: BASESCAN_SEPOLIA_TX_PREFIX, label: "View on BaseScan" },
};

export function basescanSepoliaTxUrl(hash) {
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return null;
  return `${BASESCAN_SEPOLIA_TX_PREFIX}${hash}`;
}

export function confirmedActivityLink(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (!CONFIRMED_ACTIVITY_EVENTS.has(entry.event)) return null;
  const detail = String(entry.detail || "");
  if (/simulated/i.test(detail) || /simulated/i.test(String(entry.event || ""))) return null;
  const match = detail.match(TX_HASH);
  if (!match) return null;
  const known = entry.chainId == null ? ACTIVITY_EXPLORERS[84532] : ACTIVITY_EXPLORERS[Number(entry.chainId)];
  if (!known) return null;
  return { href: `${known.prefix}${match[1]}`, label: known.label };
}

export function confirmedActivityTxUrl(entry) {
  return confirmedActivityLink(entry)?.href || null;
}

export function vaultStatusCopy(chainId, status) {
  return {
    suffix: status === "not_deployed" ? ` — ${NO_VAULT_PUBLISHED}` : "",
    pointer: Number(chainId) === BASE_SEPOLIA_CHAIN_ID ? TESTNET_PANEL_POINTER : "",
  };
}
