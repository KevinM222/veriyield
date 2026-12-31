import * as viemChains from "viem/chains";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const CHAIN_STATUS_SCHEMA = "veriyield.chain-status/v1";
export const INDEX_REL_PATH = "contracts/deployments/index.json";
export const FALLBACK_SEPOLIA_REL_PATH = "contracts/deployments/base-sepolia.json";

export const TTL_MS = 60_000;
export const RUN_TIMEOUT_MS = 12_000;
export const STALE_GRACE_MS = 300_000;

const ZERO_ADDRESS = /^0x0{40}$/i;
const ETH_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
// totalAssets() selector = 0x01e1d114
const TOTAL_ASSETS_SELECTOR = "0x01e1d114";

const DEFAULT_PUBLIC_RPCS = Object.freeze({
  84532: Object.freeze([
    "https://sepolia.base.org",
    "https://base-sepolia-rpc.publicnode.com",
  ]),
});

const DEFAULT_EXPLORERS = Object.freeze({
  84532: "https://sepolia.basescan.org",
});

export const NO_STORE_HEADERS = Object.freeze({
  "cache-control": "no-store, max-age=0",
  "cdn-cache-control": "no-store",
  "vercel-cdn-cache-control": "no-store",
});

export function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

export function methodNotAllowed() {
  return jsonResponse(
    405,
    {
      ok: false,
      schema: CHAIN_STATUS_SCHEMA,
      error: "method_not_allowed",
      message: "Read-only: only GET (and HEAD) is supported.",
    },
    { allow: "GET, HEAD, OPTIONS" },
  );
}

export function isValidAddress(value) {
  return typeof value === "string" && ETH_ADDRESS.test(value) && !ZERO_ADDRESS.test(value);
}

export function sanitizeHttpsUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function normalizeStatus(raw) {
  if (typeof raw !== "string") return "unknown";
  const lower = raw.trim().toLowerCase();
  // "legacy" is an older deployed stack. It must never be treated as planned.
  if (lower === "deployed" || lower === "planned" || lower === "retired" || lower === "legacy") return lower;
  return "unknown";
}

const KNOWN_CHAINS = Object.values(viemChains).filter((chain) => chain && Number.isInteger(chain.id));

/** Yearn coverage counts only on a known mainnet. Testnets never use Yearn. */
export function isMainnetChainId(chainId) {
  const id = Number(chainId);
  if (!Number.isInteger(id)) return false;
  const chain = KNOWN_CHAINS.find((item) => item.id === id);
  if (!chain) return false;
  return chain.testnet !== true;
}

function displayChainName(name) {
  if (typeof name !== "string" || !name.trim()) return name;
  const trimmed = name.trim();
  if (/\s/.test(trimmed)) return trimmed;
  if (!trimmed.includes("-") && trimmed !== trimmed.toLowerCase()) return trimmed;
  return trimmed.split("-").filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function normalizeCoverage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mode = typeof raw.mode === "string" ? raw.mode.trim().toLowerCase() : null;
  return {
    mode,
    aave: raw.aave === true,
    uniswap: raw.uniswap === true,
    feeds: raw.feeds === true,
    yearn: raw.yearn === true,
    notes: typeof raw.notes === "string" ? raw.notes.trim() : "",
  };
}

function firstNoteClause(notes) {
  if (!notes) return "";
  const sentence = notes.split(/[.!]/)[0].trim();
  return sentence.replace(/,\s*so\b.*$/i, "").trim();
}

/**
 * Secondary coverage badge. The status label stays separate.
 * coverage "live" has no badge. Solana placeholder coverage is ignored by the caller.
 */
export function coverageBadgeFor(coverage, chainId) {
  if (!coverage || !coverage.mode || coverage.mode === "live") return null;
  if (coverage.mode === "fork-only") return "Fork test only";
  if (coverage.mode !== "partial") return null;
  const missing = [];
  if (coverage.aave === false) missing.push("Aave");
  if (coverage.uniswap === false) missing.push("Uniswap");
  if (coverage.feeds === false) missing.push("Chainlink feeds");
  if (isMainnetChainId(chainId) && coverage.yearn === false) missing.push("Yearn");
  if (missing.length > 0) return "Partial: no " + missing.join(", no ");
  const clause = firstNoteClause(coverage.notes);
  return clause ? "Partial: " + clause : "Partial";
}

