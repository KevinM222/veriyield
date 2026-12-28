/**
 * Combined CRE writer (simulation only until Kevin approves deploy).
 *
 * One workflow, two cron handlers, shared config. Capabilities are created once.
 * Handler 0 writes the action-4 keeper poke. Handler 1 writes the action-5
 * rebalance only after the adapter is live and AllocatorGuard.allocators is true.
 *
 * Never pass --broadcast. Deploy needs CRE deploy access and Kevin's approval.
 */
import {
  CronCapability,
  EVMClient,
  LATEST_BLOCK_NUMBER,
  Runner,
  bytesToHex,
  encodeCallMsg,
  getNetwork,
  handler,
  prepareReportRequest,
  type Runtime,
} from "@chainlink/cre-sdk";
import { type Address, decodeFunctionResult, encodeFunctionData, parseAbi, zeroAddress } from "viem";
import { decodeAggregate3, encodeAggregate3, failure } from "../peg-rate-verification/multicall";
import { writerConfigSchema, type WriterConfig } from "./config";
import { decodeKeeperPokeReport } from "../peg-rate-verification/creKeeperReport";
import { decodeRebalancerReport } from "../peg-rate-verification/creRebalancerReport";
import { decodeKeeperWriteRead, keeperWriteCalls, planKeeperWrite } from "./keeperWrite";
import {
  decodePreviewReason,
  decodeRebalancerWrite,
  encodePreviewCall,
  planRebalancerGate,
  planRebalancerWrite,
  rebalancerWriteCalls,
} from "./rebalancerWrite";
import { sentinelTierFromWrite } from "./sentinelWrite";
import { assertNonceAdvanced, assertWriteReportOk } from "./writeReportCheck";

function evmClientFor(chainName: string): EVMClient {
  const network = getNetwork({ chainFamily: "evm", chainSelectorName: chainName });
  if (!network) throw new Error(`Unknown CRE chain name: ${chainName}`);
  return new EVMClient(network.chainSelector.selector);
}

function readLatest(runtime: Runtime<WriterConfig>, client: EVMClient, to: string, data: `0x${string}`) {
  return client.callContract(runtime, {
    call: encodeCallMsg({ from: zeroAddress, to: to as Address, data }),
    blockNumber: LATEST_BLOCK_NUMBER,
  });
}

function donNow(runtime: Runtime<WriterConfig>): number {
  return Math.floor(runtime.now().getTime() / 1000);
}

function writeReport(
  runtime: Runtime<WriterConfig>,
  client: EVMClient,
  receiver: string,
  report: `0x${string}`,
  gasLimit: string,
) {
  const reportResponse = runtime.report(prepareReportRequest(report)).result();
  const writeResult = client
    .writeReport(runtime, {
      receiver,
      report: reportResponse,
      gasConfig: { gasLimit },
    })
    .result();
  return { txHash: bytesToHex(assertWriteReportOk(writeResult)), txStatus: writeResult.txStatus };
}

function onKeeper(runtime: Runtime<WriterConfig>, client: EVMClient): string {
  const cfg = runtime.config;
  if (cfg.chainSelectorName !== "ethereum-testnet-sepolia-base-1") throw new Error("this workflow is Base Sepolia only");
  const nowSeconds = donNow(runtime);
  const calls = keeperWriteCalls(cfg);
  let results: ReturnType<typeof decodeAggregate3> | null = null;
  let error: string | undefined;
  try {
    const reply = readLatest(runtime, client, cfg.multicall3, encodeAggregate3(calls)).result();
    results = decodeAggregate3(bytesToHex(reply.data), calls.length);
  } catch (e) {
    error = failure(e).error;
  }
  const plan = planKeeperWrite(cfg, decodeKeeperWriteRead(cfg, results, error, nowSeconds), nowSeconds);
  runtime.log(plan.status + ": " + plan.detail.slice(0, 900));
  if (plan.status !== "WRITE" || !plan.report) return JSON.stringify({ ...plan, write: null });
  const write = writeReport(runtime, client, cfg.keeperAdapter, plan.report, cfg.gasLimit);
  const expected = decodeKeeperPokeReport(plan.report).nonce;
  assertNonceAdvanced(readLastNonce(runtime, client, cfg.keeperAdapter), expected);
  runtime.log(`keeper writeReport: ${write.txHash}`);
  return JSON.stringify({ ...plan, write });
}

