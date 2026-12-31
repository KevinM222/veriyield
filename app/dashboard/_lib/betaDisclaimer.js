export const BETA_BANNER_TEXT = "Beta: use at your own risk";
export const BETA_ACK_TEXT = "I understand VeriYield is in beta and I may lose funds.";
export const BETA_ACK_REASON = "Acknowledge the beta disclaimer before depositing.";
export const BETA_ACK_STORAGE_PREFIX = "veriyield.betaAck.";

// Base Sepolia, Arbitrum Sepolia, OP Sepolia, Ethereum Sepolia, Avalanche Fuji, Polygon Amoy.
const TESTNET_CHAIN_IDS = new Set([84532, 421614, 11155420, 11155111, 43113, 80002]);

/** Unset, empty, "auto", and unrecognized values all mean auto. */
export function parseBetaDisclaimerFlag(value) {
  if (value == null) return "auto";
  const text = String(value).trim().toLowerCase();
  if (text === "" || text === "auto") return "auto";
  if (text === "on" || text === "off") return text;
  return "auto";
}

export function readBetaDisclaimerFlag(envValue = process.env.NEXT_PUBLIC_BETA_DISCLAIMER) {
  return parseBetaDisclaimerFlag(envValue);
}

function validChainId(value) {
  const id = typeof value === "number"
    ? value
    : typeof value === "string" && /^[0-9]+$/.test(value)
      ? Number(value)
      : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function isTestnetChainId(chainId) {
  const id = validChainId(chainId);
  return id != null && TESTNET_CHAIN_IDS.has(id);
}

/** Chain whose acknowledgement applies to the vault deposit panel. */
export function betaDepositChainId({ chainId = null, connected = false, vaultChainId = null } = {}) {
  const vault = validChainId(vaultChainId);
  const wallet = connected ? validChainId(chainId) : null;
  // A mainnet vault always uses its own chain, even if the wallet is elsewhere.
  if (vault != null && !isTestnetChainId(vault)) return vault;
  // A connected wallet without a loaded chain is unknown and still needs the acknowledgement.
  if (connected) return wallet;
  return vault;
}

/**
 * Whether the beta disclaimer applies.
 * auto: on for mainnet, unknown chains, and when no wallet is connected; off on testnets.
 * on: everywhere. off: nowhere.
 */
export function betaDisclaimerApplies({
  flag = "auto",
  chainId = null,
  connected = false,
  surface = "dashboard",
} = {}) {
  const mode = parseBetaDisclaimerFlag(flag);
  if (mode === "off") return false;
  if (mode === "on") return true;
  if (surface === "solana") return true;
  if (!connected) return true;
  if (isTestnetChainId(chainId)) return false;
  return true;
}

export function betaAckStorageKey(address, chainId) {
  if (typeof address !== "string") return null;
  const normalized = address.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(normalized)) return null;
  if (chainId == null || !/^\d+$/.test(String(chainId)) || Number(chainId) <= 0) return null;
  return BETA_ACK_STORAGE_PREFIX + normalized + ":" + String(Number(chainId));
}

export function readBetaAck(address, storage, chainId) {
  const key = betaAckStorageKey(address, chainId);
  if (!key || !storage) return false;
  try {
    return storage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function writeBetaAck(address, storage, acknowledged, chainId) {
  const key = betaAckStorageKey(address, chainId);
  if (!key || !storage) return false;
  try {
    if (acknowledged) storage.setItem(key, "1");
    else storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** UI-only deposit gate. Withdraw is never blocked by the acknowledgement. */
export function depositBlockedByBetaAck({ applies, acknowledged }) {
  return Boolean(applies) && !acknowledged;
}
