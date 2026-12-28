/**
 * CRE keeper write workflow (simulation only until Kevin approves deploy).
 *
 * Cron every 12h → read TestnetKeeper.preview and VeriYieldCreKeeperAdapter nonce
 * state at the latest block → encode the action-4 poke with creKeeperReport.ts →
 * runtime.report(prepareReportRequest(encoded)) and EVM writeReport to the adapter
 * on Base Sepolia, gasLimit "950000".
 *
 * The adapter is not deployed. config.adapter defaults to null. A missing adapter
 * returns SKIP and does not call writeReport, so `cre workflow simulate` exits 0.
 * Never pass --broadcast from this repo. Deploy needs CRE deploy access and Kevin's approval.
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
import { type Address, zeroAddress } from "viem";
import { decodeAggregate3, encodeAggregate3, failure } from "../peg-rate-verification/multicall";
import {
  decodeKeeperWriteRead,
  keeperWriteCalls,
  keeperWriteConfigSchema,
  planKeeperWrite,
  type KeeperWriteConfig,
} from "./keeperWrite";
import { assertWriteReportOk } from "./writeReportCheck";

function evmClientFor(chainName: string): EVMClient {
  const network = getNetwork({ chainFamily: "evm", chainSelectorName: chainName });
  if (!network) throw new Error(`Unknown CRE chain name: ${chainName}`);
  return new EVMClient(network.chainSelector.selector);
}

/** Latest block only. Finalized Base Sepolia blocks trail by about 23 minutes and would stale the nonce. */
function readLatest(
  runtime: Runtime<KeeperWriteConfig>,
  client: EVMClient,
  to: string,
  data: `0x${string}`,
) {
  return client.callContract(runtime, {
    call: encodeCallMsg({ from: zeroAddress, to: to as Address, data }),
    blockNumber: LATEST_BLOCK_NUMBER,
  });
}

const onCron = (runtime: Runtime<KeeperWriteConfig>): string => {
  const cfg = runtime.config;
  if (cfg.chainSelectorName !== "ethereum-testnet-sepolia-base-1") {
    throw new Error("this workflow is Base Sepolia only");
  }
  // DON time, never Date.now(). Report expiry is readAt + reportExpirySeconds inside the encoder.
  const nowSeconds = Math.floor(runtime.now().getTime() / 1000);
  const calls = keeperWriteCalls(cfg);
  let pending: ReturnType<typeof readLatest> | undefined;
  let startError: string | undefined;
  try {
    pending = readLatest(runtime, evmClientFor(cfg.chainSelectorName), cfg.multicall3, encodeAggregate3(calls));
  } catch (e) {
    startError = failure(e).error;
  }
  let results: ReturnType<typeof decodeAggregate3> | null = null;
  let error = startError;
  if (pending) {
    try {
      results = decodeAggregate3(bytesToHex(pending.result().data), calls.length);
    } catch (e) {
      error = failure(e).error;
    }
  }
  const read = decodeKeeperWriteRead(cfg, results, error, nowSeconds);
  const plan = planKeeperWrite(cfg, read);
  runtime.log(plan.status + ": " + plan.detail.slice(0, 900));

  if (plan.status !== "WRITE" || !plan.report || !cfg.adapter) {
    return JSON.stringify({ ...plan, write: null });
  }

  const reportResponse = runtime.report(prepareReportRequest(plan.report)).result();

  const writeResult = evmClientFor(cfg.chainSelectorName)
    .writeReport(runtime, {
      receiver: cfg.adapter,
      report: reportResponse,
      gasConfig: { gasLimit: cfg.gasLimit },
    })
    .result();

  const txHash = bytesToHex(assertWriteReportOk(writeResult));
  runtime.log(`writeReport simulated or submitted: ${txHash}`);
  return JSON.stringify({ ...plan, write: { txHash, txStatus: writeResult.txStatus } });
};

const initWorkflow = (config: KeeperWriteConfig) => {
  const cron = new CronCapability();
  return [handler(cron.trigger({ schedule: config.schedule }), onCron)];
};

export async function main() {
  const runner = await Runner.newRunner<KeeperWriteConfig>({ configSchema: keeperWriteConfigSchema });
  await runner.run(initWorkflow);
}
