/**
 * VeriYield CRE monitor (simulation only — do not deploy this workflow to a DON).
 *
 * One cron workflow, three config profiles:
 * - `monitor` (config.simulation.json, target simulation-settings): Chainlink USDC/USD, ETH/USD and
 *   native-token feeds on six chains, L2 sequencer uptime on Base/Arbitrum/OP, and Aave V3 USDC
 *   supply APY. Each chain is ONE Multicall3 aggregate3 read (CRE allows 15 EVM reads per run).
 * - `sepolia` (config.sepolia.json, target sepolia-settings): Base Sepolia testnet vault health,
 *   strategy wiring and backing (one Multicall3 read) plus guardian / allocator-guard / reporter /
 *   deposit-hook coverage (a second Multicall3 read; 2 of CRE's 15 reads).
 *
 * - `sepoliaV2` (config.sepolia-v2.json, target sepolia-v2-settings): the Base Sepolia v2 vault: the v1 vault,
 *   strategy, governance and flow checks pointed at v2, plus the feed as the deposit hook sees it, timelock
 *   delays and role holders, vault role masks and a debt-aware reporter check. ONE Multicall3 read (v2.ts).
 *
 * - `solana` (config.solana.json, target solana-settings): Chainlink Data Feeds on Solana mainnet,
 *   read-only through the CRE Solana capability (one getMultipleAccountsWithOpts read) and decoded
 *   fail-closed (solana.ts), plus an optional cross-check against the same pair on an EVM chain.
 *
 * Optional `alerting` (OFF in every committed config) POSTs a failing report to a user-owned relay
 * through the CRE HTTP capability. Disabled means no HTTP call is ever made.
 *
 * Every read is isolated: a failed read becomes a failing check with a clear detail; it never
 * aborts the run or hides other results.
 */
import {
  CronCapability,
  EVMClient,
  HTTPClient,
  type HTTPSendRequester,
  LAST_FINALIZED_BLOCK_NUMBER,
  LATEST_BLOCK_NUMBER,
  Runner,
  SolanaClient,
  bytesToBase64,
  bytesToHex,
  consensusIdenticalAggregation,
  encodeCallMsg,
  getNetwork,
  handler,
  solanaAddressToBytes,
  type Runtime,
} from "@chainlink/cre-sdk";
import { type Address, zeroAddress } from "viem";
import { ackFromStatus, type AlertDelivery, type AlertRequest, planAlert } from "./alerting";
import { configSchema, type Config, type MonitorConfig, type SepoliaConfig, type SepoliaV2Config, type SolanaConfig } from "./config";
import { buildMonitorReport, chainCalls, decodeChain, type ChainReadings } from "./monitor";
import { decimalsCall, decodeAggregate3, decodeFeed, encodeAggregate3, failure, latestRoundDataCall } from "./multicall";
import type { CheckEntry } from "./report";
import { buildSolanaReport, type EvmCrossReading, type SolanaAccountReading, type SolanaReads } from "./solana";
import { buildVaultReport } from "./vaultReport";
import { decodeSepolia, sepoliaCalls, sepoliaInputs } from "./sepolia";
import { decodeFlow, flowCalls, flowChecks } from "./flow";
import { decodeGovernance, governanceCalls, governanceChecks } from "./governance";
import { buildV2Report, v2Calls } from "./v2";
import { buildKeeperReport, keeperCalls, keeperTargetV2 } from "./keeperRead";
import { evaluateRebalancer } from "./rebalancer";
import { decodeRebalancer, rebalancerCalls, rebalancerTargetV2 } from "./rebalancerRead";
import { evaluateRebalancerExecute } from "./rebalancerExecute";

function evmClientFor(chainName: string): EVMClient {
  const network = getNetwork({ chainFamily: "evm", chainSelectorName: chainName });
  if (!network) throw new Error(`Unknown CRE chain name: ${chainName}`);
  return new EVMClient(network.chainSelector.selector);
}

