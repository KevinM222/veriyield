/**
 * Read-only check of official Aave V3 USDC supply APYs over public RPCs.
 * No keys, no transactions.
 */
import { createPublicClient, http } from "viem";
import { mainnet, base, arbitrum, optimism, polygon, avalanche } from "viem/chains";
import {
  AAVE_V3_USDC_MARKETS,
  aaveProtocolDataProviderAbi,
  formatApyPercent,
  rayToSupplyApy,
  unpackLiquidityRate,
} from "../app/dashboard/_lib/aaveV3.js";

const RPCS = {
  1: { chain: mainnet, urls: ["https://ethereum-rpc.publicnode.com", "https://1rpc.io/eth", "https://cloudflare-eth.com"] },
  8453: { chain: base, urls: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"] },
  42161: { chain: arbitrum, urls: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com"] },
  10: { chain: optimism, urls: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com"] },
  137: { chain: polygon, urls: ["https://polygon-bor-rpc.publicnode.com", "https://1rpc.io/matic"] },
  43114: { chain: avalanche, urls: ["https://api.avax.network/ext/bc/C/rpc", "https://avalanche-c-chain-rpc.publicnode.com"] },
};

async function clientFor(chainId) {
  const meta = RPCS[chainId];
  let lastError;
  for (const url of meta.urls) {
    try {
      const client = createPublicClient({ chain: meta.chain, transport: http(url, { timeout: 15_000 }) });
      await client.getBlockNumber();
      return client;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(`No working public RPC for chain ${chainId}`);
}

async function main() {
  let failed = 0;
  for (const [id, market] of Object.entries(AAVE_V3_USDC_MARKETS)) {
    const chainId = Number(id);
    try {
      const client = await clientFor(chainId);
      const result = await client.readContract({
        address: market.dataProvider,
        abi: aaveProtocolDataProviderAbi,
        functionName: "getReserveData",
        args: [market.usdc],
      });
      const liquidityRate = unpackLiquidityRate(result);
      const apy = rayToSupplyApy(liquidityRate);
      const display = formatApyPercent(apy);
      if (display == null) {
        failed += 1;
        console.log(`${market.name} USDC FAILED could not convert liquidityRate=${liquidityRate}`);
        continue;
      }
      console.log(
        `${market.name} USDC ${market.usdc} liquidityRate=${liquidityRate} APY=${display} via ${market.dataProvider}`,
      );
    } catch (error) {
      failed += 1;
      console.log(`${market.name} USDC FAILED ${error.shortMessage || error.message}`);
    }
  }
  console.log(`\nFailures: ${failed}.`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
