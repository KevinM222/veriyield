import { formatUsdcCap } from "./positionReadout";
import { isConfiguredAddress, readTestnetVaultDeployment } from "./vaultDeployments";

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
 * published; while empty, no fee read is made and the card shows the testnet line.
 * `safe` is the expected fee recipient (the VeriYield Safe). When it is set, a
 * recipient that differs is not described as the VeriYield Safe.
 */
export const FEE_CAPABLE_VAULTS = {
  // 8453: { strategy: "0x…", safe: "0x…" },
};

export function feeCapableVaultForChain(chainId, table = FEE_CAPABLE_VAULTS) {
  const entry = chainId != null ? table[Number(chainId)] : null;
  if (!entry || !isConfiguredAddress(entry.strategy)) return null;
  return { strategy: entry.strategy, safe: isConfiguredAddress(entry.safe) ? entry.safe : null };
}

/** The live v1 Base Sepolia strategy, which has no performance fee. */
export function testnetV1Strategy(gate = readTestnetVaultDeployment()) {
  return gate?.enabled && isConfiguredAddress(gate.strategy) ? gate.strategy : null;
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
  const goesTo = safe && safe.toLowerCase() !== recipient.toLowerCase()
    ? "goes to the fee recipient " + recipient.slice(0, 6) + "…" + recipient.slice(-4)
    : "goes to VeriYield Safe";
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
 * shares converted to USDC (the fee shares minted to the Safe so far), all at
 * one block when the client can report it. Any failed read shows Unavailable.
 */
export async function readFeeLine(client, { strategy, safe = null } = {}) {
  if (!client || !isConfiguredAddress(strategy)) return FEE_UNAVAILABLE_LINE;
  try {
    let blockNumber = null;
    if (typeof client.getBlockNumber === "function") {
      try {
        const block = await client.getBlockNumber();
        blockNumber = typeof block === "bigint" ? block : null;
      } catch {
        blockNumber = null;
      }
    }
    const [feeBps, recipient] = await Promise.all([
      readAt(client, strategy, "performanceFee", null, blockNumber),
      readAt(client, strategy, "performanceFeeRecipient", null, blockNumber),
    ]);
    let accruedAssets = null;
    if (isConfiguredAddress(recipient)) {
      try {
        const shares = await readAt(client, strategy, "balanceOf", [recipient], blockNumber);
        if (typeof shares === "bigint") {
          accruedAssets = shares === 0n ? 0n : await readAt(client, strategy, "convertToAssets", [shares], blockNumber);
        }
      } catch {
        accruedAssets = null;
      }
    }
    return formatFeeLine({ feeBps, recipient, accruedAssets, safe });
  } catch {
    return FEE_UNAVAILABLE_LINE;
  }
}
