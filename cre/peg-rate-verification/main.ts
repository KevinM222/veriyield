/**
 * CRE simulation workflow: on a cron trigger, read the official Base USDC/USD
 * Data Feed and the Aave V3 USDC supply rate, then emit a peg/rate report.
 * Simulation only — do not deploy this workflow to a DON.
 */
import {
  CronCapability,
  EVMClient,
  LAST_FINALIZED_BLOCK_NUMBER,
  Runner,
  bytesToHex,
  encodeCallMsg,
  getNetwork,
  handler,
  type Runtime,
} from "@chainlink/cre-sdk";
import {
  type Address,
  decodeFunctionResult,
  encodeFunctionData,
  parseAbi,
  zeroAddress,
} from "viem";
import { z } from "zod";
import { buildReport } from "./report";

const configSchema = z.object({
  chainName: z.string(),
  usdcUsdFeed: z.string(),
  aaveDataProvider: z.string(),
  usdc: z.string(),
  pegMin: z.number(),
  pegMax: z.number(),
  apyMin: z.number(),
  apyMax: z.number(),
  feedHeartbeatSeconds: z.number(),
  stalenessMarginSeconds: z.number(),
  cronSchedule: z.string(),
  ethUsdFeed: z.string(),
  ethUsdHeartbeatSeconds: z.number(),
  sequencerUptimeFeed: z.string(),
  sequencerGracePeriodSeconds: z.number(),
});

type Config = z.infer<typeof configSchema>;

const aggregatorV3Abi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

const aaveDataProviderAbi = parseAbi([
  "function getReserveData(address asset) view returns (uint256 unbacked, uint256 accruedToTreasuryScaled, uint256 totalAToken, uint256 totalStableDebt, uint256 totalVariableDebt, uint256 liquidityRate, uint256 variableBorrowRate, uint256 stableBorrowRate, uint256 averageStableBorrowRate, uint256 liquidityIndex, uint256 variableBorrowIndex, uint40 lastUpdateTimestamp)",
]);

function evmClientFor(chainName: string): EVMClient {
  const network = getNetwork({ chainFamily: "evm", chainSelectorName: chainName });
  if (!network) {
    throw new Error(`Unknown CRE chain name: ${chainName}`);
  }
  return new EVMClient(network.chainSelector.selector);
}

function readView(
  runtime: Runtime<Config>,
  client: EVMClient,
  to: string,
  data: `0x${string}`,
) {
  return client.callContract(runtime, {
    call: encodeCallMsg({
      from: zeroAddress,
      to: to as Address,
      data,
    }),
    blockNumber: LAST_FINALIZED_BLOCK_NUMBER,
  });
}

const onCronTrigger = (runtime: Runtime<Config>) => {
  const config = runtime.config;
  const client = evmClientFor(config.chainName);

  // Queue latestRoundData + decimals reads for an AggregatorV3 feed (resolved later with .result()).
  const feedCalls = (feed: string) => ({
    latest: readView(runtime, client, feed, encodeFunctionData({ abi: aggregatorV3Abi, functionName: "latestRoundData" })),
    decimals: readView(runtime, client, feed, encodeFunctionData({ abi: aggregatorV3Abi, functionName: "decimals" })),
  });
  const decodeFeed = (calls: ReturnType<typeof feedCalls>) => {
    const [, answer, startedAt, updatedAt] = decodeFunctionResult({
      abi: aggregatorV3Abi,
      functionName: "latestRoundData",
      data: bytesToHex(calls.latest.result().data),
    });
    const decimals = decodeFunctionResult({
      abi: aggregatorV3Abi,
      functionName: "decimals",
      data: bytesToHex(calls.decimals.result().data),
    });
    return { answer, startedAt, updatedAt, decimals };
  };

  // Start independent reads together, then resolve.
  const usdcCalls = feedCalls(config.usdcUsdFeed);
  const ethCalls = feedCalls(config.ethUsdFeed);
  const seqCalls = feedCalls(config.sequencerUptimeFeed);
  const reservePromise = readView(
    runtime,
    client,
    config.aaveDataProvider,
    encodeFunctionData({
      abi: aaveDataProviderAbi,
      functionName: "getReserveData",
      args: [config.usdc as Address],
    }),
  );

  const usdc = decodeFeed(usdcCalls);
  const eth = decodeFeed(ethCalls);
  const seq = decodeFeed(seqCalls);
  const reserveResult = decodeFunctionResult({
    abi: aaveDataProviderAbi,
    functionName: "getReserveData",
    data: bytesToHex(reservePromise.result().data),
  });

  // viem returns multi-output results as tuples, not objects: liquidityRate is index 5.
  const liquidityRate = reserveResult[5];
  const maxAge = (heartbeat: number) => heartbeat + config.stalenessMarginSeconds;

  const report = buildReport({
    answer: usdc.answer,
    decimals: usdc.decimals,
    updatedAt: usdc.updatedAt,
    nowSeconds: Math.floor(runtime.now().getTime() / 1000),
    liquidityRate,
    pegMin: config.pegMin,
    pegMax: config.pegMax,
    apyMin: config.apyMin,
    apyMax: config.apyMax,
    maxAgeSeconds: maxAge(config.feedHeartbeatSeconds),
    ethUsd: {
      answer: eth.answer,
      decimals: eth.decimals,
      updatedAt: eth.updatedAt,
      maxAgeSeconds: maxAge(config.ethUsdHeartbeatSeconds),
    },
    sequencer: {
      answer: seq.answer,
      startedAt: seq.startedAt,
      graceSeconds: config.sequencerGracePeriodSeconds,
    },
  });

  runtime.log(`VeriYield Base verification — ${report.summary}`);
  for (const check of report.checks) {
    runtime.log(`  [${check.status.toUpperCase()}] ${check.name}: ${check.detail}`);
  }

  // CRE handler results must be serializable; return the report as a JSON string.
  return JSON.stringify(report);
};

const initWorkflow = (config: Config) => {
  const cron = new CronCapability();
  return [handler(cron.trigger({ schedule: config.cronSchedule }), onCronTrigger)];
};

export async function main() {
  const runner = await Runner.newRunner<Config>({ configSchema });
  await runner.run(initWorkflow);
}
