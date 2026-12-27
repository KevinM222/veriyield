import { createPublicClient, fallback, http, parseAbiItem } from "viem";
import { baseSepolia } from "viem/chains";

/**
 * AllocatorSet discovery for the Base Sepolia guard.
 * Base Sepolia blocks are about 0.2s apart, so 8,000,000 blocks is roughly 18 days.
 * The public Base RPC only serves about 200 blocks of logs, which cannot reach a
 * grant from several days ago. PublicNode accepts a 49,000-block page and allows
 * browser CORS. The scan walks newest-first and stops at the first contract whose
 * vault() is this deployment and whose allocator role is still set.
 */
export const KEEPER_LOG_LOOKBACK = 8_000_000n;
export const KEEPER_LOG_CHUNK = 49_000n;

/**
 * Known v1 keeper contracts, keyed by the vault they serve. The v1 keeper's
 * AllocatorSet grant is older than the ~18-day log window, so the scan alone
 * reports "none". These candidates are checked with current-state reads
 * (vault() and allocators(keeper)) before any log scan. The log scan stays as
 * the fallback for any other keeper.
 */
export const KNOWN_KEEPERS = Object.freeze({
  "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2": Object.freeze([
    "0x50fbcf3d2BF63C923b8f710A82AA919714B06513",
  ]),
});

export function knownKeepersFor(gate, known = KNOWN_KEEPERS) {
  const vault = typeof gate?.vault === "string" ? gate.vault.toLowerCase() : "";
  const list = known?.[vault];
  return Array.isArray(list) ? list : [];
}

const ALLOCATOR_SET = parseAbiItem("event AllocatorSet(address indexed who, bool ok)");

const keeperAbi = [
  {
    type: "function",
    name: "vault",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
];

const guardAbi = [
  {
    type: "function",
    name: "allocators",
    stateMutability: "view",
    inputs: [{ name: "who", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "lastMove",
    stateMutability: "view",
    inputs: [{ name: "who", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
];

let logClient;

export function keeperLogClient() {
  if (!logClient) {
    logClient = createPublicClient({
      chain: baseSepolia,
      transport: fallback([
        http("https://base-sepolia-rpc.publicnode.com", { timeout: 8_000 }),
        http("https://sepolia.base.org", { timeout: 8_000 }),
      ], { rank: false }),
    });
  }
  return logClient;
}

function sameAddress(left, right) {
  return typeof left === "string" && typeof right === "string" && left.toLowerCase() === right.toLowerCase();
}

/**
 * Newest grant wins. An empty code, a vault() that is not this deployment,
 * or a role that is no longer set is not an automated keeper.
 */
export async function discoverKeeper(client, gate, known = KNOWN_KEEPERS) {
  if (!client || !gate?.allocatorGuard || !gate?.vault) return { status: "none" };
  // Current state first: a known keeper is registered when its vault() is this
  // vault and the guard still allows it, however old its grant is.
  for (const candidate of knownKeepersFor(gate, known)) {
    const found = await keeperIfRegistered(client, gate, candidate);
    if (found) return found;
  }
  const head = await client.getBlockNumber();
  const start = head > KEEPER_LOG_LOOKBACK ? head - KEEPER_LOG_LOOKBACK : 0n;
  const seen = new Set();
  let to = head;
  while (to >= start) {
    const from = to - KEEPER_LOG_CHUNK + 1n < start ? start : to - KEEPER_LOG_CHUNK + 1n;
    const page = await client.getLogs({
      address: gate.allocatorGuard,
      event: ALLOCATOR_SET,
      fromBlock: from,
      toBlock: to,
    });
    const ordered = [...page].sort((left, right) => {
      if (left.blockNumber === right.blockNumber) return 0;
      return left.blockNumber < right.blockNumber ? 1 : -1;
    });
    for (const log of ordered) {
      const who = log?.args?.who;
      if (!who || seen.has(who.toLowerCase())) continue;
      seen.add(who.toLowerCase());
      if (log.args.ok !== true) continue;
      const found = await keeperIfRegistered(client, gate, who);
      if (found) return found;
    }
    if (from === start) break;
    to = from - 1n;
  }
  return { status: "none" };
}

async function keeperIfRegistered(client, gate, who) {
  const code = await client.getBytecode({ address: who });
  if (!code || code === "0x") return null;
  let vault;
  try {
    vault = await client.readContract({
      address: who,
      abi: keeperAbi,
      functionName: "vault",
    });
  } catch {
    return null;
  }
  if (!sameAddress(vault, gate.vault)) return null;
  const allowed = await client.readContract({
    address: gate.allocatorGuard,
    abi: guardAbi,
    functionName: "allocators",
    args: [who],
  });
  if (allowed !== true) return null;
  // AllocatorGuard stores lastMove by strategy, not by the allocator that moved it.
  if (!gate.strategy) return null;
  const lastMove = await client.readContract({
    address: gate.allocatorGuard,
    abi: guardAbi,
    functionName: "lastMove",
    args: [gate.strategy],
  });
  if (typeof lastMove !== "bigint") return null;
  return { status: "registered", address: who, lastMove };
}