function readView(
  runtime: Runtime<Config>,
  client: EVMClient,
  to: string,
  data: `0x${string}`,
  block: "finalized" | "latest" = "finalized",
) {
  return client.callContract(runtime, {
    call: encodeCallMsg({ from: zeroAddress, to: to as Address, data }),
    blockNumber: block === "latest" ? LATEST_BLOCK_NUMBER : LAST_FINALIZED_BLOCK_NUMBER,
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

  const nowSeconds = Math.floor(runtime.now().getTime() / 1000);
  const report = buildMonitorReport(cfg, readings, nowSeconds);
  for (const c of report.chains) runtime.log(`chain ${c.label} (${c.chainId}): ${c.passed}/${c.total} passed, severity ${c.severity}`);
  logReport(runtime, "VeriYield Chainlink monitor", report);
  // CRE handler results must be serializable; return the report as a JSON string.
  return JSON.stringify({ ...report, alertDelivery: deliverAlert(runtime, "monitor", report, nowSeconds) });
};

const startRead = (
  runtime: Runtime<Config>,
  chainName: string,
  to: string,
  data: `0x${string}`,
  block: "finalized" | "latest",
) => {
  try {
    return { promise: readView(runtime, evmClientFor(chainName), to, data, block), error: undefined as string | undefined };
  } catch (e) {
    return { promise: undefined, error: errText(e) };
  }
};

const finishRead = (pending: { promise?: ReturnType<typeof readView>; error?: string }, expected: number) => {
  if (!pending.promise) return { results: null, error: pending.error };
  try {
    return { results: decodeAggregate3(bytesToHex(pending.promise.result().data), expected), error: undefined as string | undefined };
  } catch (e) {
    return { results: null, error: errText(e) };
  }
};

const runSepolia = (runtime: Runtime<Config>, cfg: SepoliaConfig) => {
  const block = cfg.readBlock ?? "finalized";
  // Start every independent Multicall3 read first, then resolve each one in its own try/catch.
  const calls = sepoliaCalls(cfg);
  const vaultPending = startRead(runtime, cfg.chainName, cfg.multicall3, encodeAggregate3(calls), block);
  const govCalls = governanceCalls(cfg);
  const govPending = govCalls.length > 0 ? startRead(runtime, cfg.chainName, cfg.multicall3, encodeAggregate3(govCalls), block) : null;
  const flowCallList = flowCalls(cfg);
  const flowPending = flowCallList.length > 0 ? startRead(runtime, cfg.chainName, cfg.multicall3, encodeAggregate3(flowCallList), block) : null;

  const vaultRead = finishRead(vaultPending, calls.length);
  const decoded = vaultRead.results ? decodeSepolia(vaultRead.results) : decodeSepolia(null, vaultRead.error);
  const nowSeconds = Math.floor(runtime.now().getTime() / 1000);

  // Second isolated multicall: guardian / allocator guard / reporter / hook coverage. If it fails,
  // its checks fail with the reason; the first multicall's results are unaffected.
  let extraChecks: CheckEntry[] = [];
  if (govPending) {
    const govRead = finishRead(govPending, govCalls.length);
    const gov = govRead.results ? decodeGovernance(govRead.results) : decodeGovernance(null, govRead.error);
    extraChecks = governanceChecks(cfg, gov, nowSeconds);
  }

  // Third isolated multicall: flow reconciliation (idle vs cash, share maths, seed, withdraw liquidity, read lag).
  if (flowPending) {
    const flowRead = finishRead(flowPending, flowCallList.length);
    const flow = flowRead.results ? decodeFlow(flowRead.results) : decodeFlow(null, flowRead.error);
    extraChecks = [...extraChecks, ...flowChecks(cfg, flow, nowSeconds)];
  }

  const report = buildVaultReport({ ...sepoliaInputs(cfg, decoded, nowSeconds), extraChecks });
  logReport(runtime, "VeriYield Base Sepolia vault verification", report);
  return JSON.stringify({ ...report, alertDelivery: deliverAlert(runtime, "sepolia", report, nowSeconds) });
};

const runSepoliaV2 = (runtime: Runtime<Config>, cfg: SepoliaV2Config) => {
  // ONE Multicall3 aggregate3 read (1 of CRE's 15): feed, vault, strategy, hook, governance, flow, role manager,
  // timelocks and role holders for the v2 vault. Each sub-call decodes on its own (v2.ts).
  const calls = v2Calls(cfg);
  const block = cfg.readBlock ?? "finalized";
  const v2Pending = startRead(runtime, cfg.chainName, cfg.multicall3, encodeAggregate3(calls), block);
  const keeperTarget = cfg.keeper ? keeperTargetV2(cfg) : null;
  const kCalls = keeperTarget && cfg.keeper ? keeperCalls(keeperTarget, cfg.keeper) : [];
  const keeperPending = kCalls.length > 0 ? startRead(runtime, cfg.chainName, cfg.multicall3, encodeAggregate3(kCalls), block) : null;
  const rebalancerTarget = cfg.rebalancer && cfg.rebalancerExecute ? rebalancerTargetV2(cfg, cfg.rebalancer) : null;
  const rCalls = rebalancerTarget ? rebalancerCalls(rebalancerTarget) : [];
  const rebalancerPending = rCalls.length > 0 ? startRead(runtime, cfg.chainName, cfg.multicall3, encodeAggregate3(rCalls), block) : null;

  const v2Read = finishRead(v2Pending, calls.length);
  const results = v2Read.results;
  const error = v2Read.error;
  const nowSeconds = Math.floor(runtime.now().getTime() / 1000);
  const report = buildV2Report(cfg, results, error, nowSeconds);
  logReport(runtime, "VeriYield Base Sepolia v2 vault verification", report);
  if (report.sentinel) {
    // Agent 1 (Risk & Depeg Sentinel): tier and UNSIGNED guardian proposals. Nothing is signed or sent.
    runtime.log(("sentinel " + report.sentinel.tier + ": " + report.sentinel.summary).slice(0, 900));
    for (const p of report.sentinel.proposals) runtime.log(("  proposal [" + p.tier + "] " + p.id + " to " + p.target + " (unsigned, broadcast false)").slice(0, 900));
  }
  if (cfg.keeper) {
    // Agent 2 (Keeper / Reporter): a SECOND isolated Multicall3 read (2 of CRE's 15) that reads the Reporter, vault
    // and strategy and simulates the three Reporter calls with eth_call. It proposes UNSIGNED Reporter calls only.
    // A failed read becomes "read failed, nothing due"; it never changes the checks, verdict or sentinel above.
    const kRead = keeperPending ? finishRead(keeperPending, kCalls.length) : { results: null, error: "keeper read was not started" };
    report.keeper = buildKeeperReport(keeperTarget!, cfg.keeper, kRead.results, kRead.error, nowSeconds, report.sentinel?.tier ?? null);
    runtime.log(report.keeper.summary.slice(0, 900));
    for (const d of report.keeper.due) runtime.log(("  due " + d.action + " to " + d.to + " data " + d.calldata + " (unsigned, broadcast false): " + d.code).slice(0, 900));
  }
  if (cfg.rebalancer && cfg.rebalancerExecute) {
    // Agent 3A proposal plus Agent 3B execute encoding. One extra Multicall3 read. writeReport is never called.
    const rRead = rebalancerPending ? finishRead(rebalancerPending, rCalls.length) : { results: null, error: "rebalancer read was not started" };
    const snapshot = decodeRebalancer(rebalancerTarget!, rRead.results, rRead.error, nowSeconds, report.sentinel?.tier ?? null);
    const proposal = evaluateRebalancer(snapshot, cfg.rebalancer);
    const execute = evaluateRebalancerExecute(snapshot, proposal, cfg.rebalancerExecute, null);
    (report as { rebalancer?: unknown; rebalancerExecute?: unknown }).rebalancer = proposal;
    (report as { rebalancerExecute?: unknown }).rebalancerExecute = execute;
    runtime.log(("3b " + (execute.hold?.code ?? "encoded") + " sent false executeEnabled " + execute.executeEnabled).slice(0, 900));
  }
  return JSON.stringify({ ...report, alertDelivery: deliverAlert(runtime, "sepoliaV2", report, nowSeconds) });
};

const runSolana = (runtime: Runtime<Config>, cfg: SolanaConfig) => {
  // One Solana read (getMultipleAccountsWithOpts, consensus-verified by the Solana capability DON) for
  // every feed's Transmissions account. Any failure becomes failing checks with the reason.
  let reads: SolanaReads;
  try {
    const net = getNetwork({ chainFamily: "solana", chainSelectorName: cfg.chainName });
    if (!net) throw new Error(`Unknown CRE chain name: ${cfg.chainName}`);
    if (String(net.chainSelector.selector) !== cfg.chainSelector) {
      throw new Error(`chainSelector ${cfg.chainSelector} does not match ${cfg.chainName} (${net.chainSelector.selector})`);
    }
    const reply = new SolanaClient(net.chainSelector.selector)
      .getMultipleAccountsWithOpts(runtime, {
        accounts: cfg.feeds.map((f) => bytesToBase64(solanaAddressToBytes(f.transmissionsAccount))),
        opts: {
          // The accounts are 248 bytes; base64 is also required above 128 bytes.
          encoding: "ENCODING_TYPE_BASE64",
          commitment: cfg.commitment === "confirmed" ? "COMMITMENT_TYPE_CONFIRMED" : "COMMITMENT_TYPE_FINALIZED",
        },
      })
      .result();
    if (reply.value.length !== cfg.feeds.length) throw new Error(`Solana returned ${reply.value.length} accounts, expected ${cfg.feeds.length}`);
    const accounts: SolanaAccountReading[] = reply.value.map((w) => {
      const a = w.account;
      if (!a) return null;
      // Only raw (base64-decoded) bytes are decoded; any other encoding yields an empty body and fails closed.
      return { owner: a.owner, data: a.data?.body.case === "raw" ? a.data.body.value : new Uint8Array(0), lamports: a.lamports };
    });
    reads = { accounts };
  } catch (e) {
    reads = { accounts: null, error: errText(e) };
  }

  // Optional cross-check: the same pair on an EVM chain, one Multicall3 read per entry.
  const evm: (EvmCrossReading | undefined)[] = (cfg.crossChecks ?? []).map((c) => {
    try {
      const calls = [latestRoundDataCall(c.feed as `0x${string}`), decimalsCall(c.feed as `0x${string}`)];
      const reply = readView(runtime, evmClientFor(c.chainName), c.multicall3, encodeAggregate3(calls)).result();
      const results = decodeAggregate3(bytesToHex(reply.data), calls.length);
      const f = decodeFeed(results[0], results[1]);
      return f.ok ? { ok: true as const, answer: f.answer, updatedAt: f.updatedAt, decimals: f.decimals } : { ok: false as const, error: f.error };
    } catch (e) {
      return { ok: false as const, error: errText(e) };
    }
  });

  const nowSeconds = Math.floor(runtime.now().getTime() / 1000);
  const report = buildSolanaReport(cfg, reads, evm, nowSeconds);
  logReport(runtime, "VeriYield Solana Data Feeds", report);
  return JSON.stringify({ ...report, alertDelivery: deliverAlert(runtime, "solana", report, nowSeconds) });
};

/** POST one alert to the configured relay; every node must reach the same small acknowledgement. */
const postAlert = (sender: HTTPSendRequester, request: AlertRequest): string => {
  const response = sender
    .sendRequest({
      url: request.url,
      method: request.method,
      multiHeaders: Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k, { values: [v] }])),
      body: bytesToBase64(new TextEncoder().encode(request.bodyText)),
      cacheSettings: request.cacheSettings,
    })
    .result();
  return ackFromStatus(response.statusCode);
};

