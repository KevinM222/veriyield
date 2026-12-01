/**
 * Vault and OracleDepositHook addresses, filled only after the Vault bot
 * publishes a deployment on Base or Base Sepolia. Leave entries null so
 * the dashboard never calls an undeployed address.
 */

const ZERO = /^0x0{40}$/i;

export const VAULT_DEPLOYMENTS = {
  8453: {
    chainName: "Base",
    vault: null,
    oracleDepositHook: null,
  },
  84532: {
    chainName: "Base Sepolia",
    vault: null,
    oracleDepositHook: null,
  },
};

export function isConfiguredAddress(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) && !ZERO.test(value);
}

/**
 * @returns {{
 *   status: 'not_deployed' | 'configured' | 'none',
 *   label: string,
 *   config: object | null,
 *   hookAddress: string | null,
 *   vaultAddress: string | null,
 * }}
 */
export function vaultStatusForChain(chainId) {
  const config = chainId != null ? VAULT_DEPLOYMENTS[chainId] || null : null;
  if (!config) {
    return {
      status: "none",
      label: "No vault planned on this network",
      config: null,
      hookAddress: null,
      vaultAddress: null,
    };
  }
  const hookAddress = isConfiguredAddress(config.oracleDepositHook) ? config.oracleDepositHook : null;
  const vaultAddress = isConfiguredAddress(config.vault) ? config.vault : null;
  if (!hookAddress && !vaultAddress) {
    return {
      status: "not_deployed",
      label: "Not deployed",
      config,
      hookAddress: null,
      vaultAddress: null,
    };
  }
  return {
    status: "configured",
    label: "Deployed",
    config,
    hookAddress,
    vaultAddress,
  };
}

export const oracleDepositHookAbi = [
  { type: "function", name: "cap", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "pausedUntil", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "launchUnpaused", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "VAULT", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    type: "function",
    name: "available_deposit_limit",
    stateMutability: "view",
    inputs: [{ name: "receiver", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
];
