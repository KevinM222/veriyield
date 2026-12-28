import { createPublicClient, http } from "viem";
import { baseSepolia } from "viem/chains";
import { formatGuardrailRows } from "./vaultLimits";
import { isConfiguredAddress, readTestnetVaultDeployment } from "./vaultDeployments";

/**
 * Read-only Base Sepolia RPCs for the Guardrails card. It does not use the
 * wallet or the selected network, so the card can show the live v1 testnet
 * guardrails on every network. sepolia.base.org is tried first; the publicnode
 * endpoint is the fallback when it fails. Each refresh reads its whole snapshot
 * from one endpoint, so values from the two RPCs are never mixed.
 */
export const GUARDRAILS_RPC_URLS = [
  "https://sepolia.base.org",
  "https://base-sepolia-rpc.publicnode.com",
];

let readClients;

export function guardrailsReadClients() {
  if (!readClients) {
    readClients = GUARDRAILS_RPC_URLS.map((url) => createPublicClient({
      chain: baseSepolia,
      transport: http(url, { timeout: 8_000, retryCount: 1 }),
    }));
  }
  return readClients;
}

/** First endpoint's client. Kept for callers that want a single client. */
export function guardrailsReadClient() {
  return guardrailsReadClients()[0];
}

const vaultAbi = [
  { type: "function", name: "totalAssets", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalDebt", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalIdle", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
];

const hookAbi = [
  { type: "function", name: "cap", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
];

const guardAbi = [
  { type: "function", name: "minIdleBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "epochMoveBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    type: "function",
    // The live v1 guard returns (approved, capAbs, capBps). Later source adds
    // maxLossBps; decoding the first three words works for both.
    name: "configs",
    stateMutability: "view",
    inputs: [{ type: "address" }],
    outputs: [
      { name: "approved", type: "bool" },
      { name: "capAbs", type: "uint256" },
      { name: "capBps", type: "uint256" },
    ],
  },
  { type: "function", name: "cooldown", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
];

export const GUARDRAILS_UNAVAILABLE = formatGuardrailRows({ failed: true });

function bigintOrNull(result) {
  return result && result.status === "success" && typeof result.result === "bigint" ? result.result : null;
}

const TRANSPORT_ERROR_NAMES = new Set([
  "HttpRequestError",
  "TimeoutError",
  "RpcRequestError",
  "InternalRpcError",
  "LimitExceededRpcError",
  "RpcTransportError",
  "SocketClosedError",
  "WebSocketRequestError",
]);

/**
 * True when a read failed because the RPC endpoint failed (HTTP error, timeout,
 * rate limit, network), not because the contract call itself reverted.
 */
export function isTransportFailure(error) {
  let current = error;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (TRANSPORT_ERROR_NAMES.has(current.name)) return true;
    if (typeof current.status === "number" && current.status >= 400) return true;
    if (/fetch failed|network|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|429|too many requests/i.test(String(current.message || ""))
      && !/revert/i.test(String(current.message || ""))) return true;
    current = current.cause;
  }
  return false;
}

async function readSnapshot(client, contracts) {
  // One eth_call per value, so a single failing read only marks its own row.
  const settled = await Promise.allSettled(contracts.map((contract) => (
    contract ? client.readContract(contract) : Promise.reject(new Error("strategy address missing"))
  )));
  const results = settled.map((entry) => (
    entry.status === "fulfilled" ? { status: "success", result: entry.value } : { status: "failure" }
  ));
  const transportFailed = settled.some((entry) => entry.status === "rejected" && isTransportFailure(entry.reason));
  return { results, transportFailed };
}

/**
 * Reads the v1 Base Sepolia vault, its hook, and its allocator guard, then
 * formats the same rows the card showed on Base Sepolia. A read that fails is
 * shown as Unavailable; nothing is replaced with a default.
 * `client` may be one client or a list of clients in fallback order. When the
 * first endpoint has a transport failure, the whole snapshot is read again from
 * the next endpoint.
 */
export async function readOnchainGuardrails(client, gate = readTestnetVaultDeployment()) {
  const clients = client == null ? guardrailsReadClients() : (Array.isArray(client) ? client : [client]);
  // A deployed vault whose hook or guard address is missing cannot be read: Unavailable, not the preview text.
  if (!gate?.enabled) return { status: "off", rows: [] };
  const guard = isConfiguredAddress(gate.allocatorGuard) ? gate.allocatorGuard : null;
  const strategy = isConfiguredAddress(gate.strategy) ? gate.strategy : null;
  if (!isConfiguredAddress(gate.vault) || !isConfiguredAddress(gate.hook) || !guard) return GUARDRAILS_UNAVAILABLE;
  const contracts = [
    { address: gate.hook, abi: hookAbi, functionName: "cap" },
    { address: gate.vault, abi: vaultAbi, functionName: "totalAssets" },
    { address: guard, abi: guardAbi, functionName: "minIdleBps" },
    { address: guard, abi: guardAbi, functionName: "epochMoveBps" },
    { address: guard, abi: guardAbi, functionName: "cooldown" },
    // A missing strategy address skips this read; its slot stays a failure so later indexes hold.
    strategy ? { address: guard, abi: guardAbi, functionName: "configs", args: [strategy] } : null,
    { address: gate.vault, abi: vaultAbi, functionName: "totalDebt" },
    { address: gate.vault, abi: vaultAbi, functionName: "totalIdle" },
  ];
  let snapshot = null;
  for (const candidate of clients) {
    try {
      snapshot = await readSnapshot(candidate, contracts);
    } catch {
      snapshot = { results: [], transportFailed: true };
    }
    if (!snapshot.transportFailed) break;
  }
  const results = snapshot ? snapshot.results : [];
  const config = results[5];
  return formatGuardrailRows({
    failed: results.every((entry) => !entry || entry.status !== "success"),
    cap: bigintOrNull(results[0]),
    totalAssets: bigintOrNull(results[1]),
    minIdleBps: bigintOrNull(results[2]),
    epochMoveBps: bigintOrNull(results[3]),
    cooldown: bigintOrNull(results[4]),
    strategyConfig: config && config.status === "success" ? config.result : null,
    totalDebt: bigintOrNull(results[6]),
    totalIdle: bigintOrNull(results[7]),
  });
}
