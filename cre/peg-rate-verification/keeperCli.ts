/**
 * Command line for Agent 2, the Keeper / Reporter (npm run keeper:run; ../scripts/keeper-run.ts).
 *
 * Reads the Base Sepolia v2 vault (the v2 check read, for the Agent 1 sentinel tier, plus the keeper read) and the
 * v1 vault (keeper read only; issue #80), or a built-in v2 fixture scenario, runs keeper.ts and prints a JSON (or
 * markdown) decision report: due Reporter calls with exact calldata and UNSIGNED transactions, skipped calls with
 * reasons, and a dry-run execution plan. --dry-run is the only mode: it holds no key, signs nothing and sends
 * nothing; --execute / --broadcast / --send are refused. All I/O is injected so tests drive it offline.
 *
 * Exit codes: 0 the run completed (whether or not something is due), 3 the runner could not run (bad flag/config).
 */
import { configSchema, type SepoliaConfig, type SepoliaV2Config } from "./config";
import { V2_NOW, answerV2, liveV2State, v2Cfg as fixtureCfg, withV2, type V2State } from "./fixtures.v2";
import { type KeeperPolicy, type KeeperResult, KEEPER_NOTICE, type ExecutionPlan, keeperMarkdown, planExecution } from "./keeper";
import { type KeeperTarget, buildKeeperReport, keeperCalls, keeperTargetV1, keeperTargetV2 } from "./keeperRead";
import { httpTransport, type RpcMap, type Transport } from "./live";
import { type CallResult, decodeAggregate3, encodeAggregate3, errorText } from "./multicall";
import type { Tier } from "./sentinel";
import { buildV2Report, v2Calls } from "./v2";

export const KEEPER_RUN_SCHEMA = "veriyield.keeper.run/v1";

export type KeeperCliDeps = {
  transport?: Transport;
  readText: (path: string) => string;
  writeText: (path: string, text: string) => void;
  now?: () => number;
  out: (s: string) => void;
  err: (s: string) => void;
};

const U = 1_000_000n;

/** 50,000 USDC, 38,000 in the Aave strategy (+1 USDC unbooked interest), 12,000 idle, last report 50,000 s ago. */
const due = (now = V2_NOW): V2State =>
  withV2(
    {
      vault: { totalAssets: 50_000n * U, totalSupply: 50_000n * U, idle: 12_000n * U, debt: 38_000n * U, cash: 12_000n * U },
      strategy: { totalAssets: 38_001n * U, currentDebt: 38_000n * U, aTokenBalance: 38_001n * U, lastReportAgoSeconds: 50_000 },
      reporter: { lastReportAgoSeconds: 50_000 },
    },
    liveV2State(now),
  );
const recent = (): V2State => withV2({ strategy: { lastReportAgoSeconds: 3_600 }, reporter: { lastReportAgoSeconds: 3_600 } }, due());

/** Built-in v2 scenarios (no network). "live-9dec" is the real v2 state read on 9 Dec 2026. */
export const KEEPER_SCENARIOS: Record<string, { about: string; state: () => V2State }> = {
  "live-9dec": { about: "the live v2 state on 9 Dec 2026 (60 USDC idle, no debt): nothing due", state: () => liveV2State() },
  "report-due": { about: "38,000 USDC allocated, last report 50,000 s ago (> 12h), +1 USDC interest unbooked", state: () => due() },
  "too-soon": { about: "same vault, last report 3,600 s ago: the 12h pace blocks reportStrategy", state: () => recent() },
  impaired: { about: "strategy assets 37,000 vs 38,000 booked, last report 3,600 s ago: due at once (sentinel CRITICAL)", state: () => withV2({ strategy: { totalAssets: 37_000n * U, aTokenBalance: 37_000n * U } }, recent()) },
  "depeg-critical": { about: "USDC/USD 0.9750 (sentinel CRITICAL) with a report due: the report is still proposed", state: () => withV2({ feed: { answer: 97_500_000n } }, due()) },
  "tend-ready": { about: "contracts as built by #133 with a strategy whose tendTrigger() is true: tend due (the deployed one has no tendTrigger)", state: () => withV2({ post133: true, strategy: { tendReady: true } }, recent()) },
  "tend-held": { about: "tendTrigger() true but USDC/USD 0.9890 (sentinel WARNING): tend held", state: () => withV2({ post133: true, strategy: { tendReady: true }, feed: { answer: 98_900_000n } }, recent()) },
  "strategy-shutdown": { about: "strategy shut down with a report due: report proposed, tend skipped", state: () => withV2({ post133: true, strategy: { shutdown: true, tendReady: true } }, due()) },
  "vault-idle-unbooked": { about: "1 USDC sent straight to the vault of 9 Dec (before #133): reportVaultIdle is proposed but its simulation reverts BadAmount, so it is skipped", state: () => withV2({ vault: { cash: 12_001n * U } }, recent()) },
  "post133-live": { about: "contracts as built by #133, tendTrigger() false: tend is skipped (it would return, not revert, so the simulation proves nothing); nothing due", state: () => withV2({ post133: true, strategy: { tendReady: false } }, recent()) },
  "post133-idle-unbooked": { about: "#133 vault, 1 USDC sent straight to it: reportVaultIdle is due and its simulation does not revert", state: () => withV2({ post133: true, strategy: { tendReady: false }, vault: { cash: 12_001n * U } }, recent()) },
  "post133-idle-shortfall": { about: "#133 vault holding 1 USDC LESS than booked idle: reportVaultIdle is due (books a loss)", state: () => withV2({ post133: true, strategy: { tendReady: false }, vault: { cash: 11_999n * U } }, recent()) },
  inactive: { about: "the strategy is not active in the vault (activation 0)", state: () => withV2({ strategy: { inactive: true } }, due()) },
  "reporter-no-role": { about: "the reporter lost REPORTING_MANAGER on the vault", state: () => withV2({ vault: { roles: { [fixtureCfg.governance!.reporter.toLowerCase()]: 0n } } }, due()) },
  "rpc-down": { about: "every read fails", state: () => withV2({ down: "rpc down (fixture)" }, due()) },
};

