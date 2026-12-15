/**
 * Command line for Agent 3A, the Rebalancer (npm run rebalancer:propose; ../scripts/rebalancer-propose.ts).
 *
 * PROPOSE-ONLY. Reads the Base Sepolia v2 vault (the v2 check read, for the Agent 1 sentinel tier, then the rebalancer
 * read) or a built-in fixture scenario, runs rebalancer.ts and prints a JSON (or markdown) decision report: per lane a
 * proposal (a CRE report encoded for VeriYieldCreReceiver, creReport.ts) or a hold with its reason code. --log appends
 * one decision-log line per lane (JSON Lines). Nothing is written on chain, signed or sent: there is no signer and no
 * writeReport. --execute / --broadcast / --send / --sign / --private-key are refused with exit 3. All I/O is injected.
 *
 * Exit codes: 0 the run completed (whether or not something is proposed), 3 the runner could not run (bad flag/config).
 */
import { isAddress } from "viem";
import { configSchema, type SepoliaV2Config } from "./config";
import { BASE_SEPOLIA_CHAIN_SELECTOR } from "./creReport";
import { V2_NOW, answerV2, liveV2State, v2Cfg as fixtureCfg, withV2, type V2State } from "./fixtures.v2";
import { httpTransport, type RpcMap, type Transport } from "./live";
import { type CallResult, decodeAggregate3, encodeAggregate3, errorText } from "./multicall";
import { type RebalancerPolicy, type RebalancerResult, REBALANCER_NOTICE, rebalancerMarkdown } from "./rebalancer";
import { type RebalancerTarget, buildRebalancerReport, rebalancerCalls, rebalancerTargetV2 } from "./rebalancerRead";
import type { Tier } from "./sentinel";
import { buildV2Report, v2Calls } from "./v2";

export const REBALANCER_RUN_SCHEMA = "veriyield.rebalancer.run/v1";
export const DECISION_LOG_SCHEMA = "veriyield.agent-decision/v1";

export type RebalancerCliDeps = {
  transport?: Transport;
  readText: (path: string) => string;
  writeText: (path: string, text: string) => void;
  appendText: (path: string, text: string) => void;
  now?: () => number;
  out: (s: string) => void;
  err: (s: string) => void;
};

const U = 1_000_000n;
/** TEST-ONLY addresses for fixture scenarios (nothing is deployed there). Same receiver address as the golden vectors. */
export const FIXTURE_RECEIVER = "0x00000000000000000000000000000000000C4E01";
export const FIXTURE_TRADING = "0x0000000000000000000000000000000000007A01";
const G = fixtureCfg.governance!;
const S = fixtureCfg.vault.strategy!;

/** A vault with its own split of idle and Aave debt, reported 1 h ago (so Agent 1 does not flag REPORT_STALE). */
const vault = (idle: bigint, debt: bigint, base: V2State = liveV2State()): V2State =>
  withV2({ vault: { totalAssets: idle + debt, totalSupply: idle + debt, idle, debt, cash: idle }, strategy: { totalAssets: debt, currentDebt: debt, aTokenBalance: debt, lastReportAgoSeconds: 3_600 }, reporter: { lastReportAgoSeconds: 3_600 } }, base);
const receiver = (patch: Partial<NonNullable<V2State["creReceiver"]>> = {}, allocator = true) => (st: V2State): V2State => ({
  ...st,
  creReceiver: { address: FIXTURE_RECEIVER, lastNonce: 4n, highestSeenNonce: 6n, maxNonceGap: 1000n, paused: false, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, strategy: FIXTURE_TRADING, guard: G.allocatorGuard, ...patch },
  allocatorGuard: { ...st.allocatorGuard, extraAllocators: allocator ? [FIXTURE_RECEIVER] : [] },
});
/** 10,000 USDC trading strategy: 1 WETH at ETH/USD 3,000 (USDC/USD from the v2 state), the rest idle. */
const trading = (patch: { breaker?: boolean; heldWeth?: bigint; maxExposureBps?: bigint; ethAge?: number } = {}) => (st: V2State): V2State => {
  const held = patch.heldWeth ?? 1_000_000_000_000_000_000n;
  return {
    ...st,
    ethFeed: { answer: 300_000_000_000n, ageSeconds: patch.ethAge ?? 600, decimals: 8 },
    trading: {
      address: FIXTURE_TRADING, shutdown: false, traders: [FIXTURE_RECEIVER],
      position: { idleUsdc: 7_000n * U, heldWeth: held, oracleNav: 7_000n * U + (held * 3_000n * U) / 1_000_000_000_000_000_000n, remainingTurnover: 5_000n * U, nextTradeTime: 0n, highWaterMark: 1_000_000_000_000_000_000n, breakerTripped: patch.breaker ?? false },
      limits: { maxTradeAbs: 1_000n * U, turnoverAbs: 5_000n * U, maxExposureBps: patch.maxExposureBps ?? 5_000n, cooldown: 3_600n, maxSlippageBps: 100n, maxDrawdownBps: 1_000n, ethStaleAfter: 3_900n, usdcStaleAfter: 90_000n },
    },
  };
};
const pipe = (st: V2State, ...fs: ((s: V2State) => V2State)[]) => fs.reduce((a, f) => f(a), st);

