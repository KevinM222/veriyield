/**
 * Command line for the CRE keeper dry run (npm run keeper:cre; ../scripts/keeper-cre.ts).
 *
 * Reads TestnetKeeper.preview() on the live v1 keeper and, when an adapter address is configured, the adapter's
 * nonce cursor. Prints the action-4 report the workflow would hand the forwarder, or a labeled preview when the
 * adapter is unset. --dry-run is the only mode. --execute / --broadcast / --send / --sign / --private-key are
 * refused. All I/O is injected so tests drive it offline.
 *
 * Exit codes: 0 the run completed (whether or not a poke is due), 3 the runner could not run (bad flag/config).
 */
import { getAddress, isAddress, type Hex } from "viem";
import { configSchema, type SepoliaConfig, type SepoliaV2Config } from "./config";
import { BASE_SEPOLIA_CHAIN_SELECTOR } from "./creReport";
import {
  CRE_KEEPER_NOTICE, CRE_KEEPER_REPORT_EXPIRY_SECONDS, V1_TESTNET_KEEPER, type AdapterState, type CreKeeperDecision,
  type KeeperPreview, type SuppliedLog, agent2ReportView, buildCreKeeperPoke, creKeeperMarkdown,
} from "./creKeeperReport";
import { creKeeperCalls, decodeCreKeeperRead, type CreKeeperTarget } from "./creKeeperRead";
import { type KeeperPolicy, type KeeperResult } from "./keeper";
import { buildKeeperReport, keeperCalls, keeperTargetV1 } from "./keeperRead";
import { httpTransport, type RpcMap, type Transport } from "./live";
import { decodeAggregate3, encodeAggregate3, errorText } from "./multicall";

export const CRE_KEEPER_RUN_SCHEMA = "veriyield.cre-keeper.run/v1";

/** Test-only adapter address. Nothing is deployed here. The keeper address is never used as the receiver. */
export const FIXTURE_ADAPTER = getAddress("0x00000000000000000000000000000000000A4A01");
const OTHER_KEEPER = getAddress("0x000000000000000000000000000000000000bEEF");
export const FIXTURE_NOW = 1_700_000_000;

export type CreKeeperCliDeps = {
  transport?: Transport;
  readText: (path: string) => string;
  writeText: (path: string, text: string) => void;
  now?: () => number;
  out: (s: string) => void;
  err: (s: string) => void;
};

const preview = (p: Partial<KeeperPreview> = {}): KeeperPreview => ({
  canReport: false, canAllocate: false, currentDebt: 4_000_066n, targetDebt: 6_500_082n, reportSkip: "TOO_SOON", allocateSkip: "IDLE_FLOOR", ...p,
});
const state = (p: Partial<AdapterState> = {}): AdapterState => ({
  lastNonce: 4n, highestSeenNonce: 6n, maxNonceGap: 1000n, paused: false, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, keeper: V1_TESTNET_KEEPER, ...p,
});

type Scenario = { about: string; preview: KeeperPreview | null; adapter: string | null; adapterState: AdapterState | null };

