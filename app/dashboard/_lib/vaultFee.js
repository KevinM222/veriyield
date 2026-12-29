import { formatUsdcCap } from "./positionReadout";
import { isConfiguredAddress, readTestnetVaultDeployment } from "./vaultDeployments";
import { isTransportFailure } from "./guardrailsRead";

/**
 * Read-only fee line for the vault card.
 *
 * The Base Sepolia v1 testnet vault has no performance fee, so its line is the
 * fixed "Fees: 0% (testnet)". A fee-capable vault (the mainnet launch from #179,
 * or a fee-capable testnet deployment) reads its fee live from the strategy.
 * Nothing here is a default: a value that could not be read is shown as
 * Unavailable, never replaced with 8%.
 */

export const TESTNET_NO_FEE_LINE = "Fees: 0% (testnet)";
export const FEE_UNAVAILABLE_LINE = "Fees: Unavailable";
export const FEE_LOADING_LINE = "Fees: reading…";

/** BaseConstants.MAX_PERFORMANCE_FEE_BPS: the hard cap is 25%. */
export const MAX_PERFORMANCE_FEE_BPS = 2_500n;

/**
 * Fee-capable vaults by chain. Empty until a fee-capable vault is deployed and
 * published. `vault` ties the entry to the vault the card shows, and `safe` is
 * the expected fee recipient (the VeriYield Safe). The recipient is labeled
 * "VeriYield Safe" only when it matches a configured safe.
 */
export const FEE_CAPABLE_VAULTS = {
  // 8453: { vault: "0x…", strategy: "0x…", safe: "0x…" },
};

/** The live v1 Base Sepolia vault and strategy. The v1 vault has no performance fee. */
export const TESTNET_V1_VAULT = "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2";
export const TESTNET_V1_STRATEGY = "0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd";

function sameAddress(a, b) {
  return isConfiguredAddress(a) && isConfiguredAddress(b) && a.toLowerCase() === b.toLowerCase();
}

export function feeCapableVaultForChain(chainId, table = FEE_CAPABLE_VAULTS) {
  const entry = chainId != null ? table[Number(chainId)] : null;
  if (!entry || !isConfiguredAddress(entry.strategy) || !isConfiguredAddress(entry.vault)) return null;
  return {
    vault: entry.vault,
    strategy: entry.strategy,
    safe: isConfiguredAddress(entry.safe) ? entry.safe : null,
  };
}

/**
 * What the fee line on the vault card should do for the vault the card shows.
 * - "testnet": the known v1 vault and its v1 strategy, which have no fee.
 * - "live": the shown vault is registered in FEE_CAPABLE_VAULTS; read its fee.
 * - "none": any other vault, or no vault. Show no fee line rather than a
 *   confident 0%.
 */
export function feeLinePlan(gate = readTestnetVaultDeployment(), chainId = 84532, table = FEE_CAPABLE_VAULTS) {
  if (!gate?.enabled || !isConfiguredAddress(gate.vault)) return { kind: "none" };
  const capable = feeCapableVaultForChain(chainId, table);
  if (capable && sameAddress(capable.vault, gate.vault)) {
    if (isConfiguredAddress(gate.strategy) && !sameAddress(capable.strategy, gate.strategy)) return { kind: "none" };
    return { kind: "live", strategy: capable.strategy, safe: capable.safe };
  }
  if (sameAddress(gate.vault, TESTNET_V1_VAULT) && sameAddress(gate.strategy, TESTNET_V1_STRATEGY)) {
    return { kind: "testnet" };
  }
  return { kind: "none" };
}

