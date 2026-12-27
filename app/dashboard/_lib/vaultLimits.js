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
 * Read-only deposit cap, idle floor, and allocator epoch settings.
 * Remaining room stays on the vault card. A zero that was actually read stays zero.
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
      `Deposit cap ${formatUsdcCap(cap)}`,
      `Idle floor: ${formatUsdcCap(floor)} (${floorPercent})`,
      `Epoch move cap ${epoch} · cooldown ${wait}`,
    ],
  };
}

export const GUARDRAILS_OFF = { status: "off", rows: [] };
const IDLE_TIP = "Idle floor: the share of vault USDC kept unlent in the vault so withdrawals can be paid quickly.";
const EPOCH_TIP = "Epoch move cap: the most the vault may move in one period, and the cooldown is the wait between moves.";
const DEPOSIT_TIP = "Deposit cap: the most USDC the vault will hold in total.";
export const STRATEGY_CAP_TIP = "Strategy cap: the most of the vault's USDC that may be lent to the strategy, as a share of vault assets and as a USDC amount. The lower of the two applies.";

function tupleField(config, index, key) {
  if (Array.isArray(config)) return config[index];
  if (config && typeof config === "object") return config[key];
  return undefined;
}

/**
 * Read-only on-chain guardrails for the v1 Base Sepolia vault and its allocator guard.
 * Every value comes from a chain read. A value that could not be read is shown as
 * Unavailable, never replaced with a default.
 */
export function formatGuardrailRows({
  pending = false,
  failed = false,
  cap,
  totalAssets,
  minIdleBps,
  epochMoveBps,
  cooldown,
  strategyConfig,
} = {}) {
  if (pending) return { status: "loading", rows: [] };
  const rows = [];
  const approved = tupleField(strategyConfig, 0, "approved");
  const capAbs = tupleField(strategyConfig, 1, "capAbs");
  const capBps = tupleField(strategyConfig, 2, "capBps");
  const strategyPercent = bpsLabel(typeof capBps === "bigint" ? capBps : null);
  if (strategyPercent && typeof capAbs === "bigint" && capAbs >= 0n) {
    const suffix = approved === false ? " · strategy not approved" : "";
    rows.push({ id: "strategy", label: "Strategy cap", value: strategyPercent + " of vault assets · up to " + formatUsdcCap(capAbs) + suffix, tip: STRATEGY_CAP_TIP });
  } else {
    rows.push({ id: "strategy", label: "Strategy cap", value: "Unavailable", tip: STRATEGY_CAP_TIP, muted: true });
  }
  const floorPercent = bpsLabel(typeof minIdleBps === "bigint" ? minIdleBps : null);
  const floor = floorAssets(totalAssets, minIdleBps);
  rows.push(floorPercent && floor != null
    ? { id: "idle", label: "Idle floor", value: floorPercent + " (" + formatUsdcCap(floor) + " now)", tip: IDLE_TIP }
    : { id: "idle", label: "Idle floor", value: "Unavailable", tip: IDLE_TIP, muted: true });
  const epoch = bpsLabel(typeof epochMoveBps === "bigint" ? epochMoveBps : null);
  const wait = cooldownLabel(typeof cooldown === "bigint" ? cooldown : null);
  rows.push(epoch && wait
    ? { id: "epoch", label: "Epoch move cap", value: epoch + " · cooldown " + wait, tip: EPOCH_TIP }
    : { id: "epoch", label: "Epoch move cap", value: "Unavailable", tip: EPOCH_TIP, muted: true });
  rows.push(typeof cap === "bigint" && cap >= 0n
    ? { id: "deposit", label: "Deposit cap", value: formatUsdcCap(cap), tip: DEPOSIT_TIP }
    : { id: "deposit", label: "Deposit cap", value: "Unavailable", tip: DEPOSIT_TIP, muted: true });
  if (failed && rows.every((row) => row.value === "Unavailable")) return { status: "unavailable", rows };
  return { status: "live", rows };
}

export function selectGuardrailRows({ enabled = false, ...fields } = {}) {
  if (!enabled) return GUARDRAILS_OFF;
  return formatGuardrailRows(fields);
}