/** Built-in scenarios (no network). The adapter address is the test-only fixture, or unset. */
export const CRE_KEEPER_SCENARIOS: Record<string, Scenario> = {
  "report-due": { about: "preview canReport (pace or impaired): poke due, nonce max(4, 6)+1 = 7, full action-4 report", preview: preview({ canReport: true, reportSkip: "" }), adapter: FIXTURE_ADAPTER, adapterState: state() },
  "allocate-due": { about: "preview canAllocate only (TOO_SOON to report): poke due, because poke() may allocate", preview: preview({ canAllocate: true, allocateSkip: "" }), adapter: FIXTURE_ADAPTER, adapterState: state() },
  "both-due": { about: "preview canReport and canAllocate: poke due", preview: preview({ canReport: true, canAllocate: true, reportSkip: "", allocateSkip: "" }), adapter: FIXTURE_ADAPTER, adapterState: state() },
  idle: { about: "preview canReport and canAllocate are both false: not due (an idle poke would consume a nonce)", preview: preview(), adapter: FIXTURE_ADAPTER, adapterState: state() },
  "unset-adapter": { about: "no adapter address: labeled preview, no report bytes, receiver is not the keeper", preview: preview({ canReport: true, reportSkip: "" }), adapter: null, adapterState: null },
  paused: { about: "adapter paused: report encoded, not for transmission (ReportPaused advances highestSeenNonce)", preview: preview({ canReport: true, reportSkip: "" }), adapter: FIXTURE_ADAPTER, adapterState: state({ paused: true }) },
  "wrong-chain": { about: "adapter CHAIN_SELECTOR is not Base Sepolia: report encoded, not for transmission", preview: preview({ canReport: true, reportSkip: "" }), adapter: FIXTURE_ADAPTER, adapterState: state({ chainSelector: 1n }) },
  "keeper-mismatch": { about: "adapter KEEPER() is a different contract: report encoded, not for transmission", preview: preview({ canReport: true, reportSkip: "" }), adapter: FIXTURE_ADAPTER, adapterState: state({ keeper: OTHER_KEEPER }) },
  "preview-unreadable": { about: "preview() failed: not due, report still encoded from the adapter nonce", preview: null, adapter: FIXTURE_ADAPTER, adapterState: state() },
  "adapter-unreadable": { about: "adapter address set but its nonce state could not be read: no report bytes", preview: preview({ canReport: true, reportSkip: "" }), adapter: FIXTURE_ADAPTER, adapterState: null },
};

export const CRE_KEEPER_USAGE = "keeper:cre - CRE keeper adapter dry run (encodes the action-4 poke report; signs and sends nothing)\n\n" +
  "  --mode live|fixture     live (default): eth_calls to Base Sepolia; fixture: a built-in scenario, no network\n" +
  "  --scenario <name>       fixture scenario (default report-due): " + Object.keys(CRE_KEEPER_SCENARIOS).join(", ") + "\n" +
  "  --config <file>         v1 profile (default config.sepolia.json). Optional sepolia.creKeeper.adapter\n" +
  "  --v2-config <file>      v2 profile for the Agent 2 keeper policy (default config.sepolia-v2.json)\n" +
  "  --adapter <address>     VeriYieldCreKeeperAdapter. Overrides config. Unset: a labeled preview, no receiver\n" +
  "  --keeper <address>      TestnetKeeper to preview (default the live v1 keeper)\n" +
  "  --rpc <url>[,<url>]     override the Base Sepolia endpoints (public RPC; never put an API key here)\n" +
  "  --result <file>         classify ReportRejected / KeeperPoked / ReportAccepted from a supplied JSON receipt or log list\n" +
  "  --out <file>            also write the JSON report there\n" +
  "  --markdown              print markdown instead of JSON\n" +
  "  --dry-run               the default and only mode (accepted for clarity)\n" +
  "Refused: --execute, --broadcast, --send, --sign, --private-key (dry-run only; see docs/agent-2-keeper.md).\n" +
  "Exit code: 0 run completed, 3 runner error.";

type Parsed = {
  mode: "live" | "fixture"; scenario: string; config?: string; v2Config?: string; adapter?: string; keeper: string;
  rpc?: string[]; result?: string; out?: string; markdown: boolean; help: boolean;
};

const REFUSED = new Set(["--execute", "--broadcast", "--send", "--private-key", "--sign"]);

