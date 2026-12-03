/**
 * VeriYield CRE monitor (simulation only — do not deploy this workflow to a DON).
 *
 * One cron workflow, two config profiles:
 * - `monitor` (config.simulation.json, target simulation-settings): Chainlink USDC/USD, ETH/USD and
 *   native-token feeds on six chains, L2 sequencer uptime on Base/Arbitrum/OP, and Aave V3 USDC
 *   supply APY. Each chain is ONE Multicall3 aggregate3 read (CRE allows 15 EVM reads per run).
 * - `sepolia` (config.sepolia.json, target sepolia-settings): Base Sepolia testnet vault health.
 *
 * Every read is isolated: a failed read becomes a failing check with a clear detail; it never
 * aborts the run or hides other results.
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
import { type Address, decodeFunctionResult, encodeFunctionData, parseAbi, zeroAddress } from "viem";
import { configSchema, type Config, type MonitorConfig, type SepoliaConfig } from "./config";
import { buildMonitorReport, chainCalls, decodeChain, type ChainReadings } from "./monitor";
import { aggregatorV3Abi, decodeAggregate3, encodeAggregate3, failure } from "./multicall";
import type { CheckEntry } from "./report";
import { buildVaultReport } from "./vaultReport";

function evmClientFor(chainName: string): EVMClient {
  const network = getNetwork({ chainFamily: "evm", chainSelectorName: chainName });
  if (!network) throw new Error(`Unknown CRE chain name: ${chainName}`);
  return new EVMClient(network.chainSelector.selector);
}

function readView(runtime: Runtime<Config>, client: EVMClient, to: string, data: `0x${string}`) {
  return client.callContract(runtime, {
    call: encodeCallMsg({ from: zeroAddress, to: to as Address, data }),
    blockNumber: LAST_FINALIZED_BLOCK_NUMBER,
  });
}

const errText = (e: unknown) => failure(e).error;

const logReport = (
  runtime: Runtime<Config>,
  title: string,
  report: { summary: string; severity: string; checks: CheckEntry[]; alert: string | null },
) => {
  runtime.log(`${title} — ${report.summary} (severity ${report.severity})`);
  // Small reports log every check. Large ones log only failures (the simulator can drop log lines
  // that arrive after the result); the full per-check table is in the returned `checks`/`markdown`.
  const shown = report.checks.length <= 12 ? report.checks : report.checks.filter((c) => c.status === "fail");
  for (const c of shown) runtime.log(`  [${c.status.toUpperCase()}] ${c.name}: ${c.detail}`);
  // Log lines are capped at 1kb; the full alert text is in the returned JSON.
  if (report.alert) runtime.log(`ALERT ${report.alert.length > 900 ? `${report.alert.slice(0, 897)}...` : report.alert}`);
};

const runMonitor = (runtime: Runtime<Config>, cfg: MonitorConfig) => {
  // Start every chain's single multicall read first, then resolve each one in isolation.
  const pending = cfg.chains.map((chain) => {
    const calls = chainCalls(chain);
    try {
      const client = evmClientFor(chain.chainName);
      const target = chain.multicall3;
      return { calls, promise: readView(runtime, client, target, encodeAggregate3(calls)), error: undefined as string | undefined };
    } catch (e) {
      return { calls, promise: undefined, error: errText(e) };
    }
  });

  const readings: ChainReadings[] = cfg.chains.map((chain, i) => {
    const p = pending[i]!;
    if (!p.promise) return decodeChain(chain, null, p.error);
    try {
      const results = decodeAggregate3(bytesToHex(p.promise.result().data), p.calls.length);
      return decodeChain(chain, results);
    } catch (e) {
      return decodeChain(chain, null, errText(e));
    }
  });

  const report = buildMonitorReport(cfg, readings, Math.floor(runtime.now().getTime() / 1000));
  for (const c of report.chains) runtime.log(`chain ${c.label} (${c.chainId}): ${c.passed}/${c.total} passed, severity ${c.severity}`);
  logReport(runtime, "VeriYield Chainlink monitor", report);
  // CRE handler results must be serializable; return the report as a JSON string.
  return JSON.stringify(report);
};

const vaultAbi = parseAbi([
  // All four exist in contracts/src/testnet/TestnetVault.sol (totalSupply is inherited from OpenZeppelin ERC20).
  "function asset() view returns (address)",
  "function totalAssets() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function isShutdown() view returns (bool)",
]);

type VaultFn = "asset" | "totalAssets" | "totalSupply" | "isShutdown";
type Pending = { result: () => { data: Uint8Array } } | undefined;

const runSepolia = (runtime: Runtime<Config>, cfg: SepoliaConfig) => {
  const errors: Partial<Record<VaultFn | "feed", string>> = {};
  let client: EVMClient | undefined;
  try {
    client = evmClientFor(cfg.chainName);
  } catch (e) {
    const msg = errText(e);
    for (const k of ["feed", "asset", "totalAssets", "totalSupply", "isShutdown"] as const) errors[k] = msg;
  }
  const start = (to: string, data: `0x${string}`): Pending => (client ? readView(runtime, client, to, data) : undefined);

  const latestP = start(cfg.usdcUsdFeed, encodeFunctionData({ abi: aggregatorV3Abi, functionName: "latestRoundData" }));
  const decimalsP = start(cfg.usdcUsdFeed, encodeFunctionData({ abi: aggregatorV3Abi, functionName: "decimals" }));
  const vaultP = Object.fromEntries(
    (["asset", "totalAssets", "totalSupply", "isShutdown"] as const).map((fn) => [
      fn,
      start(cfg.vault.vault, encodeFunctionData({ abi: vaultAbi, functionName: fn })),
    ]),
  ) as Record<VaultFn, Pending>;

  let answer: bigint | null = null;
  let updatedAt: bigint | null = null;
  let decimals: number | null = null;
  if (!errors.feed) {
    try {
      const [, a, , u] = decodeFunctionResult({
        abi: aggregatorV3Abi,
        functionName: "latestRoundData",
        data: bytesToHex(latestP!.result().data),
      });
      decimals = Number(decodeFunctionResult({ abi: aggregatorV3Abi, functionName: "decimals", data: bytesToHex(decimalsP!.result().data) }));
      answer = a;
      updatedAt = u;
    } catch (e) {
      errors.feed = errText(e);
    }
  }

  const readVault = <T>(fn: VaultFn): T | null => {
    if (errors[fn]) return null;
    try {
      return decodeFunctionResult({ abi: vaultAbi, functionName: fn, data: bytesToHex(vaultP[fn]!.result().data) }) as T;
    } catch (e) {
      errors[fn] = errText(e);
      return null;
    }
  };
  const asset = readVault<string>("asset");
  const totalAssets = readVault<bigint>("totalAssets");
  const totalSupply = readVault<bigint>("totalSupply");
  const isShutdown = readVault<boolean>("isShutdown");

  const report = buildVaultReport({
    feed: {
      answer,
      decimals,
      updatedAt,
      maxAgeSeconds: cfg.feedHeartbeatSeconds + cfg.stalenessMarginSeconds,
      error: errors.feed,
    },
    nowSeconds: Math.floor(runtime.now().getTime() / 1000),
    pegMin: cfg.pegMin,
    pegMax: cfg.pegMax,
    vault: {
      asset,
      expectedAsset: cfg.vault.expectedAsset,
      totalAssets,
      totalSupply,
      isShutdown,
      errors,
      sharePriceMin: cfg.vault.sharePriceMin,
      sharePriceMax: cfg.vault.sharePriceMax,
    },
  });

  logReport(runtime, "VeriYield Base Sepolia vault verification", report);
  return JSON.stringify(report);
};

const onCronTrigger = (runtime: Runtime<Config>) => {
  const config = runtime.config;
  if (config.sepolia) return runSepolia(runtime, config.sepolia);
  if (config.monitor) return runMonitor(runtime, config.monitor);
  throw new Error('config must contain "monitor" or "sepolia"');
};

const initWorkflow = (config: Config) => {
  const cron = new CronCapability();
  return [handler(cron.trigger({ schedule: config.cronSchedule }), onCronTrigger)];
};

export async function main() {
  const runner = await Runner.newRunner<Config>({ configSchema });
  await runner.run(initWorkflow);
}
