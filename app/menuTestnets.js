/**
 * Testnets added to the RainbowKit network menu from contracts/deployments/index.json.
 *
 * The index is imported at build time (no client fetch). A new testnet is
 * appended after Base Sepolia only when its index row says the stack is live:
 * type "evm", status "deployed" or "live", a real vault address, not retired,
 * and not opted out. The existing menu entries and their order never change.
 */

// Fixed, deterministic order for newly listed testnets, after Base Sepolia.
export const MENU_TESTNET_ORDER = Object.freeze([
  11155111, // Ethereum Sepolia
  421614, // Arbitrum Sepolia
  11155420, // OP Sepolia
  43113, // Avalanche Fuji
  80002, // Polygon Amoy
]);

// App-side opt-out: chain IDs listed here never join the menu, even when live.
// Use this when a live testnet is not needed for testing. A row in index.json
// with "menu": false does the same.
export const MENU_OPT_OUT_CHAIN_IDS = Object.freeze([]);

const LIVE_STATUSES = new Set(["deployed", "live"]);
const ZERO_ADDRESS = /^0x0{40}$/i;
const ETH_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function rowsOf(index) {
  if (Array.isArray(index)) return index;
  if (index && Array.isArray(index.chains)) return index.chains;
  return [];
}

function chainIdOf(row) {
  const raw = row?.chainId;
  if (typeof raw === "number") return Number.isSafeInteger(raw) ? raw : null;
  if (typeof raw === "string" && /^[0-9]+$/.test(raw.trim())) return Number(raw.trim());
  return null;
}

function statusOf(row) {
  return typeof row?.status === "string" ? row.status.trim().toLowerCase() : "";
}

function isAddress(value) {
  return typeof value === "string" && ETH_ADDRESS.test(value.trim()) && !ZERO_ADDRESS.test(value.trim());
}

/** Vault address on the row itself, or inside an addresses object. */
export function rowVaultAddress(row) {
  if (!row || typeof row !== "object") return null;
  if (isAddress(row.vault)) return row.vault.trim();
  const nested = row.addresses && typeof row.addresses === "object" ? row.addresses.vault : null;
  return isAddress(nested) ? nested.trim() : null;
}

function httpsUrls(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const value of list) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    try {
      const u = new URL(trimmed);
      // Only plain public https URLs are sent to the browser.
      if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) continue;
    } catch {
      continue;
    }
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/**
 * Rows that qualify a chain for the menu. Returns [{ chainId, rpcUrls }] in
 * MENU_TESTNET_ORDER. A chain is dropped when any of its rows is opted out
 * with "menu": false, or when its id is in optOutChainIds.
 */
export function selectMenuTestnets(index, { optOutChainIds = MENU_OPT_OUT_CHAIN_IDS } = {}) {
  const rows = rowsOf(index);
  const optedOut = new Set((optOutChainIds || []).map(Number));
  for (const row of rows) {
    if (row && row.menu === false) {
      const id = chainIdOf(row);
      if (id != null) optedOut.add(id);
    }
  }
  const selected = [];
  for (const chainId of MENU_TESTNET_ORDER) {
    if (optedOut.has(chainId)) continue;
    const candidates = rows.filter((row) => row && typeof row === "object" && chainIdOf(row) === chainId);
    const live = candidates.find((row) => (
      typeof row.type === "string"
      && row.type.trim().toLowerCase() === "evm"
      && LIVE_STATUSES.has(statusOf(row))
      && row.retired !== true
      && rowVaultAddress(row) != null
    ));
    if (!live) continue;
    selected.push({ chainId, rpcUrls: httpsUrls(live.rpcUrls) });
  }
  return selected;
}
