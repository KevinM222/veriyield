import { normalizeAmount } from "./statusCopy";
import { BASE_SEPOLIA_CHAIN_ID } from "./vaultDeployments";

export const ROBINHOOD_CHAIN_ID = 4663;

export const NO_VAULT_ON_NETWORK = "No vault is deployed on this network.";

export const SEPOLIA_PANEL_ACTION = "Use the Testnet vault panel for a Base Sepolia deposit or withdraw.";

/**
 * Where the bottom deposit and withdraw controls go.
 * vault-panel scrolls to the live Base Sepolia panel and does not send a transaction.
 * simulated is the local preview on a chain that has no vault.
 * blocked is an unsupported network.
 */
export function networkActionMode(chainId, networkSupported) {
  if (Number(chainId) === BASE_SEPOLIA_CHAIN_ID) return "vault-panel";
  if (networkSupported) return "simulated";
  return "blocked";
}

export function simulatedModalTitle(kind) {
  const verb = kind === "withdraw" ? "Withdraw" : "Deposit";
  return `${verb} on this network (no vault is deployed here)`;
}

export function simulatedActionCopy(kind, amount, asset) {
  const label = kind === "deposit" ? "deposit" : "withdrawal";
  const normalized = normalizeAmount(amount);
  return `Simulated ${label} of ${normalized} ${asset}. No transaction was sent. ${NO_VAULT_ON_NETWORK}`;
}

/**
 * The hardcoded ~8.4% target is not a measured rate.
 * The figure on screen is the variable Aave V3 USDC supply rate when that read is live.
 */
export function aaveRateDetail(status) {
  if (status !== "live") return "";
  return " · variable · sourced from Aave, not Chainlink, not vault earnings";
}

export function showsHardcodedTargetApy() {
  return false;
}
