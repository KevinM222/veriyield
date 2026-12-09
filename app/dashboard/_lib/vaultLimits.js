import { formatUsdcCap } from "./positionReadout";

export const LIMITS_LOADING = "Reading vault limits…";
export const LIMITS_UNAVAILABLE = "Vault limits could not be read.";
export const LIMITS_OFF = { status: "off", lines: [] };

/**
 * Other chains and an inactive gate have no vault-limit read. Missing values
 * there are not a failed read.
 */
export function selectVaultLimits({ enabled = false, ...fields } = {}) {
  if (!enabled) return LIMITS_OFF;
  return formatVaultLimits(fields);
}

function bpsLabel(bps) {
  if (typeof bps !== "bigint" || bps < 0n) return null;
  if (bps % 100n === 0n) return `${(bps / 100n).toString()}%`;
  return `${bps.toString()} bps`;
}

function cooldownLabel(seconds) {
  if (typeof seconds !== "bigint" || seconds < 0n) return null;
  if (seconds === 0n) return "0 seconds";
  if (seconds % 3600n === 0n) {
    const hours = seconds / 3600n;
    return `${hours.toString()} hour${hours === 1n ? "" : "s"}`;
  }
  if (seconds % 60n === 0n) {
    const minutes = seconds / 60n;
    return `${minutes.toString()} minute${minutes === 1n ? "" : "s"}`;
  }
  return `${seconds.toString()} seconds`;
}

function floorAssets(totalAssets, minIdleBps) {
  if (typeof totalAssets !== "bigint" || typeof minIdleBps !== "bigint") return null;
  if (totalAssets < 0n || minIdleBps < 0n) return null;
  return (totalAssets * minIdleBps) / 10_000n;
}

/**
 * Read-only deposit cap, remaining room, idle floor, and allocator epoch settings.
 * A zero that was actually read stays zero.
 */
export function formatVaultLimits({
  pending = false,
  failed = false,
  cap,
  remaining,
  totalAssets,
  minIdleBps,
  minimumIdle,
  epochMoveBps,
  cooldown,
} = {}) {
  if (pending) return { status: "loading", lines: [LIMITS_LOADING] };
  if (failed) return { status: "unavailable", lines: [LIMITS_UNAVAILABLE] };
  if (
    typeof cap !== "bigint"
    || typeof remaining !== "bigint"
    || typeof totalAssets !== "bigint"
    || typeof minIdleBps !== "bigint"
    || typeof minimumIdle !== "bigint"
    || typeof epochMoveBps !== "bigint"
    || typeof cooldown !== "bigint"
  ) {
    return { status: "unavailable", lines: [LIMITS_UNAVAILABLE] };
  }
  const floor = floorAssets(totalAssets, minIdleBps);
  const floorPercent = bpsLabel(minIdleBps);
  const epoch = bpsLabel(epochMoveBps);
  const wait = cooldownLabel(cooldown);
  if (floor == null || !floorPercent || !epoch || !wait) {
    return { status: "unavailable", lines: [LIMITS_UNAVAILABLE] };
  }
  return {
    status: "live",
    lines: [
      `Deposit cap ${formatUsdcCap(cap)} · remaining room ${formatUsdcCap(remaining)}`,
      `Idle floor ${formatUsdcCap(floor)} (${floorPercent} of assets) · vault minimum idle ${formatUsdcCap(minimumIdle)}`,
      `Epoch move cap ${epoch} · cooldown ${wait}`,
    ],
  };
}
