import { shortAddress } from "./firstRun";
import { formatTokenAmount } from "./vaultActions";
import { BASE_SEPOLIA_CHAIN_ID } from "./vaultDeployments";

/** Reporter paces healthy reports at 12 hours. Older than that is stale. */
export const REPORT_STALE_AFTER_SECONDS = 12 * 60 * 60;

export const UNAVAILABLE_AGENT_HEADLINE = "Base Sepolia vault status could not be read.";
export const NO_KEEPER = "No automated keeper is registered.";
export const KEEPER_READING = "Reading keeper registration…";
export const KEEPER_UNREADABLE = "Keeper registration could not be read.";

const vaultAgentAbi = [
  {
    type: "function",
    name: "strategies",
    stateMutability: "view",
    inputs: [{ name: "strategy", type: "address" }],
    outputs: [
      { name: "activation", type: "uint256" },
      { name: "last_report", type: "uint256" },
      { name: "current_debt", type: "uint256" },
      { name: "max_debt", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "totalIdle",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "idle", type: "uint256" }],
  },
  {
    type: "function",
    name: "totalDebt",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "debt", type: "uint256" }],
  },
  {
    type: "function",
    name: "totalAssets",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "assets", type: "uint256" }],
  },
];

const reporterAbi = [
  {
    type: "function",
    name: "lastReport",
    stateMutability: "view",
    inputs: [{ name: "strategy", type: "address" }],
    outputs: [{ name: "timestamp", type: "uint256" }],
  },
];

const allocatorGuardAbi = [
  {
    type: "function",
    name: "allocators",
    stateMutability: "view",
    inputs: [{ name: "who", type: "address" }],
    outputs: [{ name: "allowed", type: "bool" }],
  },
];

export function agentReadsReady(gate) {
  return Boolean(
    gate
    && gate.enabled
    && gate.vault
    && gate.strategy
    && gate.reporter
    && gate.allocator
    && gate.allocatorGuard,
  );
}

export function agentStatusContracts(gate, chainId = BASE_SEPOLIA_CHAIN_ID) {
  if (!agentReadsReady(gate)) return [];
  const vault = { address: gate.vault, abi: vaultAgentAbi, chainId };
  return [
    { ...vault, functionName: "strategies", args: [gate.strategy] },
    { ...vault, functionName: "totalIdle" },
    { ...vault, functionName: "totalDebt" },
    { ...vault, functionName: "totalAssets" },
    {
      address: gate.reporter,
      abi: reporterAbi,
      chainId,
      functionName: "lastReport",
      args: [gate.strategy],
    },
    {
      address: gate.allocatorGuard,
      abi: allocatorGuardAbi,
      chainId,
      functionName: "allocators",
      args: [gate.allocator],
    },
  ];
}

function successResult(entry) {
  if (!entry || entry.status !== "success") return undefined;
  return entry.result;
}

function strategyFields(result) {
  if (!result || typeof result !== "object") return null;
  const activation = typeof result.activation === "bigint" ? result.activation : result[0];
  const lastReport = typeof result.last_report === "bigint" ? result.last_report : result[1];
  const currentDebt = typeof result.current_debt === "bigint" ? result.current_debt : result[2];
  if (typeof activation !== "bigint" || typeof lastReport !== "bigint" || typeof currentDebt !== "bigint") {
    return null;
  }
  return { activation, lastReport, currentDebt };
}

function formatAge(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 60) return "less than a minute";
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

function amountLabel(value) {
  const text = formatTokenAmount(value);
  if (!text || text === "—") return null;
  return text;
}

/**
 * Keeper line from a discovered contract, not a hardcoded address.
 * lastMove is the guard's lastMove(strategy). That slot is the last guarded
 * move of the strategy by any allowed allocator, not a move by this keeper.
 * Zero means that slot has never been written. This does not say the keeper
 * runs on a schedule.
 */
export function formatKeeperStatus({ status, address, lastMove, now } = {}) {
  if (status === "loading") return KEEPER_READING;
  if (status === "unavailable") return KEEPER_UNREADABLE;
  if (status !== "registered") return NO_KEEPER;
  const short = shortAddress(address);
  if (!short) return NO_KEEPER;
  const named = `Keeper ${short} is registered as an allocator.`;
  if (typeof lastMove !== "bigint") return named;
  if (lastMove === 0n) return `${named} No guarded strategy move yet.`;
  const nowBig = BigInt(now ?? 0);
  if (nowBig < lastMove) return `${named} Last guarded strategy move time is ahead of this clock.`;
  return `${named} Last guarded strategy move ${formatAge(nowBig - lastMove)} ago.`;
}

/**
 * Derived Base Sepolia status. Other chains and failed reads stay on the
 * existing preview copy. Nothing here is a write.
 */
export function formatAgentStatus({ enabled, pending, failed, data, now, keeper } = {}) {
  if (!enabled) return { mode: "preview", headline: "", lines: [] };
  if (failed) return { mode: "unavailable", headline: UNAVAILABLE_AGENT_HEADLINE, lines: [] };
  if (pending || !Array.isArray(data)) return { mode: "loading", headline: "Reading Base Sepolia vault status…", lines: [] };

  const strategy = strategyFields(successResult(data[0]));
  const idle = successResult(data[1]);
  const reporterReport = successResult(data[4]);
  const allocator = successResult(data[5]);
  if (
    !strategy
    || typeof idle !== "bigint"
    || typeof reporterReport !== "bigint"
    || typeof allocator !== "boolean"
  ) {
    return { mode: "unavailable", headline: UNAVAILABLE_AGENT_HEADLINE, lines: [] };
  }

  const latest = strategy.lastReport > reporterReport ? strategy.lastReport : reporterReport;
  const lines = [];
  if (latest === 0n) {
    lines.push("No report has been recorded yet. Stale.");
  } else {
    const nowBig = BigInt(now ?? 0);
    if (nowBig < latest) {
      lines.push("Last report time is ahead of this clock.");
    } else {
      const age = nowBig - latest;
      const stale = age >= BigInt(REPORT_STALE_AFTER_SECONDS);
      lines.push(`Last reported ${formatAge(age)} ago.${stale ? " Stale." : ""}`);
    }
  }

  const idleText = amountLabel(idle);
  const debtText = amountLabel(strategy.currentDebt);
  if (!idleText || !debtText) {
    return { mode: "unavailable", headline: UNAVAILABLE_AGENT_HEADLINE, lines: [] };
  }
  lines.push(`Idle ${idleText} USDC · In the strategy ${debtText} USDC.`);
  lines.push(allocator
    ? "The published allocator address is registered."
    : "The published allocator address is not registered.");
  lines.push(formatKeeperStatus({ ...keeper, now }));

  return {
    mode: "live",
    headline: strategy.activation > 0n ? "Strategy is active" : "Strategy is not active",
    lines,
  };
}

export function deriveAgentStatus({
  chainId,
  gate,
  isError = false,
  isPlaceholderData = false,
  data,
  now,
  keeper,
} = {}) {
  const enabled = agentReadsReady(gate) && Number(chainId) === BASE_SEPOLIA_CHAIN_ID;
  const pending = enabled && (Boolean(isPlaceholderData) || !Array.isArray(data));
  const failed = enabled && Boolean(isError) && !Array.isArray(data) && !isPlaceholderData;
  return formatAgentStatus({ enabled, pending, failed, data, now, keeper });
}
