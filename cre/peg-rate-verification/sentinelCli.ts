/**
 * Command line for Agent 1, the Risk & Depeg Sentinel (npm run sentinel:run; ../scripts/sentinel-run.ts).
 *
 * Reads the Base Sepolia v2 vault (one Multicall3 eth_call over a public RPC, the same read the CRE workflow
 * makes) or a built-in fixture scenario, runs sentinel.ts, and prints a JSON decision report: tier, alerts and
 * UNSIGNED GuardianModule proposals. It holds no key, signs nothing and sends no transaction: every proposal
 * carries requiresHumanSignature: true and broadcast: false. All I/O is injected so tests drive it offline.
 *
 * Exit codes: 0 NORMAL or WATCH, 1 WARNING, 2 CRITICAL, 3 the runner itself could not run (bad flag or config).
 */
import { configSchema, type SepoliaV2Config } from "./config";
import { V2_NOW, answerV2, liveV2State, v2Cfg as fixtureCfg, withV2, type V2State } from "./fixtures.v2";
import { httpTransport, type RpcMap, type Transport } from "./live";
import { decodeAggregate3, encodeAggregate3, errorText } from "./multicall";
import { type SentinelResult, type Tier, sentinelMarkdown } from "./sentinel";
import { buildV2Report, v2Calls } from "./v2";

export const RUN_SCHEMA = "veriyield.sentinel.run/v1";

export type SentinelCliDeps = {
  transport?: Transport;
  readText: (path: string) => string;
  writeText: (path: string, text: string) => void;
  now?: () => number;
  out: (s: string) => void;
  err: (s: string) => void;
};

const U = 1_000_000n; // 6-decimal USDC unit

/** A vault with funds allocated to Aave: 50,000 USDC, 38,000 in the strategy, 12,000 idle (floor 20% = 10,000). */
const allocated = (now = V2_NOW): V2State =>
  withV2(
    {
      vault: { totalAssets: 50_000n * U, totalSupply: 50_000n * U, idle: 12_000n * U, debt: 38_000n * U, cash: 12_000n * U },
      strategy: { totalAssets: 38_000n * U, currentDebt: 38_000n * U, aTokenBalance: 38_000n * U, lastReportAgoSeconds: 3_600 },
      reporter: { lastReportAgoSeconds: 3_600 },
    },
    liveV2State(now),
  );

/** Built-in scenarios (no network). "live-9dec" is the real v2 state read on 9 Dec 2026. */
export const SCENARIOS: Record<string, { about: string; state: () => V2State }> = {
  "live-9dec": { about: "the live v2 state on 9 Dec 2026 (60 USDC idle, no debt)", state: () => liveV2State() },
  allocated: { about: "healthy, 38,000 of 50,000 USDC allocated to Aave", state: () => allocated() },
  "depeg-watch": { about: "USDC/USD 0.9940 (60 bps)", state: () => withV2({ feed: { answer: 99_400_000n } }, allocated()) },
  "depeg-warning": { about: "USDC/USD 0.9890 (110 bps)", state: () => withV2({ feed: { answer: 98_900_000n } }, allocated()) },
  "depeg-critical": { about: "USDC/USD 0.9750 (250 bps, outside the hook band)", state: () => withV2({ feed: { answer: 97_500_000n } }, allocated()) },
  "feed-stale": { about: "USDC/USD round 90,001 s old (past the hook's 90,000 s cutoff)", state: () => withV2({ feed: { ageSeconds: 90_001 } }, allocated()) },
  "sequencer-down": { about: "sequencer uptime feed answer 1 (down)", state: () => withV2({ seq: { answer: 1n } }, allocated()) },
  "idle-floor": { about: "idle 5,000 of 50,000 USDC (floor 10,000)", state: () => withV2({ vault: { idle: 5_000n * U, cash: 5_000n * U, debt: 45_000n * U }, strategy: { totalAssets: 45_000n * U, currentDebt: 45_000n * U, aTokenBalance: 45_000n * U } }, allocated()) },
  "strategy-loss": { about: "strategy assets 37,000 against 38,000 debt (263 bps loss)", state: () => withV2({ strategy: { totalAssets: 37_000n * U, aTokenBalance: 37_000n * U } }, allocated()) },
};

export const SENTINEL_USAGE = "sentinel:run - Agent 1 Risk & Depeg Sentinel (read-only; signs and sends nothing)\n\n" +
  "  --mode live|fixture     live (default): one eth_call to Base Sepolia; fixture: a built-in scenario, no network\n" +
  "  --scenario <name>       fixture scenario (default allocated): " + Object.keys(SCENARIOS).join(", ") + "\n" +
  "  --config <file>         v2 profile config (default config.sepolia-v2.json)\n" +
  "  --rpc <url>[,<url>]     override the Base Sepolia endpoints (public RPC; never put an API key here)\n" +
  "  --out <file>            also write the JSON report there\n" +
  "  --markdown              print markdown instead of JSON\n" +
  "Exit code: 0 NORMAL/WATCH, 1 WARNING, 2 CRITICAL, 3 runner error.";