export type Scenario = { about: string; state: () => V2State; receiver?: boolean; trading?: boolean };

/** Built-in v2 scenarios (no network). "live-9dec" is the real v2 state read on 9 Dec 2026. */
export const REBALANCER_SCENARIOS: Record<string, Scenario> = {
  "live-9dec": { about: "the live v2 state on 9 Dec 2026 (60 USDC idle, no debt, no receiver): setTargetDebt 0 -> 15 proposed (24h budget), payload only", state: () => liveV2State() },
  "with-receiver": { about: "same vault with a receiver (lastNonce 4, highestSeenNonce 6): full report, nonce 7, deliverable", state: () => pipe(liveV2State(), receiver()), receiver: true },
  "receiver-not-allocator": { about: "receiver without the guard's allocator role: proposed but not deliverable", state: () => pipe(liveV2State(), receiver({}, false)), receiver: true },
  "receiver-paused": { about: "receiver paused by the guardian: proposed but not deliverable", state: () => pipe(liveV2State(), receiver({ paused: true })), receiver: true },
  "watch-tier": { about: "USDC/USD 0.9940 (sentinel WATCH): still proposes", state: () => withV2({ feed: { answer: 99_400_000n } }, liveV2State()) },
  "warning-hold": { about: "USDC/USD 0.9890 (sentinel WARNING): no proposal, still reported", state: () => withV2({ feed: { answer: 98_900_000n } }, liveV2State()) },
  "critical-hold": { about: "USDC/USD 0.9750 (sentinel CRITICAL): no proposal", state: () => withV2({ feed: { answer: 97_500_000n } }, liveV2State()) },
  cooldown: { about: "the guard moved this strategy 600 s ago (cooldown 3,600 s): hold with the next time", state: () => withV2({ allocatorGuard: { lastMoveAgoSeconds: 600 } }, liveV2State()) },
  "epoch-exhausted": { about: "15 USDC already moved this epoch (25% of 60): hold until the epoch rolls", state: () => withV2({ allocatorGuard: { movedThisEpoch: 15n * U } }, liveV2State()) },
  "within-band": { about: "50,000 USDC vault, 25,000 already in the strategy (= the 50% target): hold", state: () => vault(25_000n * U, 25_000n * U) },
  "small-move": { about: "50,000 USDC vault, 24,800 in the strategy: the 200 USDC gap is under the 500 USDC minimum move", state: () => vault(25_200n * U, 24_800n * U) },
  "decrease-to-target": { about: "50,000 USDC vault, 35,000 in the strategy: setTargetDebt down to 25,000 (maxLossBps 1)", state: () => vault(15_000n * U, 35_000n * U) },
  "over-cap": { about: "50,000 USDC vault, 45,000 in the strategy (cap 80% = 40,000): Agent 1 says WARNING (DEBT_OVER_ALLOCATOR_CAP), so the OVER_CAP decrease is held", state: () => vault(5_000n * U, 45_000n * U) },
  "no-room": { about: "vault idle is already at the idle floor + buffer (the rest of the debt sits elsewhere): no room to increase", state: () => withV2({ vault: { totalAssets: 50_000n * U, totalSupply: 50_000n * U, idle: 12_500n * U, cash: 12_500n * U, debt: 37_500n * U } }, vault(12_500n * U, 10_000n * U)) },
  impaired: { about: "strategy holds 9,995 against 10,000 booked (5 bps, under Agent 1's loss tiers): hold until the loss is reported (Agent 2)", state: () => withV2({ strategy: { totalAssets: 9_995n * U, aTokenBalance: 9_995n * U } }, vault(40_000n * U, 10_000n * U)) },
  "vault-shutdown": { about: "the vault is shut down (Agent 1 CRITICAL): hold", state: () => withV2({ vault: { shutdown: true } }, liveV2State()) },
  "strategy-shutdown": { about: "the strategy is shut down: hold", state: () => withV2({ strategy: { shutdown: true } }, liveV2State()) },
  "not-approved": { about: "AllocatorGuard has not approved the strategy: hold", state: () => withV2({ allocatorGuard: { approved: false } }, liveV2State()) },
  inactive: { about: "the strategy is not active in the vault: hold", state: () => withV2({ strategy: { inactive: true } }, liveV2State()) },
  "post133-guard": { about: "a guard built by #133 (configs() has maxLossBps 5) and a decrease: maxLossBps min(1, 5)", state: () => withV2({ allocatorGuard: { maxLossBps: 5n } }, vault(15_000n * U, 35_000n * U)) },
  "trading-breaker": { about: "trading strategy with 1 WETH and its drawdown breaker set: flattenToUSDC proposed (with receiver)", state: () => pipe(liveV2State(), receiver(), trading({ breaker: true })), receiver: true, trading: true },
  "trading-exposure": { about: "trading strategy at 30% WETH with a 20% exposure cap: flattenToUSDC proposed", state: () => pipe(liveV2State(), receiver(), trading({ maxExposureBps: 2_000n })), receiver: true, trading: true },
  "trading-within": { about: "trading strategy at 30% WETH inside a 50% cap, breaker off: no flatten", state: () => pipe(liveV2State(), receiver(), trading()), receiver: true, trading: true },
  "trading-eth-stale": { about: "breaker set but ETH/USD older than the strategy's ethStaleAfter: hold (FEED_STALE)", state: () => pipe(liveV2State(), receiver(), trading({ breaker: true, ethAge: 4_000 })), receiver: true, trading: true },
  "rpc-down": { about: "every read fails", state: () => withV2({ down: "rpc down (fixture)" }, liveV2State()) },
};