export const feeStrategyAbi = [
  { type: "function", name: "performanceFee", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "performanceFeeRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToAssets", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
];

function feePercent(bps) {
  const value = typeof bps === "number" ? BigInt(bps) : bps;
  if (typeof value !== "bigint" || value < 0n || value > MAX_PERFORMANCE_FEE_BPS) return null;
  const whole = value / 100n;
  const rest = value % 100n;
  if (rest === 0n) return whole.toString() + "%";
  const fraction = rest.toString().padStart(2, "0").replace(/0$/, "");
  return whole.toString() + "." + fraction + "%";
}

/**
 * "Fees: 8% of profit (max 25%) · goes to VeriYield Safe · accrued X USDC · fee changes take 72 hours".
 * The percent, recipient, and accrued amount come from chain reads.
 */
export function formatFeeLine({ pending = false, feeBps, recipient, accruedAssets, safe = null } = {}) {
  if (pending) return FEE_LOADING_LINE;
  const percent = feePercent(feeBps);
  if (!percent || !isConfiguredAddress(recipient)) return FEE_UNAVAILABLE_LINE;
  // Only a recipient that matches the configured Safe is called the VeriYield Safe.
  const goesTo = sameAddress(safe, recipient)
    ? "goes to VeriYield Safe"
    : "goes to the fee recipient " + recipient.slice(0, 6) + "…" + recipient.slice(-4);
  const accrued = typeof accruedAssets === "bigint" && accruedAssets >= 0n
    ? "accrued " + formatUsdcCap(accruedAssets)
    : "accrued Unavailable";
  return "Fees: " + percent + " of profit (max 25%) · " + goesTo + " · " + accrued + " · fee changes take 72 hours";
}

async function readAt(client, strategy, functionName, args, blockNumber) {
  const at = typeof blockNumber === "bigint" ? { blockNumber } : {};
  return client.readContract({ address: strategy, abi: feeStrategyAbi, functionName, ...(args ? { args } : {}), ...at });
}

/**
 * Reads performanceFee, performanceFeeRecipient, and the recipient's strategy
 * shares converted to USDC, all at one block.
 *
 * "accrued" is the recipient's current strategy share balance converted to
 * USDC, not a cumulative history: it drops if the recipient withdraws, and it
 * includes any non-fee shares that address holds. Yearn can also take up to
 * 50% of the performance fee (docs/audit/KNOWN_ISSUES.md, Fee-1); the
 * depositor's total fee is unchanged.
 *
 * Returns { line, transportFailed }. If the block number cannot be read, no
 * unpinned reads are made: transportFailed is true so the caller tries the
 * next RPC. A failed fee or recipient read shows Unavailable.
 */
export async function readFeeLineResult(client, { strategy, safe = null } = {}) {
  if (!client || !isConfiguredAddress(strategy)) return { line: FEE_UNAVAILABLE_LINE, transportFailed: false };
  let blockNumber = null;
  if (typeof client.getBlockNumber === "function") {
    try {
      const block = await client.getBlockNumber();
      if (typeof block === "bigint") blockNumber = block;
    } catch {
      blockNumber = null;
    }
    if (blockNumber == null) return { line: FEE_UNAVAILABLE_LINE, transportFailed: true };
  }
  let feeBps;
  let recipient;
  try {
    [feeBps, recipient] = await Promise.all([
      readAt(client, strategy, "performanceFee", null, blockNumber),
      readAt(client, strategy, "performanceFeeRecipient", null, blockNumber),
    ]);
  } catch (error) {
    return { line: FEE_UNAVAILABLE_LINE, transportFailed: isTransportFailure(error) };
  }
  let accruedAssets = null;
  let transportFailed = false;
  if (isConfiguredAddress(recipient)) {
    try {
      const shares = await readAt(client, strategy, "balanceOf", [recipient], blockNumber);
      if (typeof shares === "bigint") {
        accruedAssets = shares === 0n ? 0n : await readAt(client, strategy, "convertToAssets", [shares], blockNumber);
      }
    } catch (error) {
      accruedAssets = null;
      transportFailed = isTransportFailure(error);
    }
  }
  return { line: formatFeeLine({ feeBps, recipient, accruedAssets, safe }), transportFailed };
}

export async function readFeeLine(client, options = {}) {
  const result = await readFeeLineResult(client, options);
  return result.line;
}

/**
 * Reads the fee line from the clients in fallback order. The next client is
 * tried only after a transport failure; a revert shows Unavailable.
 */
export async function readFeeLineWithFallback(clients, options = {}) {
  let line = FEE_UNAVAILABLE_LINE;
  for (const client of clients || []) {
    const result = await readFeeLineResult(client, options);
    line = result.line;
    if (!result.transportFailed) break;
  }
  return line;
}