function resolveManifestPath(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim().replace(/^\/+/, "");
  if (!trimmed || trimmed.includes("..")) return null;
  if (trimmed.startsWith("contracts/")) return trimmed;
  return "contracts/" + trimmed;
}

function normalizeType(raw) {
  if (typeof raw === "string" && raw.trim().toLowerCase() === "svm") return "svm";
  return "evm";
}

function normalizeRpcUrls(raw, chainId) {
  const fromEntry = Array.isArray(raw)
    ? raw.map((url) => sanitizeHttpsUrl(url)).filter(Boolean)
    : [];
  if (fromEntry.length > 0) return fromEntry;
  const fallback = DEFAULT_PUBLIC_RPCS[Number(chainId)];
  return fallback ? [...fallback] : [];
}

function normalizeIndexEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const type = normalizeType(raw.type);
  const rawChainId = raw.chainId;
  const chainId = type === "svm"
    ? (typeof rawChainId === "string" && rawChainId.trim() ? rawChainId.trim() : "solana")
    : (Number.isInteger(Number(rawChainId)) && Number(rawChainId) > 0 ? Number(rawChainId) : null);
  if (chainId === null) return null;

  const rawName = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : `Chain ${chainId}`;
  const name = displayChainName(rawName);
  const version = typeof raw.version === "string" && raw.version.trim() ? raw.version.trim() : null;
  const status = normalizeStatus(raw.status);
  const explorer = sanitizeHttpsUrl(raw.explorerBaseUrl ?? raw.explorer ?? raw.explorerUrl)
    ?? (type === "evm" ? DEFAULT_EXPLORERS[Number(chainId)] ?? null : null);
  const blockRaw = raw.deployBlock ?? raw.deploymentBlock;
  const deploymentBlock = blockRaw != null && /^\d+$/.test(String(blockRaw)) && String(blockRaw) !== "0"
    ? String(blockRaw)
    : null;
  const coverage = type === "svm" ? null : normalizeCoverage(raw.coverage);

  return {
    type,
    chainId,
    name,
    version,
    status,
    vault: type === "evm" ? (isValidAddress(raw.vault) ? raw.vault : null) : (typeof raw.vault === "string" && raw.vault.trim() ? raw.vault.trim() : null),
    guard: isValidAddress(raw.guard ?? raw.allocatorGuard) ? (raw.guard ?? raw.allocatorGuard) : null,
    strategy: isValidAddress(raw.strategy) ? raw.strategy : null,
    keeper: isValidAddress(raw.keeper) ? raw.keeper : null,
    usdc: type === "evm" ? (isValidAddress(raw.usdc) ? raw.usdc : null) : (typeof raw.usdc === "string" && raw.usdc.trim() ? raw.usdc.trim() : null),
    deploymentBlock,
    explorer,
    manifestPath: resolveManifestPath(raw.manifestPath),
    abiVersion: typeof raw.abiVersion === "string" && raw.abiVersion.trim() ? raw.abiVersion.trim() : null,
    rpcUrls: type === "evm" ? normalizeRpcUrls(raw.rpcUrls, chainId) : [],
    coverage,
    forkOnly: raw.forkOnly === true,
  };
}

