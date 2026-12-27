import { createPublicClient, fallback, http } from "viem";
import { baseSepolia } from "viem/chains";
import { formatGuardrailRows } from "./vaultLimits";
import { isConfiguredAddress, readTestnetVaultDeployment } from "./vaultDeployments";

/**
 * Read-only Base Sepolia client for the Guardrails card. It does not use the
 * wallet or the selected network, so the card can show the live v1 testnet
 * guardrails on every network. sepolia.base.org is tried first; the publicnode
 * endpoint is the fallback when it fails.
 */
export const GUARDRAILS_RPC_URLS = [
  "https://sepolia.base.org",
  "https://base-sepolia-rpc.publicnode.com",
];

let readClient;

export function guardrailsReadClient() {
  if (!readClient) {
    readClient = createPublicClient({
      chain: baseSepolia,
      transport: fallback(
        GUARDRAILS_RPC_URLS.map((url) => http(url, { timeout: 8_000 })),
        { rank: false },
      ),
    });
  }
  return readClient;
}

const vaultAbi = [
  { type: "function", name: "totalAssets", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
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

/**
 * Reads the v1 Base Sepolia vault, its hook, and its allocator guard, then
 * formats the same rows the card showed on Base Sepolia. A read that fails is
 * shown as Unavailable; nothing is replaced with a default.
 */
export async function readOnchainGuardrails(client = guardrailsReadClient(), gate = readTestnetVaultDeployment()) {
  const guard = isConfiguredAddress(gate?.allocatorGuard) ? gate.allocatorGuard : null;
  const strategy = isConfiguredAddress(gate?.strategy) ? gate.strategy : null;
  if (!gate?.enabled || !gate.vault || !gate.hook || !guard) return { status: "off", rows: [] };
  const contracts = [
    { address: gate.hook, abi: hookAbi, functionName: "cap" },
    { address: gate.vault, abi: vaultAbi, functionName: "totalAssets" },
    { address: guard, abi: guardAbi, functionName: "minIdleBps" },
    { address: guard, abi: guardAbi, functionName: "epochMoveBps" },
    { address: guard, abi: guardAbi, functionName: "cooldown" },
    ...(strategy ? [{ address: guard, abi: guardAbi, functionName: "configs", args: [strategy] }] : []),
  ];
  // One eth_call per value, so a single failing read only marks its own row.
  const settled = await Promise.allSettled(contracts.map((contract) => client.readContract(contract)));
  const results = settled.map((entry) => (
    entry.status === "fulfilled" ? { status: "success", result: entry.value } : { status: "failure" }
  ));
  const config = results[5];
  return formatGuardrailRows({
    failed: results.every((entry) => !entry || entry.status !== "success"),
    cap: bigintOrNull(results[0]),
    totalAssets: bigintOrNull(results[1]),
    minIdleBps: bigintOrNull(results[2]),
    epochMoveBps: bigintOrNull(results[3]),
    cooldown: bigintOrNull(results[4]),
    strategyConfig: config && config.status === "success" ? config.result : null,
  });
}
