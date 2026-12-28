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
export const GUARDRAILS_PARTIAL_NOTE = "Partial: some values could not be read, so the rows marked Unavailable are missing.";
const IDLE_TIP = "Idle floor: the share of vault USDC kept unlent in the vault so withdrawals can be paid quickly.";
const EPOCH_TIP = "Epoch move cap: the most the vault may move in one period, and the cooldown is the wait between moves.";
const DEPOSIT_TIP = "Deposit cap: the most USDC the vault will hold in total.";
export const STRATEGY_CAP_TIP = "Strategy cap: the most of the vault's USDC that may be lent to the strategy. It is a share of vault assets, and the hard max is a fixed USDC ceiling from the guard contract. The lower of the two applies.";
export const WHOLE_VAULT_LABEL = "Whole vault (all depositors)";
const WHOLE_VAULT_TIP = "Whole vault (all depositors): how much of all the USDC in the testnet vault is lent to the strategy, and how much sits idle in the vault. This is the whole vault, not your own position.";

function tupleField(config, index, key) {
  if (Array.isArray(config)) return config[index];
  if (config && typeof config === "object") return config[key];
  return undefined;
}

function isAmount(value) {
  return typeof value === "bigint" && value >= 0n;
}

/** Nearest whole USDC, for the "now about" strategy cap amount. */
function aboutUsdc(value) {
  const whole = (value + 500_000n) / 1_000_000n;
  return whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") + " USDC";
}

/** Percent with one decimal, rounded half up. */
function percentLabel(part, whole) {
  if (!isAmount(part) || !isAmount(whole)) return null;
  // An empty vault has nothing invested: 0%.
  if (whole === 0n) return part === 0n ? "0%" : null;
  const tenths = (part * 1000n + whole / 2n) / whole;
  const fraction = tenths % 10n;
  return fraction === 0n ? (tenths / 10n).toString() + "%" : (tenths / 10n).toString() + "." + fraction.toString() + "%";
}

/**
 * Read-only on-chain guardrails for the v1 Base Sepolia vault and its allocator guard.
 * Every value comes from a chain read. A value that could not be read is shown as
 * Unavailable, never replaced with a default.
 * Status is "live" when every row was read, "partial" when only some reads failed,
 * and "unavailable" when every row is Unavailable.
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
  totalDebt,
  totalIdle,
} = {}) {
  if (pending) return { status: "loading", rows: [] };
  const rows = [];
  const approved = tupleField(strategyConfig, 0, "approved");
  const capAbs = tupleField(strategyConfig, 1, "capAbs");
  const capBps = tupleField(strategyConfig, 2, "capBps");
  const strategyPercent = bpsLabel(typeof capBps === "bigint" ? capBps : null);
  if (strategyPercent && isAmount(capAbs)) {
    const suffix = approved === false ? " · strategy not approved" : "";
    // capBps is the share of vault assets; capAbs is the guard's fixed per-strategy hard max.
    const share = isAmount(totalAssets)
      ? strategyPercent + " of vault assets (now about " + aboutUsdc((totalAssets * capBps) / 10_000n) + ")"
      : strategyPercent + " of vault assets";
    rows.push({ id: "strategy", label: "Strategy cap", value: share + " · hard max " + formatUsdcCap(capAbs) + suffix, tip: STRATEGY_CAP_TIP });
  } else {
    rows.push({ id: "strategy", label: "Strategy cap", value: "Unavailable", tip: STRATEGY_CAP_TIP, muted: true });
  }
  const investedPercent = percentLabel(totalDebt, totalAssets);
  rows.push(investedPercent && isAmount(totalIdle)
    ? {
      id: "invested",
      label: WHOLE_VAULT_LABEL,
      value: "Invested: " + investedPercent + " (" + formatUsdcCap(totalDebt) + " in strategy · " + formatUsdcCap(totalIdle) + " idle)",
      tip: WHOLE_VAULT_TIP,
    }
    : { id: "invested", label: WHOLE_VAULT_LABEL, value: "Unavailable", tip: WHOLE_VAULT_TIP, muted: true });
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
  rows.push(isAmount(cap)
    ? { id: "deposit", label: "Deposit cap", value: formatUsdcCap(cap), tip: DEPOSIT_TIP }
    : { id: "deposit", label: "Deposit cap", value: "Unavailable", tip: DEPOSIT_TIP, muted: true });
  const missing = rows.filter((row) => row.value === "Unavailable").length;
  if (missing === rows.length) return { status: "unavailable", rows };
  if (missing > 0 || failed) {
    // The note is a row so the card marks itself partial without a page change.
    rows.push({ id: "partial", label: "Guardrails read", value: GUARDRAILS_PARTIAL_NOTE, tip: GUARDRAILS_PARTIAL_NOTE, muted: true });
    return { status: "partial", rows, note: GUARDRAILS_PARTIAL_NOTE };
  }
  return { status: "live", rows };
}

export function selectGuardrailRows({ enabled = false, ...fields } = {}) {
  if (!enabled) return GUARDRAILS_OFF;
  return formatGuardrailRows(fields);
}