function normalizeLegacySepolia(raw) {
  if (!raw || typeof raw !== "object") return [];
  const chainId = Number(raw.chainId);
  if (chainId !== 84532) return [];
  const vault = isValidAddress(raw.vault) ? raw.vault : null;
  const usdc = isValidAddress(raw.usdc) ? raw.usdc : null;
  const deployed = raw.broadcast === true && raw.kind === "base-sepolia-testnet" && Boolean(vault) && Boolean(usdc);
  return [
    {
      type: "evm",
      chainId: 84532,
      name: "Base Sepolia",
      version: "v1",
      status: deployed ? "deployed" : "planned",
      vault,
      guard: isValidAddress(raw.allocatorGuard) ? raw.allocatorGuard : null,
      strategy: isValidAddress(raw.strategy) ? raw.strategy : null,
      keeper: isValidAddress(raw.keeper) ? raw.keeper : null,
      usdc,
      deploymentBlock: null,
      explorer: DEFAULT_EXPLORERS[84532],
      manifestPath: FALLBACK_SEPOLIA_REL_PATH,
      abiVersion: "v1",
      rpcUrls: [...DEFAULT_PUBLIC_RPCS[84532]],
    },
  ];
}

/**
 * Load contracts/deployments/index.json if present; otherwise fall back to
 * contracts/deployments/base-sepolia.json. Pure with injected fs helpers for tests.
 */
export function loadChainRegistry({
  cwd = process.cwd(),
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, "utf8"),
} = {}) {
  const indexPath = join(cwd, INDEX_REL_PATH);
  if (exists(indexPath)) {
    try {
      const parsed = JSON.parse(readText(indexPath));
      const rawList = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.chains)
          ? parsed.chains
          : Array.isArray(parsed?.deployments)
            ? parsed.deployments
            : [];
      const entries = rawList.map(normalizeIndexEntry).filter(Boolean);
      return { source: "index", entries };
    } catch {
      return { source: "index-error", entries: [] };
    }
  }

  const sepoliaPath = join(cwd, FALLBACK_SEPOLIA_REL_PATH);
  if (exists(sepoliaPath)) {
    try {
      const parsed = JSON.parse(readText(sepoliaPath));
      return { source: "fallback-base-sepolia", entries: normalizeLegacySepolia(parsed) };
    } catch {
      return { source: "fallback-error", entries: [] };
    }
  }

  return { source: "none", entries: [] };
}