const nonceAbi = parseAbi(["function lastNonce() view returns (uint64)"]);

function readLastNonce(runtime: Runtime<WriterConfig>, client: EVMClient, adapter: string): bigint {
  const reply = readLatest(runtime, client, adapter, encodeFunctionData({ abi: nonceAbi, functionName: "lastNonce" })).result();
  return decodeFunctionResult({ abi: nonceAbi, functionName: "lastNonce", data: bytesToHex(reply.data) }) as bigint;
}

function onRebalancer(runtime: Runtime<WriterConfig>, client: EVMClient): string {
  const cfg = runtime.config;
  if (cfg.chainSelectorName !== "ethereum-testnet-sepolia-base-1") throw new Error("this workflow is Base Sepolia only");
  const nowSeconds = donNow(runtime);
  const calls = rebalancerWriteCalls(cfg);
  let results: ReturnType<typeof decodeAggregate3> | null = null;
  let error: string | undefined;
  try {
    const reply = readLatest(runtime, client, cfg.multicall3, encodeAggregate3(calls)).result();
    results = decodeAggregate3(bytesToHex(reply.data), calls.length);
  } catch (e) {
    error = failure(e).error;
  }
  const tier = sentinelTierFromWrite(cfg, results, error, nowSeconds);
  const snapshot = decodeRebalancerWrite(cfg, results, error, nowSeconds, tier);
  const gated = planRebalancerGate(cfg, snapshot);
  if (gated.status !== "PREVIEW" || !gated.strategy || !gated.targetDebt || !gated.maxLossBps) {
    runtime.log(gated.status + ": " + gated.detail.slice(0, 900));
    return JSON.stringify({ ...gated, write: null });
  }

  let preview: { ok: true; reason: string } | { ok: false; error: string };
  try {
    const reply = readLatest(
      runtime,
      client,
      cfg.rebalancerAdapter,
      encodePreviewCall(gated.strategy, gated.targetDebt, gated.maxLossBps),
    ).result();
    preview = { ok: true, reason: decodePreviewReason(bytesToHex(reply.data)) };
  } catch (e) {
    preview = { ok: false, error: failure(e).error };
  }
  const plan = planRebalancerWrite(cfg, snapshot, gated, preview, nowSeconds);
  runtime.log(plan.status + ": " + plan.detail.slice(0, 900));
  if (plan.status !== "WRITE" || !plan.report) return JSON.stringify({ ...plan, write: null });
  const write = writeReport(runtime, client, cfg.rebalancerAdapter, plan.report, cfg.gasLimit);
  const expected = decodeRebalancerReport(plan.report).nonce;
  assertNonceAdvanced(readLastNonce(runtime, client, cfg.rebalancerAdapter), expected);
  runtime.log(`rebalancer writeReport: ${write.txHash}`);
  return JSON.stringify({ ...plan, write });
}

const initWorkflow = (config: WriterConfig) => {
  const cron = new CronCapability();
  const client = evmClientFor(config.chainSelectorName);
  return [
    handler(cron.trigger({ schedule: config.keeperSchedule }), (runtime: Runtime<WriterConfig>) => onKeeper(runtime, client)),
    handler(cron.trigger({ schedule: config.rebalancerSchedule }), (runtime: Runtime<WriterConfig>) => onRebalancer(runtime, client)),
  ];
};

export async function main() {
  const runner = await Runner.newRunner<WriterConfig>({ configSchema: writerConfigSchema });
  await runner.run(initWorkflow);
}