const deliverAlert = (
  runtime: Runtime<Config>,
  profile: string,
  report: Parameters<typeof planAlert>[2],
  nowSeconds: number,
): AlertDelivery => {
  const plan = planAlert(runtime.config.alerting, profile, report, nowSeconds);
  if (!plan.send) return { status: plan.status, detail: plan.reason };
  try {
    const ack = new HTTPClient()
      .sendRequest(runtime, postAlert, consensusIdenticalAggregation<string>())(plan.request)
      .result();
    const delivery: AlertDelivery = ack === "accepted"
      ? { status: "sent", detail: `relay accepted ${plan.payload.severity} alert ${plan.payload.dedupeKey.slice(0, 10)}` }
      : { status: "failed", detail: `relay ${ack}` };
    runtime.log(`alert delivery: ${delivery.status} (${delivery.detail})`);
    return delivery;
  } catch (e) {
    // Delivery problems never fail the run or hide the report.
    const delivery: AlertDelivery = { status: "failed", detail: errText(e) };
    runtime.log(`alert delivery: failed (${delivery.detail})`);
    return delivery;
  }
};

export const onCronTrigger = (runtime: Runtime<Config>) => {
  const config = runtime.config;
  if (config.sepolia) return runSepolia(runtime, config.sepolia);
  if (config.sepoliaV2) return runSepoliaV2(runtime, config.sepoliaV2);
  if (config.solana) return runSolana(runtime, config.solana);
  if (config.monitor) return runMonitor(runtime, config.monitor);
  throw new Error('config must contain "monitor", "sepolia", "sepoliaV2" or "solana"');
};

const initWorkflow = (config: Config) => {
  const cron = new CronCapability();
  return [handler(cron.trigger({ schedule: config.cronSchedule }), onCronTrigger)];
};

export async function main() {
  const runner = await Runner.newRunner<Config>({ configSchema });
  await runner.run(initWorkflow);
}
