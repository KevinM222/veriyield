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
import { buildVaultReport } from "./vaultReport";

const mainnetFields = z.object({
  aaveDataProvider: z.string(),
  usdc: z.string(),
  apyMin: z.number(),
  apyMax: z.number(),
  ethUsdFeed: z.string(),
  ethUsdHeartbeatSeconds: z.number(),
  sequencerUptimeFeed: z.string(),
  sequencerGracePeriodSeconds: z.number(),
});

const vaultFields = z.object({
  vault: z.string(),
  expectedAsset: z.string(),
  // Listed for reference and future checks; not read yet.
  strategy: z.string().optional(),
  hook: z.string().optional(),
  aUsdc: z.string().optional(),
  sharePriceMin: z.number(),
  sharePriceMax: z.number(),
});

// One workflow, two profiles. config.json without a "vault" block = Base mainnet checks (original
// behavior). A "vault" block = Base Sepolia testnet vault checks (see config.sepolia.json).
const configSchema = z.object({
  chainName: z.string(),
  usdcUsdFeed: z.string(),
  pegMin: z.number(),
  pegMax: z.number(),
  feedHeartbeatSeconds: z.number(),
  stalenessMarginSeconds: z.number(),
  cronSchedule: z.string(),
  // Mainnet-only fields stay flat (existing config.simulation.json is unchanged) but are optional here.
  ...mainnetFields.partial().shape,
  vault: vaultFields.optional(),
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

type MainnetConfig = Config & z.infer<typeof mainnetFields>;

function requireMainnet(config: Config): MainnetConfig {
  const parsed = mainnetFields.safeParse(config);
  if (!parsed.success) {
    throw new Error(`Config is missing mainnet fields: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  return { ...config, ...parsed.data };
}

const logReport = (
  runtime: Runtime<Config>,
  title: string,
  report: { summary: string; checks: { status: string; name: string; detail: string }[]; alert: string | null },
) => {
  runtime.log(`${title} — ${report.summary}`);
  for (const check of report.checks) {
    runtime.log(`  [${check.status.toUpperCase()}] ${check.name}: ${check.detail}`);
  }
  if (report.alert) runtime.log(`ALERT ${report.alert}`);
};

const vaultAbi = parseAbi([
  // All four exist in contracts/src/testnet/TestnetVault.sol (totalSupply is inherited from OpenZeppelin ERC20).
  "function asset() view returns (address)",
  "function totalAssets() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function isShutdown() view returns (bool)",
]);

const runSepoliaVaultChecks = (runtime: Runtime<Config>, vault: z.infer<typeof vaultFields>) => {
  const config = runtime.config;
  const client = evmClientFor(config.chainName);
  const call = (fn: "asset" | "totalAssets" | "totalSupply" | "isShutdown") =>
    readView(runtime, client, vault.vault, encodeFunctionData({ abi: vaultAbi, functionName: fn }));

  const feedPromises = {
    latest: readView(runtime, client, config.usdcUsdFeed, encodeFunctionData({ abi: aggregatorV3Abi, functionName: "latestRoundData" })),
    decimals: readView(runtime, client, config.usdcUsdFeed, encodeFunctionData({ abi: aggregatorV3Abi, functionName: "decimals" })),
  };
  const assetP = call("asset");
  const assetsP = call("totalAssets");
  const supplyP = call("totalSupply");
  const shutdownP = call("isShutdown");

  const [, answer, , updatedAt] = decodeFunctionResult({
    abi: aggregatorV3Abi,
    functionName: "latestRoundData",
    data: bytesToHex(feedPromises.latest.result().data),
  });
  const decimals = decodeFunctionResult({
    abi: aggregatorV3Abi,
    functionName: "decimals",
    data: bytesToHex(feedPromises.decimals.result().data),
  });

  // Vault reads fail the matching check (instead of aborting the run) if a call reverts.
  const tryRead = <T>(fn: "asset" | "totalAssets" | "totalSupply" | "isShutdown", p: { result: () => { data: Uint8Array } }): T | null => {
    try {
      return decodeFunctionResult({ abi: vaultAbi, functionName: fn, data: bytesToHex(p.result().data) }) as T;
    } catch {
      return null;
    }
  };

  const report = buildVaultReport({
    feed: {
      answer,
      decimals,
      updatedAt,
      maxAgeSeconds: config.feedHeartbeatSeconds + config.stalenessMarginSeconds,
    },
    nowSeconds: Math.floor(runtime.now().getTime() / 1000),
    pegMin: config.pegMin,
    pegMax: config.pegMax,
    vault: {
      asset: tryRead<string>("asset", assetP),
      expectedAsset: vault.expectedAsset,
      totalAssets: tryRead<bigint>("totalAssets", assetsP),
      totalSupply: tryRead<bigint>("totalSupply", supplyP),
      isShutdown: tryRead<boolean>("isShutdown", shutdownP),
      sharePriceMin: vault.sharePriceMin,
      sharePriceMax: vault.sharePriceMax,
    },
  });

  logReport(runtime, "VeriYield Base Sepolia vault verification", report);
  return JSON.stringify(report);
};

const onCronTrigger = (runtime: Runtime<Config>) => {
  if (runtime.config.vault) return runSepoliaVaultChecks(runtime, runtime.config.vault);
  const config = requireMainnet(runtime.config);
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

  logReport(runtime, "VeriYield Base verification", report);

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