export const REBALANCER_USAGE = "rebalancer:propose - Agent 3A Rebalancer (PROPOSE-ONLY dry run; encodes CRE reports, sends nothing)\n\n" +
  "  --mode live|fixture         live (default): eth_calls to Base Sepolia v2; fixture: a built-in scenario, no network\n" +
  "  --scenario <name>           fixture scenario (default live-9dec): " + Object.keys(REBALANCER_SCENARIOS).join(", ") + "\n" +
  "  --config <file>             v2 profile config (default config.sepolia-v2.json; must have a rebalancer block)\n" +
  "  --receiver <address>        live: read this VeriYieldCreReceiver for the nonce and encode full reports (default: config)\n" +
  "  --trading-strategy <addr>   live: also read this bounded trading strategy (default: config)\n" +
  "  --rpc <url>[,<url>]         override the Base Sepolia endpoints (public RPC; never put an API key here)\n" +
  "  --out <file>                also write the JSON report there\n" +
  "  --log <file>                append one decision-log line per lane (JSON Lines, " + DECISION_LOG_SCHEMA + ")\n" +
  "  --markdown                  print markdown instead of JSON\n" +
  "  --dry-run                   the default and only mode (accepted for clarity)\n" +
  "Refused (exit 3): --execute, --broadcast, --send, --sign, --private-key (no signer exists; see docs/agent-3a-rebalancer.md).\n" +
  "Exit code: 0 run completed, 3 runner error.";

type Parsed = { mode: "live" | "fixture"; scenario: string; config?: string; receiver?: string; tradingStrategy?: string; rpc?: string[]; out?: string; log?: string; markdown: boolean; help: boolean };

export const REFUSED_FLAGS = ["--execute", "--broadcast", "--send", "--sign", "--private-key"] as const;
const REFUSED = new Set<string>(REFUSED_FLAGS);

