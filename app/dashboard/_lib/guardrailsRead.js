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
    // The primary does not retry: a failed primary hands off to the fallback
    // straight away instead of waiting for a retry. The fallback retries once.
    readClients = GUARDRAILS_RPC_URLS.map((url, index) => createPublicClient({
      chain: baseSepolia,
      transport: http(url, { timeout: 8_000, retryCount: index === 0 ? 0 : 1 }),
    }));
  }
  return readClients;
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

const REVERT_ERROR_NAMES = new Set([
  "ContractFunctionExecutionError",
  "ContractFunctionRevertedError",
  "ContractFunctionZeroDataError",
  "RawContractError",
  "ExecutionRevertedError",
]);

/** JSON-RPC "execution reverted". */
const EXECUTION_REVERTED_CODE = 3;

function chainOf(error) {
  const chain = [];
  let current = error;
  for (let depth = 0; current && typeof current === "object" && depth < 8; depth += 1) {
    chain.push(current);
    current = current.cause;
  }
  return chain;
}

/**
 * True when the contract call itself failed: it reverted, or the address
 * returned no data (not a contract, or no such function). viem wraps that as a
 * ContractFunctionExecutionError whose cause chain holds the RpcRequestError
 * with code 3, so this is checked before the transport names.
 */
export function isContractCallFailure(error) {
  return chainOf(error).some((entry) => (
    REVERT_ERROR_NAMES.has(entry.name)
    || entry.code === EXECUTION_REVERTED_CODE
    || /execution reverted|returned no data/i.test(String(entry.shortMessage || entry.message || ""))
  ));
}

/**
 * True when a read failed because the RPC endpoint failed (HTTP error, timeout,
 * rate limit, network), not because the contract call itself reverted.
 */
export function isTransportFailure(error) {
  if (isContractCallFailure(error)) return false;
  for (const current of chainOf(error)) {
    if (TRANSPORT_ERROR_NAMES.has(current.name)) return true;
    if (typeof current.status === "number" && current.status >= 400) return true;
    if (/fetch failed|network|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|429|too many requests/i.test(String(current.message || ""))
      && !/revert/i.test(String(current.message || ""))) return true;
  }
  return false;
}

/**
 * One block for the whole snapshot, so the rows cannot mix values from
 * different blocks. Null when the client cannot report a block number.
 */
async function snapshotBlock(client) {
  if (typeof client.getBlockNumber !== "function") return { blockNumber: null };
  try {
    const blockNumber = await client.getBlockNumber();
    return { blockNumber: typeof blockNumber === "bigint" ? blockNumber : null };
  } catch (error) {
    if (isTransportFailure(error)) return { transportFailed: true };
    return { blockNumber: null };
  }
}

async function readSnapshot(client, contracts) {
  const block = await snapshotBlock(client);
  if (block.transportFailed) return { results: [], transportFailed: true };
  const at = block.blockNumber != null ? { blockNumber: block.blockNumber } : {};
  // One eth_call per value, so a single failing read only marks its own row.
  const settled = await Promise.allSettled(contracts.map((contract) => (
    contract ? client.readContract({ ...contract, ...at }) : Promise.reject(new Error("strategy address missing"))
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
