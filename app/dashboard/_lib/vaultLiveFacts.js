import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import { BASE_SEPOLIA_CHAIN_ID, isConfiguredAddress } from "./vaultDeployments";
import { formatUsdcAmount, formatUsdcCap } from "./positionReadout";

/** Deposit hook stale limit on Base Sepolia: 24h heartbeat plus 1h. */
export const BASE_SEPOLIA_FEED_STALE_AFTER_SECONDS = 90_000;
export const FEED_STALE_MARGIN_SECONDS = 60 * 60;

export const NO_REALIZED_APY = "Realized vault APY unavailable until a VaultLens address is published. The realized return over the readable window is shown with the portfolio.";
export const REALIZED_APY_UNREADABLE = "Realized vault APY unavailable. The price-per-share history could not be read.";
export const POSITION_CONNECT = "Connect a wallet to read your Base Sepolia vault shares, assets, and max withdraw.";

const WAD = 10n ** 18n;

const positionAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "maxWithdraw",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
];

export const vaultLensApyAbi = [
  {
    type: "function",
    name: "apy",
    stateMutability: "view",
    inputs: [{ name: "vault", type: "address" }],
    outputs: [{
      type: "tuple",
      components: [
        { name: "apyWad", type: "int256" },
        { name: "sufficient", type: "bool" },
        { name: "method", type: "uint8" },
        { name: "points", type: "uint256" },
        { name: "ppsThen", type: "uint256" },
        { name: "ppsNow", type: "uint256" },
        { name: "startedAt", type: "uint256" },
        { name: "endedAt", type: "uint256" },
        { name: "elapsed", type: "uint256" },
        { name: "ppsDecimals", type: "uint8" },
      ],
    }],
  },
];

/**
 * VaultLens is used only when the deployment manifest publishes its address.
 * The committed Base Sepolia manifest does not, so callers read the vault directly.
 */
export function publishedVaultLens(manifest = baseSepoliaManifest) {
  if (!manifest || manifest.broadcast !== true || Number(manifest.chainId) !== BASE_SEPOLIA_CHAIN_ID) {
    return { lens: null };
  }
  return {
    lens: isConfiguredAddress(manifest.vaultLens) ? manifest.vaultLens : null,
  };
}

export function realizedApyContracts({ lens, vault, chainId } = {}) {
  if (!isConfiguredAddress(lens) || !isConfiguredAddress(vault) || Number(chainId) !== BASE_SEPOLIA_CHAIN_ID) {
    return [];
  }
  return [{
    address: lens,
    abi: vaultLensApyAbi,
    chainId,
    functionName: "apy",
    args: [vault],
  }];
}

export function positionContracts({ vault, account, chainId } = {}) {
  if (!isConfiguredAddress(vault) || !isConfiguredAddress(account) || Number(chainId) !== BASE_SEPOLIA_CHAIN_ID) {
    return [];
  }
  const base = { address: vault, abi: positionAbi, chainId };
  return [
    { ...base, functionName: "balanceOf", args: [account] },
    { ...base, functionName: "maxWithdraw", args: [account] },
  ];
}

export function positionAssetsContract({ vault, shares, chainId } = {}) {
  if (!isConfiguredAddress(vault) || typeof shares !== "bigint" || Number(chainId) !== BASE_SEPOLIA_CHAIN_ID) {
    return [];
  }
  return [{
    address: vault,
    abi: positionAbi,
    chainId,
    functionName: "convertToAssets",
    args: [shares],
  }];
}

