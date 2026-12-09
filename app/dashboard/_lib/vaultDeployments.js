/**
 * Vault and OracleDepositHook addresses. Base stays unpublished.
 * Base Sepolia comes only from contracts/deployments/base-sepolia.json.
 * That file is a dry-run until `broadcast` is true, and a dry-run address
 * is never called.
 */

import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";

const ZERO = /^0x0{40}$/i;

export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const TESTNET_VAULT_NOT_DEPLOYED = "Testnet vault not deployed yet";

export function isConfiguredAddress(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) && !ZERO.test(value);
}

/**
 * Enable Base Sepolia vault actions only for a real broadcast whose
 * vault and USDC addresses are present. Anything else stays inactive,
 * including the committed dry-run manifest.
 */
export function readTestnetVaultDeployment(manifest = baseSepoliaManifest) {
  const inactive = {
    enabled: false,
    label: TESTNET_VAULT_NOT_DEPLOYED,
    chainId: BASE_SEPOLIA_CHAIN_ID,
    vault: null,
    usdc: null,
    hook: null,
    strategy: null,
    reporter: null,
    allocator: null,
    allocatorGuard: null,
    broadcast: false,
  };
  if (!manifest || typeof manifest !== "object") return inactive;
  const broadcast = manifest.broadcast === true;
  const chainId = Number(manifest.chainId);
  const vault = isConfiguredAddress(manifest.vault) ? manifest.vault : null;
  const usdc = isConfiguredAddress(manifest.usdc) ? manifest.usdc : null;
  const hook = isConfiguredAddress(manifest.hook) ? manifest.hook : null;
  const strategy = isConfiguredAddress(manifest.strategy) ? manifest.strategy : null;
  const reporter = isConfiguredAddress(manifest.reporter) ? manifest.reporter : null;
  const allocator = isConfiguredAddress(manifest.allocator) ? manifest.allocator : null;
  const allocatorGuard = isConfiguredAddress(manifest.allocatorGuard) ? manifest.allocatorGuard : null;
  if (
    !broadcast
    || manifest.kind !== "base-sepolia-testnet"
    || chainId !== BASE_SEPOLIA_CHAIN_ID
    || !vault
    || !usdc
  ) {
    return { ...inactive, broadcast };
  }
  return {
    enabled: true,
    label: "Base Sepolia testnet vault",
    chainId: BASE_SEPOLIA_CHAIN_ID,
    vault,
    usdc,
    hook,
    strategy,
    reporter,
    allocator,
    allocatorGuard,
    broadcast: true,
  };
}

const publishedTestnet = readTestnetVaultDeployment();

export const VAULT_DEPLOYMENTS = {
  8453: {
    chainName: "Base",
    vault: null,
    oracleDepositHook: null,
  },
  84532: {
    chainName: "Base Sepolia",
    vault: publishedTestnet.enabled ? publishedTestnet.vault : null,
    oracleDepositHook: publishedTestnet.enabled ? publishedTestnet.hook : null,
  },
};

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
