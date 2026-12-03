/**
 * Read-only check that each configured Data Feed (and L2 sequencer) returns
 * a fresh official answer over public RPCs. No keys, no transactions.
 *
 *   node scripts/verify-chainlink-feeds.mjs
 */
import { createPublicClient, http } from "viem";
import { mainnet, base, arbitrum, optimism, polygon, avalanche } from "viem/chains";
import { aggregatorV3Abi } from "../app/dashboard/_lib/aggregatorV3.js";
import { PRICE_FEEDS, SEQUENCER_FEEDS } from "../app/dashboard/_lib/chainlinkFeeds.js";
import {
  STALENESS_MARGIN_SECONDS,
  scaleAnswer,
  validatePriceRound,
  validateSequencerRound,
} from "../app/dashboard/_lib/validateRound.js";

const CHAINS = {
  1: {
    name: "Ethereum",
    chain: mainnet,
    rpcs: [
      "https://ethereum-rpc.publicnode.com",
      "https://1rpc.io/eth",
      "https://rpc.ankr.com/eth",
      "https://cloudflare-eth.com",
    ],
  },
  8453: { name: "Base", chain: base, rpcs: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"] },
  42161: { name: "Arbitrum", chain: arbitrum, rpcs: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com"] },
  10: { name: "Optimism", chain: optimism, rpcs: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com"] },
  137: {
    name: "Polygon",
    chain: polygon,
    rpcs: [
      "https://polygon-bor-rpc.publicnode.com",
      "https://1rpc.io/matic",
      "https://polygon-rpc.com",
    ],
  },
  43114: { name: "Avalanche", chain: avalanche, rpcs: ["https://api.avax.network/ext/bc/C/rpc", "https://avalanche-c-chain-rpc.publicnode.com"] },
};

async function clientFor(meta) {
  let lastError;
  for (const rpc of meta.rpcs) {
    try {
      const client = createPublicClient({
        chain: meta.chain,
        transport: http(rpc, { timeout: 15_000 }),
      });
      await client.getBlockNumber();
      return client;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(`No working public RPC for ${meta.name}`);
}

function fmtAge(seconds) {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${(seconds / 3600).toFixed(2)}h`;
}

async function main() {
  const now = Math.floor(Date.now() / 1000);
  let failed = 0;
  let checked = 0;
  const rows = [];

  for (const [id, meta] of Object.entries(CHAINS)) {
    const chainId = Number(id);
    const client = await clientFor(meta);
    const feeds = PRICE_FEEDS[chainId];
    const sequencer = SEQUENCER_FEEDS[chainId];

    if (sequencer) {
      checked += 1;
      try {
        const round = await client.readContract({
          address: sequencer,
          abi: aggregatorV3Abi,
          functionName: "latestRoundData",
        });
        const check = validateSequencerRound({
          answer: round[1],
          startedAt: round[2],
          nowSeconds: now,
        });
        const line = `${meta.name} sequencer ${sequencer} answer=${round[1]} startedAt=${round[2]} => ${check.reason}`;
        console.log(line);
        rows.push({ chain: meta.name, pair: "sequencer", status: check.reason });
        if (!check.ok) failed += 1;
      } catch (error) {
        failed += 1;
        console.log(`${meta.name} sequencer FAILED ${error.shortMessage || error.message}`);
        rows.push({ chain: meta.name, pair: "sequencer", status: "error" });
      }
    }

    for (const [pair, feed] of Object.entries(feeds)) {
      checked += 1;
      try {
        const [round, decimals] = await Promise.all([
          client.readContract({
            address: feed.address,
            abi: aggregatorV3Abi,
            functionName: "latestRoundData",
          }),
          client.readContract({
            address: feed.address,
            abi: aggregatorV3Abi,
            functionName: "decimals",
          }),
        ]);
        const check = validatePriceRound({
          roundId: round[0],
          answer: round[1],
          updatedAt: round[3],
          answeredInRound: round[4],
          nowSeconds: now,
          heartbeatSeconds: feed.heartbeat,
          marginSeconds: STALENESS_MARGIN_SECONDS,
        });
        const price = scaleAnswer(round[1], decimals);
        const age = now - Number(round[3]);
        console.log(
          `${meta.name} ${pair} ${feed.address} decimals=${decimals} price=${price} age=${fmtAge(age)} hb=${feed.heartbeat}s => ${check.reason}`,
        );
        rows.push({
          chain: meta.name,
          pair,
          address: feed.address,
          decimals: Number(decimals),
          price,
          age,
          status: check.reason,
        });
        if (!check.ok) failed += 1;
      } catch (error) {
        failed += 1;
        console.log(`${meta.name} ${pair} FAILED ${error.shortMessage || error.message}`);
        rows.push({ chain: meta.name, pair, address: feed.address, status: "error" });
      }
    }
  }

  console.log(`\nChecked ${checked} contracts. Failures: ${failed}.`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