export function formatFeedAge(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n < 60) return "less than a minute";
  if (n < 3600) {
    const minutes = Math.floor(n / 60);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  if (n < 86400) {
    const hours = Math.floor(n / 3600);
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  const days = Math.floor(n / 86400);
  return `${days} day${days === 1 ? "" : "s"}`;
}

export function staleAfterSeconds(heartbeatSeconds) {
  const heartbeat = Number(heartbeatSeconds);
  if (!Number.isFinite(heartbeat) || heartbeat < 0) return null;
  return heartbeat + FEED_STALE_MARGIN_SECONDS;
}

export function formatDurationLimit(seconds) {
  if (seconds === BASE_SEPOLIA_FEED_STALE_AFTER_SECONDS) return "25 hours";
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  if (seconds % 60 === 0) {
    const minutes = seconds / 60;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  return `${seconds} seconds`;
}

/**
 * Age of a Chainlink round against heartbeat + 1 hour.
 * Exactly at the limit is still fresh, matching the deposit hook (`>`).
 */
export function formatFeedStaleness({
  quote,
  nowSeconds,
  staleAfterSeconds: limitSeconds,
  depositHook = false,
} = {}) {
  if (!quote || quote.status === "loading") {
    return { status: "loading", text: "USDC/USD feed …" };
  }
  if (quote.status === "none") return null;
  const limit = formatDurationLimit(limitSeconds);
  const limitSentence = depositHook && limit
    ? ` The deposit hook treats this feed as stale after ${limit}.`
    : limit
      ? ` This feed is stale after ${limit}.`
      : "";
  const updated = Number(quote.updatedAt);
  if (quote.status === "unavailable" || !Number.isFinite(updated)) {
    if (quote.status === "stale") {
      return { status: "stale", text: `USDC/USD feed is stale.${limitSentence}` };
    }
    return { status: "unavailable", text: "USDC/USD feed is unavailable." };
  }
  const age = Math.max(0, Number(nowSeconds) - updated);
  const ageLabel = formatFeedAge(age);
  if (!ageLabel) return { status: "unavailable", text: "USDC/USD feed is unavailable." };
  const stale = quote.status === "stale" || (typeof limitSeconds === "number" && age > limitSeconds);
  return {
    status: stale ? "stale" : "fresh",
    text: `USDC/USD feed updated ${ageLabel} ago. ${stale ? "Stale" : "Fresh"}.${limitSentence}`,
  };
}

export function formatRemainingRoom(value) {
  if (typeof value !== "bigint" || value < 0n) return "remaining room unavailable";
  return `remaining room ${formatUsdcCap(value)}`;
}

export function formatHookCapLine({ cap, remaining, launchUnpaused, pausedUntil } = {}) {
  const parts = [`Hook cap ${formatUsdcCap(cap)}`, formatRemainingRoom(remaining)];
  if (launchUnpaused === false) parts.push("deposits not unpaused");
  if (typeof pausedUntil === "bigint" && pausedUntil > 0n) parts.push("pause window set");
  return parts.join(" · ");
}

function amountText(value, unit) {
  const amount = formatUsdcAmount(value);
  if (amount == null) return "Unavailable";
  return unit ? `${amount} ${unit}` : amount;
}

export function formatPositionField(label, value, unit, { pending = false, failed = false } = {}) {
  if (pending) return `${label}: …`;
  if (failed || typeof value !== "bigint") return `${label}: Unavailable`;
  return `${label}: ${amountText(value, unit)}`;
}

/** One loading sentence, so a settled vault-panel zero is not paired with a pending "Vault shares: …". */
export function presentPositionLines(lines) {
  if (Array.isArray(lines) && lines.some((line) => String(line).endsWith(": …"))) {
    return ["Reading your Base Sepolia position…"];
  }
  return lines;
}

export function derivePositionLines({
  connected = false,
  pendingShares = false,
  failedShares = false,
  shares = null,
  pendingAssets = false,
  failedAssets = false,
  assets = null,
  pendingWithdraw = false,
  failedWithdraw = false,
  maxWithdraw = null,
} = {}) {
  if (!connected) return [POSITION_CONNECT];
  return [
    formatPositionField("Vault shares", shares, "", { pending: pendingShares, failed: failedShares }),
    formatPositionField("Assets", assets, "USDC", { pending: pendingAssets, failed: failedAssets }),
    formatPositionField("Max withdraw", maxWithdraw, "USDC", { pending: pendingWithdraw, failed: failedWithdraw }),
  ];
}

function normalizeApyView(view) {
  if (!view || typeof view !== "object") return null;
  if (Array.isArray(view)) {
    return {
      apyWad: view[0],
      sufficient: view[1],
      method: view[2],
      points: view[3],
      elapsed: view[8],
    };
  }
  return view;
}

export function formatApyPercent(apyWad) {
  if (typeof apyWad !== "bigint") return null;
  const abs = apyWad < 0n ? -apyWad : apyWad;
  const hundredths = (abs * 10_000n) / WAD;
  if (hundredths === 0n) return "0.00%";
  const whole = hundredths / 100n;
  const frac = (hundredths % 100n).toString().padStart(2, "0");
  return `${apyWad < 0n ? "-" : ""}${whole.toString()}.${frac}%`;
}

/**
 * A rate is shown only when VaultLens says the checkpoint window is sufficient
 * and the method is the checkpoint annualization (1). A flat share price is 0.00%.
 */
export function formatRealizedApy(view) {
  const parsed = normalizeApyView(view);
  if (!parsed || parsed.sufficient !== true || Number(parsed.method) !== 1 || typeof parsed.apyWad !== "bigint") {
    return NO_REALIZED_APY;
  }
  const percent = formatApyPercent(parsed.apyWad);
  if (!percent) return NO_REALIZED_APY;
  const elapsed = typeof parsed.elapsed === "bigint" && parsed.elapsed > 0n
    ? formatFeedAge(parsed.elapsed)
    : null;
  const points = typeof parsed.points === "bigint" ? parsed.points : null;
  const window = elapsed ? ` over ${elapsed}` : "";
  const count = points == null ? "" : ` from ${points.toString()} checkpoint${points === 1n ? "" : "s"}`;
  return `Realized vault APY ${percent}${window}${count}.`;
}