export function parseRebalancerArgs(argv: string[]): Parsed {
  const p: Parsed = { mode: "live", scenario: "live-9dec", markdown: false, help: false };
  // Refusals first, wherever they appear, so "--help --broadcast" is still refused.
  for (const a of argv) if (REFUSED.has(a.split("=")[0]!)) throw new Error(a + " is not supported: rebalancer:propose is propose-only and never signs or sends");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(a + " needs a value");
      i += 1;
      return v;
    };
    if (a === "--help" || a === "-h") p.help = true;
    else if (a === "--dry-run") continue;
    else if (a === "--mode") {
      const m = val();
      if (m !== "live" && m !== "fixture") throw new Error("--mode must be live or fixture");
      p.mode = m;
    } else if (a === "--scenario") p.scenario = val();
    else if (a === "--config") p.config = val();
    else if (a === "--receiver") p.receiver = val();
    else if (a === "--trading-strategy") p.tradingStrategy = val();
    else if (a === "--rpc") p.rpc = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--out") p.out = val();
    else if (a === "--log") p.log = val();
    else if (a === "--markdown") p.markdown = true;
    else throw new Error("unknown flag " + a);
  }
  if (p.mode === "fixture") {
    if (!REBALANCER_SCENARIOS[p.scenario]) throw new Error("unknown scenario " + p.scenario + " (have: " + Object.keys(REBALANCER_SCENARIOS).join(", ") + ")");
    if (p.receiver || p.tradingStrategy) throw new Error("--receiver / --trading-strategy are for --mode live (fixture scenarios bring their own)");
  }
  for (const [flag, v] of [["--receiver", p.receiver], ["--trading-strategy", p.tradingStrategy]] as const) {
    if (v !== undefined && (!isAddress(v, { strict: false }) || /^0x0{40}$/i.test(v))) throw new Error(flag + " must be a non-zero address");
  }
  if (p.rpc && p.rpc.some((u) => !/^https:\/\//.test(u))) throw new Error("--rpc URLs must be https://");
  return p;
}

export type RebalancerRunReport = {
  schema: typeof REBALANCER_RUN_SCHEMA;
  generatedAt: string;
  mode: "live-rpc" | "fixture";
  scenario: string | null;
  chain: string;
  summary: string;
  monitor: { severity: string; summary: string } | null;
  rebalancer: RebalancerResult;
  dryRun: true;
  broadcast: false;
  notice: string;
};

export type DecisionLogEntry = {
  schema: typeof DECISION_LOG_SCHEMA;
  /** epoch milliseconds (the agent-activity/v1 convention) */
  timestamp: number;
  agent: "agent-3a-rebalancer";
  mode: "live-rpc" | "fixture";
  scenario: string | null;
  chainId: number;
  label: string;
  blockNumber: string | null;
  sentinelTier: Tier | null;
  lane: "allocation" | "trading";
  decision: "propose" | "hold";
  code: string;
  detail: string;
  action: string | null;
  nonce: string | null;
  /** decimal USDC strings (or null), the agent-activity/v1 convention */
  amounts: { currentDebt: string | null; targetDebt: string | null; minUsdcOut: string | null };
  payload: string | null;
  report: string | null;
  deliverable: boolean | null;
  sent: false;
};

export function decisionLogEntries(r: RebalancerRunReport, chainId: number, nowMs: number): DecisionLogEntry[] {
  const reb = r.rebalancer;
  return reb.lanes.map((l) => {
    const p = l.proposal;
    const minOut = p && p.args.minUsdcOut != null ? String(p.args.minUsdcOut) : null;
    return {
      schema: DECISION_LOG_SCHEMA, timestamp: nowMs, agent: "agent-3a-rebalancer", mode: r.mode, scenario: r.scenario, chainId, label: reb.label, blockNumber: reb.blockNumber,
      sentinelTier: reb.sentinelTier, lane: l.lane, decision: p ? "propose" : "hold", code: p ? p.code : l.hold!.code, detail: p ? p.detail : l.hold!.detail,
      action: p ? p.action : null, nonce: p ? p.nonce : null,
      amounts: { currentDebt: p && p.args.currentDebtUsdc != null ? String(p.args.currentDebtUsdc) : l.lane === "allocation" ? ((reb.facts.currentDebt as string | undefined) ?? null) : null, targetDebt: p && p.args.targetDebtUsdc != null ? String(p.args.targetDebtUsdc) : null, minUsdcOut: minOut == null ? null : (Number(BigInt(minOut)) / 1e6).toFixed(6) },
      payload: p ? p.payload : null, report: p ? p.report : null, deliverable: p ? p.deliverable : null, sent: false,
    };
  });
}

const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

export async function runRebalancerCli(argv: string[], deps: RebalancerCliDeps, baseDir: string): Promise<number> {
  let args: Parsed;
  let v2: SepoliaV2Config;
  let policy: RebalancerPolicy;
  try {
    args = parseRebalancerArgs(argv);
    if (args.help) {
      deps.out(REBALANCER_USAGE + "\n");
      return 0;
    }
    if (args.mode === "fixture" && !args.config) v2 = fixtureCfg;
    else {
      const path = args.config ?? baseDir + "/config.sepolia-v2.json";
      const parsed = configSchema.parse(JSON.parse(deps.readText(path)));
      if (!parsed.sepoliaV2) throw new Error(path + " is not a sepoliaV2 profile config");
      v2 = parsed.sepoliaV2;
    }
    if (!v2.rebalancer) throw new Error("the v2 config has no rebalancer block");
    policy = v2.rebalancer;
  } catch (e) {
    deps.err("rebalancer:propose: " + errorText(e) + "\n\n" + REBALANCER_USAGE + "\n");
    return 3;
  }

  let nowSeconds: number;
  let read: (calls: ReturnType<typeof v2Calls>, block: "finalized" | "latest") => Promise<CallResult[]>;
  let target: RebalancerTarget;
  if (args.mode === "fixture") {
    const sc = REBALANCER_SCENARIOS[args.scenario]!;
    const state = sc.state();
    nowSeconds = state.now;
    read = async (calls) => answerV2(calls, state);
    target = rebalancerTargetV2(v2, policy, { receiver: sc.receiver ? FIXTURE_RECEIVER : null, tradingStrategy: sc.trading ? FIXTURE_TRADING : null });
  } else {
    nowSeconds = Math.floor((deps.now ? deps.now() : Date.now()) / 1000);
    const rpcs: RpcMap | undefined = args.rpc ? { [v2.chainName]: args.rpc } : undefined;
    const t = deps.transport ?? httpTransport(rpcs ? { rpcs } : {});
    read = async (calls, block) => decodeAggregate3(await t.evmCall(v2.chainName, v2.multicall3, encodeAggregate3(calls), block), calls.length);
    target = rebalancerTargetV2(v2, policy, { ...(args.receiver ? { receiver: args.receiver } : {}), ...(args.tradingStrategy ? { tradingStrategy: args.tradingStrategy } : {}) });
  }

  // The v2 check read first (for the Agent 1 sentinel tier), then the rebalancer read.
  const checkCalls = v2Calls(v2);
  let checkResults: CallResult[] | null = null;
  let checkError: string | undefined;
  try {
    checkResults = await read(checkCalls, v2.readBlock ?? "finalized");
  } catch (e) {
    checkError = errorText(e);
  }
  const monitor = buildV2Report(v2, checkResults, checkError, nowSeconds);
  const calls = rebalancerCalls(target);
  let results: CallResult[] | null = null;
  let error: string | undefined;
  try {
    results = await read(calls, target.readBlock);
  } catch (e) {
    error = errorText(e);
  }
  const { markdown: _md, ...reb } = buildRebalancerReport(target, policy, results, error, nowSeconds, monitor.sentinel?.tier ?? null);
  const nowMs = deps.now ? deps.now() : Date.now();
  const report: RebalancerRunReport = {
    schema: REBALANCER_RUN_SCHEMA,
    generatedAt: new Date(nowMs).toISOString(),
    mode: args.mode === "fixture" ? "fixture" : "live-rpc",
    scenario: args.mode === "fixture" ? args.scenario : null,
    chain: v2.chainName,
    summary: (reb.proposals.length ? reb.proposals.length + " proposal(s): " + reb.proposals.map((p) => p.action + " " + p.code).join(", ") : "no proposal (" + reb.lanes.map((l) => l.lane + " " + l.hold!.code).join(", ") + ")") + " (propose-only: nothing signed or sent)",
    monitor: { severity: monitor.severity, summary: monitor.summary },
    rebalancer: reb,
    dryRun: true,
    broadcast: false,
    notice: REBALANCER_NOTICE,
  };
  const json = toJson(report);
  try {
    if (args.out) deps.writeText(args.out, json + "\n");
    if (args.log) deps.appendText(args.log, decisionLogEntries(report, policy.chainId, nowMs).map((e) => JSON.stringify(e)).join("\n") + "\n");
  } catch (e) {
    deps.err("rebalancer:propose: could not write: " + errorText(e) + "\n");
    return 3;
  }
  deps.out((args.markdown ? ["## VeriYield rebalancer proposal (dry run)", report.summary, rebalancerMarkdown(reb)].join("\n\n") : json) + "\n");
  return 0;
}

export { V2_NOW };