async function rpcRequest(url, method, params, { fetchImpl = fetch, timeoutMs = 4500 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const json = await response.json();
    if (!json || json.error || typeof json.result !== "string") return null;
    return json.result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verify an EVM deployment is live on-chain: bytecode exists at vault AND
 * vault.totalAssets() returns a 32-byte word. Tries each public RPC in order.
 */
export async function probeEvmVault(entry, { fetchImpl = fetch, timeoutMs = 4500 } = {}) {
  if (!entry || entry.type !== "evm" || !isValidAddress(entry.vault)) {
    return { ok: false, reason: "missing_vault" };
  }
  const urls = Array.isArray(entry.rpcUrls) ? entry.rpcUrls : [];
  if (urls.length === 0) return { ok: false, reason: "no_rpc" };

  for (const url of urls) {
    const [code, assetsHex] = await Promise.all([
      rpcRequest(url, "eth_getCode", [entry.vault, "latest"], { fetchImpl, timeoutMs }),
      rpcRequest(url, "eth_call", [{ to: entry.vault, data: TOTAL_ASSETS_SELECTOR }, "latest"], { fetchImpl, timeoutMs }),
    ]);
    if (
      typeof code === "string"
      && code.startsWith("0x")
      && code.length > 2
      && typeof assetsHex === "string"
      && /^0x[0-9a-fA-F]{64}$/.test(assetsHex)
    ) {
      return { ok: true, reason: "verified" };
    }
  }
  return { ok: false, reason: "read_failed" };
}

/**
 * Derive honest display status for one registry entry.
 * A chain shows Live ONLY when manifest status is "deployed" AND a live read succeeds.
 */
export async function resolveChainEntry(entry, { probeEvm = probeEvmVault } = {}) {
  const base = {
    type: entry.type,
    chainId: entry.chainId,
    name: entry.name,
    version: entry.version,
    manifestStatus: entry.status,
    vault: entry.vault,
    guard: entry.guard,
    strategy: entry.strategy,
    keeper: entry.keeper,
    usdc: entry.usdc,
    deploymentBlock: entry.deploymentBlock,
    explorer: entry.explorer,
    abiVersion: entry.abiVersion,
    manifestPath: entry.manifestPath ?? null,
    coverage: entry.type === "svm" ? null : (entry.coverage ?? null),
    coverageBadge: entry.type === "svm" ? null : coverageBadgeFor(entry.coverage, entry.chainId),
    rpcUrls: entry.rpcUrls ?? [],
  };

  // Solana rows are owned by the Solana bot. Check type before status so a
  // planned placeholder is not labeled Coming soon, and ignore its coverage.
  if (entry.type === "svm") {
    return { ...base, displayStatus: "solana_separate", label: "Solana dashboard", liveReadOk: false, coverageBadge: null };
  }
  if (entry.status === "retired") {
    return { ...base, displayStatus: "retired", label: "Retired", liveReadOk: false };
  }
  if (entry.status === "planned") {
    return { ...base, displayStatus: "coming_soon", label: "Coming soon", liveReadOk: false };
  }
  if (entry.status !== "deployed" && entry.status !== "legacy") {
    return { ...base, displayStatus: "unavailable", label: "Unavailable", liveReadOk: false };
  }
  // deployed, or legacy: Live only when the live read succeeds, and never when coverage is fork-only.
  const probe = await probeEvm(entry);
  const forkOnly = entry.coverage?.mode === "fork-only" || entry.forkOnly === true;
  if (probe?.ok === true && !forkOnly) {
    return { ...base, displayStatus: "live", label: "Live", liveReadOk: true };
  }
  if (probe?.ok === true && forkOnly) {
    // Primary label is capped so a fork-only row is never Live. Drop the same secondary badge.
    return { ...base, displayStatus: "fork_only", label: "Fork test only", liveReadOk: true, coverageBadge: null };
  }
  return { ...base, displayStatus: "unavailable", label: "Unavailable", liveReadOk: false };
}

export function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldChainStatus) root.__veriyieldChainStatus = { cache: null, flight: null };
  return root.__veriyieldChainStatus;
}

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export async function buildChainStatusPayload({
  cwd = process.cwd(),
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, "utf8"),
  probeEvm = probeEvmVault,
  now = Date.now,
} = {}) {
  const registry = loadChainRegistry({ cwd, exists, readText });
  const chains = await Promise.all(
    registry.entries.map((entry) => resolveChainEntry(entry, { probeEvm })),
  );
  return {
    ok: true,
    schema: CHAIN_STATUS_SCHEMA,
    source: registry.source,
    updatedAt: new Date(now()).toISOString(),
    stale: false,
    chains,
  };
}

export async function chainStatusGet(
  url,
  {
    cwd = process.cwd(),
    exists = existsSync,
    readText = (filePath) => readFileSync(filePath, "utf8"),
    probeEvm = probeEvmVault,
    now = Date.now,
    state = sharedState(),
    timeoutMs = RUN_TIMEOUT_MS,
  } = {},
) {
  if ([...new URL(url).searchParams.keys()].length > 0) {
    return jsonResponse(400, {
      ok: false,
      schema: CHAIN_STATUS_SCHEMA,
      error: "bad_request",
      message: "This endpoint takes no query parameters.",
    });
  }
  const nowMs = now();
  if (state.cache && state.cache.expires > nowMs) {
    return jsonResponse(200, { ...state.cache.payload, stale: false });
  }
  try {
    if (!state.flight) {
      state.flight = withTimeout(
        buildChainStatusPayload({ cwd, exists, readText, probeEvm, now }),
        timeoutMs,
      ).finally(() => {
        state.flight = null;
      });
    }
    const payload = await state.flight;
    state.cache = { expires: nowMs + TTL_MS, payload };
    return jsonResponse(200, payload);
  } catch {
    if (state.cache && nowMs - state.cache.expires < STALE_GRACE_MS) {
      return jsonResponse(200, { ...state.cache.payload, stale: true });
    }
    return jsonResponse(503, {
      ok: false,
      schema: CHAIN_STATUS_SCHEMA,
      error: "unavailable",
    });
  }
}