type Parsed = { mode: "live" | "fixture"; scenario: string; config?: string; rpc?: string[]; out?: string; markdown: boolean; help: boolean };

export function parseSentinelArgs(argv: string[]): Parsed {
  const p: Parsed = { mode: "live", scenario: "allocated", markdown: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(a + " needs a value");
      i += 1;
      return v;
    };
    if (a === "--help" || a === "-h") p.help = true;
    else if (a === "--mode") {
      const m = val();
      if (m !== "live" && m !== "fixture") throw new Error("--mode must be live or fixture");
      p.mode = m;
    } else if (a === "--scenario") p.scenario = val();
    else if (a === "--config") p.config = val();
    else if (a === "--rpc") p.rpc = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--out") p.out = val();
    else if (a === "--markdown") p.markdown = true;
    else throw new Error("unknown flag " + a);
  }
  if (p.mode === "fixture" && !SCENARIOS[p.scenario]) throw new Error("unknown scenario " + p.scenario + " (have: " + Object.keys(SCENARIOS).join(", ") + ")");
  if (p.rpc && p.rpc.some((u) => !/^https:\/\//.test(u))) throw new Error("--rpc URLs must be https://");
  return p;
}

export const exitCodeForTier = (t: Tier): 0 | 1 | 2 => (t === "CRITICAL" ? 2 : t === "WARNING" ? 1 : 0);

export type SentinelRunReport = {
  schema: typeof RUN_SCHEMA;
  generatedAt: string;
  mode: "live-rpc" | "fixture";
  scenario: string | null;
  chain: string;
  monitor: { severity: string; summary: string };
  sentinel: SentinelResult;
  requiresHumanSignature: true;
  broadcast: false;
};

const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

export async function runSentinelCli(argv: string[], deps: SentinelCliDeps, baseDir: string): Promise<number> {
  let args: Parsed;
  let cfg: SepoliaV2Config;
  try {
    args = parseSentinelArgs(argv);
    if (args.help) {
      deps.out(SENTINEL_USAGE + "\n");
      return 0;
    }
    if (args.mode === "fixture" && !args.config) cfg = fixtureCfg;
    else {
      const path = args.config ?? baseDir + "/config.sepolia-v2.json";
      const parsed = configSchema.parse(JSON.parse(deps.readText(path)));
      if (!parsed.sepoliaV2) throw new Error(path + " is not a sepoliaV2 profile config");
      cfg = parsed.sepoliaV2;
    }
    if (!cfg.sentinel) throw new Error("the config has no sentinel block");
  } catch (e) {
    deps.err("sentinel:run: " + errorText(e) + "\n\n" + SENTINEL_USAGE + "\n");
    return 3;
  }

  const calls = v2Calls(cfg);
  let results: ReturnType<typeof decodeAggregate3> | null = null;
  let error: string | undefined;
  let nowSeconds: number;
  if (args.mode === "fixture") {
    const state = SCENARIOS[args.scenario]!.state();
    nowSeconds = state.now;
    results = answerV2(calls, state);
  } else {
    nowSeconds = Math.floor((deps.now ? deps.now() : Date.now()) / 1000);
    const rpcs: RpcMap | undefined = args.rpc ? { [cfg.chainName]: args.rpc } : undefined;
    const t = deps.transport ?? httpTransport(rpcs ? { rpcs } : {});
    try {
      results = decodeAggregate3(await t.evmCall(cfg.chainName, cfg.multicall3, encodeAggregate3(calls), cfg.readBlock ?? "finalized"), calls.length);
    } catch (e) {
      error = errorText(e);
    }
  }
  const v2 = buildV2Report(cfg, results, error, nowSeconds);
  const { markdown: _md, ...sentinel } = v2.sentinel!;
  const report: SentinelRunReport = {
    schema: RUN_SCHEMA,
    generatedAt: new Date((deps.now ? deps.now() : Date.now())).toISOString(),
    mode: args.mode === "fixture" ? "fixture" : "live-rpc",
    scenario: args.mode === "fixture" ? args.scenario : null,
    chain: cfg.chainName,
    monitor: { severity: v2.severity, summary: v2.summary },
    sentinel,
    requiresHumanSignature: true,
    broadcast: false,
  };
  const json = toJson(report);
  if (args.out) {
    try {
      deps.writeText(args.out, json + "\n");
    } catch (e) {
      deps.err("sentinel:run: could not write " + args.out + ": " + errorText(e) + "\n");
      return 3;
    }
  }
  deps.out((args.markdown ? sentinelMarkdown(sentinel) : json) + "\n");
  return exitCodeForTier(sentinel.tier);
}