export const KEEPER_USAGE = "keeper:run - Agent 2 Keeper / Reporter (read-only dry run; signs and sends nothing)\n\n" +
  "  --mode live|fixture     live (default): eth_calls to Base Sepolia; fixture: a built-in v2 scenario, no network\n" +
  "  --target v2|v1|all      live deployments to plan for (default all; fixture mode is v2 only)\n" +
  "  --scenario <name>       fixture scenario (default report-due): " + Object.keys(KEEPER_SCENARIOS).join(", ") + "\n" +
  "  --config <file>         v2 profile config (default config.sepolia-v2.json; must have a keeper block)\n" +
  "  --v1-config <file>      v1 profile config (default config.sepolia.json)\n" +
  "  --rpc <url>[,<url>]     override the Base Sepolia endpoints (public RPC; never put an API key here)\n" +
  "  --out <file>            also write the JSON report there\n" +
  "  --markdown              print markdown instead of JSON\n" +
  "  --dry-run               the default and only mode (accepted for clarity)\n" +
  "Refused: --execute, --broadcast, --send, --private-key (no signer exists; see docs/agent-2-keeper.md).\n" +
  "Exit code: 0 run completed, 3 runner error.";

type Parsed = { mode: "live" | "fixture"; target: "v2" | "v1" | "all"; targetSet: boolean; scenario: string; config?: string; v1Config?: string; rpc?: string[]; out?: string; markdown: boolean; help: boolean };

const REFUSED = new Set(["--execute", "--broadcast", "--send", "--private-key", "--sign"]);