export function parseCreKeeperArgs(argv: string[]): Parsed {
  const p: Parsed = { mode: "live", scenario: "report-due", keeper: V1_TESTNET_KEEPER, markdown: false, help: false };
  for (const a of argv) if (REFUSED.has(a.split("=")[0]!)) throw new Error(a + " is not supported: keeper:cre is dry-run only and never signs or sends");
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
    else if (a === "--v2-config") p.v2Config = val();
    else if (a === "--adapter") p.adapter = val();
    else if (a === "--keeper") p.keeper = val();
    else if (a === "--rpc") p.rpc = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--result") p.result = val();
    else if (a === "--out") p.out = val();
    else if (a === "--markdown") p.markdown = true;
    else throw new Error("unknown flag " + a);
  }
  if (p.mode === "fixture") {
    if (!CRE_KEEPER_SCENARIOS[p.scenario]) throw new Error("unknown scenario " + p.scenario + " (have: " + Object.keys(CRE_KEEPER_SCENARIOS).join(", ") + ")");
    if (p.adapter) throw new Error("--adapter is for --mode live (fixture scenarios bring their own)");
  }
  for (const [flag, v] of [["--adapter", p.adapter], ["--keeper", p.keeper]] as const) {
    if (v !== undefined && (!isAddress(v, { strict: false }) || /^0x0{40}$/i.test(v))) throw new Error(flag + " must be a non-zero address");
  }
  if (p.rpc && p.rpc.some((u) => !/^https:\/\//.test(u))) throw new Error("--rpc URLs must be https://");
  return p;
}

export type CreKeeperRunReport = {
  schema: typeof CRE_KEEPER_RUN_SCHEMA;
  generatedAt: string;
  mode: "live-rpc" | "fixture";
  scenario: string | null;
  chain: string;
  blockNumber: string | null;
  summary: string;
  keeperResult: KeeperResult | null;
  poke: CreKeeperDecision;
  dryRun: true;
  broadcast: false;
  sent: false;
  notice: string;
};

const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

/** A supplied result: a log list, `{ logs }`, or a receipt `{ logs }` / `{ receipt: { logs } }`. */
export function parseSuppliedLogs(text: string): SuppliedLog[] {
  const parsed = JSON.parse(text) as unknown;
  const raw = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { logs?: unknown }).logs)
      ? (parsed as { logs: unknown[] }).logs
      : parsed && typeof parsed === "object" && (parsed as { receipt?: { logs?: unknown } }).receipt && Array.isArray((parsed as { receipt: { logs: unknown[] } }).receipt.logs)
        ? (parsed as { receipt: { logs: unknown[] } }).receipt.logs
        : null;
  if (!raw) throw new Error("--result JSON must be a log array, or an object with logs");
  return raw.map((row, i) => {
    if (!row || typeof row !== "object") throw new Error("--result log " + i + " is not an object");
    const r = row as { topics?: unknown; data?: unknown; address?: unknown };
    if (!Array.isArray(r.topics) || r.topics.some((t) => typeof t !== "string")) throw new Error("--result log " + i + " needs a topics array");
    if (typeof r.data !== "string") throw new Error("--result log " + i + " needs data");
    const log: SuppliedLog = { topics: r.topics as Hex[], data: r.data as Hex };
    if (typeof r.address === "string") log.address = r.address;
    return log;
  });
}

