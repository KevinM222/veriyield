
export const ROBINHOOD_CHAIN_ID = 4663;

export const NO_VAULT_ON_NETWORK = "No vault is deployed on this network.";

export const SEPOLIA_PANEL_ACTION = "Use the Testnet vault panel for a Base Sepolia deposit or withdraw.";

export function simulatedModalTitle(kind) {
  const verb = kind === "withdraw" ? "Withdraw" : "Deposit";
  return `${verb} on this network (no vault is deployed here)`;
}

/**
 * The hardcoded ~8.4% target is not a measured rate.
 * The figure on screen is the variable Aave V3 USDC supply rate when that read is live.
 */
export function aaveRateDetail(status) {
  if (status !== "live") return "";
  return " · variable · from Aave";
}

export function showsHardcodedTargetApy() {
  return false;
}