export function parseKeeperArgs(argv: string[]): Parsed {
  const p: Parsed = { mode: "live", target: "all", targetSet: false, scenario: "report-due", markdown: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(a + " needs a value");
      i += 1;
      return v;
    };
    if (REFUSED.has(a.split("=")[0]!)) throw new Error(a + " is not supported: keeper:run is dry-run only and never signs or sends");
    if (a === "--help" || a === "-h") p.help = true;
    else if (a === "--dry-run") continue;
    else if (a === "--mode") {
      const m = val();
      if (m !== "live" && m !== "fixture") throw new Error("--mode must be live or fixture");
      p.mode = m;
    } else if (a === "--target") {
      const t = val();
      if (t !== "v2" && t !== "v1" && t !== "all") throw new Error("--target must be v2, v1 or all");
      p.target = t;
      p.targetSet = true;
    } else if (a === "--scenario") p.scenario = val();
    else if (a === "--config") p.config = val();
    else if (a === "--v1-config") p.v1Config = val();
    else if (a === "--rpc") p.rpc = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--out") p.out = val();
    else if (a === "--markdown") p.markdown = true;
    else throw new Error("unknown flag " + a);
  }
  if (p.mode === "fixture") {
    if (!KEEPER_SCENARIOS[p.scenario]) throw new Error("unknown scenario " + p.scenario + " (have: " + Object.keys(KEEPER_SCENARIOS).join(", ") + ")");
    if (p.targetSet && p.target !== "v2") throw new Error("fixture mode covers the v2 vault only (use --mode live for v1)");
    p.target = "v2";
  }
  if (p.rpc && p.rpc.some((u) => !/^https:\/\//.test(u))) throw new Error("--rpc URLs must be https://");
  return p;
}

export type KeeperRunTarget = { label: string; monitor: { severity: string; summary: string } | null; sentinelTier: Tier | null; keeper: KeeperResult };

export type KeeperRunReport = {
  schema: typeof KEEPER_RUN_SCHEMA;
  generatedAt: string;
  mode: "live-rpc" | "fixture";
  scenario: string | null;
  chain: string;
  summary: string;
  targets: KeeperRunTarget[];
  plan: ExecutionPlan;
  dryRun: true;
  broadcast: false;
  notice: string;
};

const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

type Reader = (target: KeeperTarget | "v2-checks", calls: ReturnType<typeof v2Calls>) => Promise<CallResult[]>;

export async function runKeeperCli(argv: string[], deps: KeeperCliDeps, baseDir: string): Promise<number> {
  let args: Parsed;
  let v2: SepoliaV2Config;
  let v1: SepoliaConfig | null = null;
  let policy: KeeperPolicy;
  try {
    args = parseKeeperArgs(argv);
    if (args.help) {
      deps.out(KEEPER_USAGE + "\n");
      return 0;
    }
    if (args.mode === "fixture" && !args.config) v2 = fixtureCfg;
    else {
      const path = args.config ?? baseDir + "/config.sepolia-v2.json";
      const parsed = configSchema.parse(JSON.parse(deps.readText(path)));
      if (!parsed.sepoliaV2) throw new Error(path + " is not a sepoliaV2 profile config");
      v2 = parsed.sepoliaV2;
    }
    if (!v2.keeper) throw new Error("the v2 config has no keeper block");
    policy = v2.keeper;
    if (args.target !== "v2") {
      const path = args.v1Config ?? baseDir + "/config.sepolia.json";
      const parsed = configSchema.parse(JSON.parse(deps.readText(path)));
      if (!parsed.sepolia) throw new Error(path + " is not a sepolia (v1) profile config");
      v1 = parsed.sepolia;
    }
  } catch (e) {
    deps.err("keeper:run: " + errorText(e) + "\n\n" + KEEPER_USAGE + "\n");
    return 3;
  }

  let nowSeconds: number;
  let read: Reader;
  if (args.mode === "fixture") {
    const state = KEEPER_SCENARIOS[args.scenario]!.state();
    nowSeconds = state.now;
    read = async (_t, calls) => answerV2(calls, state);
  } else {
    nowSeconds = Math.floor((deps.now ? deps.now() : Date.now()) / 1000);
    const rpcs: RpcMap | undefined = args.rpc ? { [v2.chainName]: args.rpc } : undefined;
    const t = deps.transport ?? httpTransport(rpcs ? { rpcs } : {});
    read = async (target, calls) => {
      const chain = target === "v2-checks" ? v2.chainName : target.chainName;
      const mc = target === "v2-checks" ? v2.multicall3 : target.multicall3;
      const block = target === "v2-checks" ? (v2.readBlock ?? "finalized") : target.readBlock;
      return decodeAggregate3(await t.evmCall(chain, mc, encodeAggregate3(calls), block), calls.length);
    };
  }

  const targets: KeeperRunTarget[] = [];
  const runOne = async (target: KeeperTarget, tier: Tier | null, monitor: KeeperRunTarget["monitor"]) => {
    const calls = keeperCalls(target, policy);
    let results: CallResult[] | null = null;
    let error: string | undefined;
    try {
      results = await read(target, calls);
    } catch (e) {
      error = errorText(e);
    }
    const { markdown: _md, ...keeper } = buildKeeperReport(target, policy, results, error, nowSeconds, tier);
    targets.push({ label: target.label, monitor, sentinelTier: tier, keeper });
  };

  if (args.target !== "v1") {
    // v2: the check read first (for the Agent 1 sentinel tier the keeper honours), then the keeper read.
    const calls = v2Calls(v2);
    let results: CallResult[] | null = null;
    let error: string | undefined;
    try {
      results = await read("v2-checks", calls);
    } catch (e) {
      error = errorText(e);
    }
    const report = buildV2Report(v2, results, error, nowSeconds);
    await runOne(keeperTargetV2(v2), report.sentinel?.tier ?? null, { severity: report.severity, summary: report.summary });
  }
  if (v1) await runOne(keeperTargetV1(v1), null, null); // no sentinel covers v1

  const results = targets.map((t) => t.keeper);
  const dueCount = results.reduce((n, r) => n + r.due.length, 0);
  const report: KeeperRunReport = {
    schema: KEEPER_RUN_SCHEMA,
    generatedAt: new Date(deps.now ? deps.now() : Date.now()).toISOString(),
    mode: args.mode === "fixture" ? "fixture" : "live-rpc",
    scenario: args.mode === "fixture" ? args.scenario : null,
    chain: v2.chainName,
    summary: (dueCount ? dueCount + " keeper call(s) due" : "nothing due") + " across " + targets.map((t) => t.label).join(", ") + " (dry run: nothing signed or sent)",
    targets,
    plan: planExecution(results),
    dryRun: true,
    broadcast: false,
    notice: KEEPER_NOTICE,
  };
  const json = toJson(report);
  if (args.out) {
    try {
      deps.writeText(args.out, json + "\n");
    } catch (e) {
      deps.err("keeper:run: could not write " + args.out + ": " + errorText(e) + "\n");
      return 3;
    }
  }
  deps.out((args.markdown ? ["## VeriYield keeper dry run", report.summary, ...results.map(keeperMarkdown)].join("\n\n") : json) + "\n");
  return 0;
}