export async function runCreKeeperCli(argv: string[], deps: CreKeeperCliDeps, baseDir: string): Promise<number> {
  let args: Parsed;
  try {
    args = parseCreKeeperArgs(argv);
  } catch (e) {
    deps.err("keeper:cre: " + errorText(e) + "\n\n" + CRE_KEEPER_USAGE + "\n");
    return 3;
  }
  if (args.help) {
    deps.out(CRE_KEEPER_USAGE + "\n");
    return 0;
  }

  let logs: SuppliedLog[] | null = null;
  if (args.result) {
    try {
      logs = parseSuppliedLogs(deps.readText(args.result));
    } catch (e) {
      deps.err("keeper:cre: " + errorText(e) + "\n");
      return 3;
    }
  }

  const clock = Math.floor((deps.now ? deps.now() : Date.now()) / 1000);
  let chain = "ethereum-testnet-sepolia-base-1";
  let blockNumber: string | null = null;
  let keeperResult: KeeperResult | null = null;
  let decision: CreKeeperDecision;

  try {
    if (args.mode === "fixture") {
      const s = CRE_KEEPER_SCENARIOS[args.scenario]!;
      decision = buildCreKeeperPoke({
        readAt: FIXTURE_NOW, keeper: args.keeper, adapter: s.adapter, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR,
        reportExpirySeconds: CRE_KEEPER_REPORT_EXPIRY_SECONDS, preview: s.preview, adapterState: s.adapterState, logs,
      });
    } else {
      const v1Path = args.config ?? baseDir + "/config.sepolia.json";
      const v2Path = args.v2Config ?? baseDir + "/config.sepolia-v2.json";
      const v1Parsed = configSchema.parse(JSON.parse(deps.readText(v1Path)));
      if (!v1Parsed.sepolia) throw new Error(v1Path + " is not a sepolia (v1) profile config");
      const v1: SepoliaConfig = v1Parsed.sepolia;
      const v2Parsed = configSchema.parse(JSON.parse(deps.readText(v2Path)));
      if (!v2Parsed.sepoliaV2) throw new Error(v2Path + " is not a sepoliaV2 profile config");
      const v2: SepoliaV2Config = v2Parsed.sepoliaV2;
      if (!v2.keeper) throw new Error(v2Path + " has no keeper block");
      const policy: KeeperPolicy = v2.keeper;
      chain = v1.chainName;
      const configured = v1.creKeeper?.adapter ?? null;
      if (configured && /^0x0{40}$/i.test(configured)) throw new Error("sepolia.creKeeper.adapter is the zero address");
      const adapter = args.adapter ? getAddress(args.adapter) : configured ? getAddress(configured) : null;
      const expirySeconds = v1.creKeeper?.reportExpirySeconds ?? CRE_KEEPER_REPORT_EXPIRY_SECONDS;
      const keeper = getAddress(args.keeper);
      const target: CreKeeperTarget = { chainName: v1.chainName, multicall3: v1.multicall3, readBlock: v1.readBlock ?? "finalized", keeper, adapter };
      const rpcs: RpcMap | undefined = args.rpc ? { [v1.chainName]: args.rpc } : undefined;
      const transport = deps.transport ?? httpTransport(rpcs ? { rpcs } : {});
      const pokeCalls = creKeeperCalls(target);
      let pokeResults = null as Awaited<ReturnType<typeof decodeAggregate3>> | null;
      let pokeError: string | undefined;
      try {
        pokeResults = decodeAggregate3(await transport.evmCall(v1.chainName, v1.multicall3, encodeAggregate3(pokeCalls), target.readBlock), pokeCalls.length);
      } catch (e) {
        pokeError = errorText(e);
      }
      const decoded = decodeCreKeeperRead(target, pokeResults, pokeError, clock);
      blockNumber = decoded.blockNumber;
      if (v1.governance && v1.vault.strategy) {
        const kTarget = keeperTargetV1(v1);
        const kCalls = keeperCalls(kTarget, policy);
        let kResults = null as Awaited<ReturnType<typeof decodeAggregate3>> | null;
        let kError: string | undefined;
        try {
          kResults = decodeAggregate3(await transport.evmCall(v1.chainName, v1.multicall3, encodeAggregate3(kCalls), kTarget.readBlock), kCalls.length);
        } catch (e) {
          kError = errorText(e);
        }
        const built = buildKeeperReport(kTarget, policy, kResults, kError, decoded.readAt, null);
        const { markdown: _md, ...rest } = built;
        keeperResult = rest;
      }
      decision = buildCreKeeperPoke({
        readAt: decoded.readAt, keeper, adapter, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, reportExpirySeconds: expirySeconds,
        preview: decoded.preview, adapterState: decoded.adapterState, logs,
        agent2: keeperResult ? agent2ReportView(keeperResult.due) : null,
        errors: decoded.readError ? { ...decoded.errors, read: decoded.readError } : decoded.errors,
      });
    }
  } catch (e) {
    deps.err("keeper:cre: " + errorText(e) + "\n\n" + CRE_KEEPER_USAGE + "\n");
    return 3;
  }

  const report: CreKeeperRunReport = {
    schema: CRE_KEEPER_RUN_SCHEMA,
    generatedAt: new Date(deps.now ? deps.now() : Date.now()).toISOString(),
    mode: args.mode === "fixture" ? "fixture" : "live-rpc",
    scenario: args.mode === "fixture" ? args.scenario : null,
    chain,
    blockNumber,
    summary: decision.summary,
    keeperResult,
    poke: decision,
    dryRun: true,
    broadcast: false,
    sent: false,
    notice: CRE_KEEPER_NOTICE,
  };
  const json = toJson(report);
  if (args.out) {
    try {
      deps.writeText(args.out, json + "\n");
    } catch (e) {
      deps.err("keeper:cre: could not write " + args.out + ": " + errorText(e) + "\n");
      return 3;
    }
  }
  deps.out((args.markdown ? ["## CRE keeper poke dry run", report.summary, creKeeperMarkdown(decision)].join("\n\n") : json) + "\n");
  return 0;
}
