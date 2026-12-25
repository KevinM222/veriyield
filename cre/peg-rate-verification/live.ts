/**
 * Live, read-only runner for every monitor profile WITHOUT CRE: the same check code the CRE workflow runs
 * (monitor.ts, sepolia.ts, flow.ts, governance.ts, vaultReport.ts, solana.ts), fed by plain JSON-RPC reads
 * from public endpoints. It signs nothing, needs no CRE login and holds no keys or secrets.
 *
 * It is NOT a CRE run: it does not use the CRE capabilities or DON consensus. main.ts keeps its own read
 * orchestration (CRE needs the SDK's calls); handler_spec.ts has a parity test that feeds the same fake
 * chain to both and requires identical reports, so the two cannot drift silently.
 *
 * Pure of the CRE SDK on purpose (vitest imports it). All I/O goes through the `Transport` interface.
 */
import { bytesToHex, type Hex } from "viem";
import { planAlert } from "./alerting";
import type { MonitorConfig, SepoliaConfig, SepoliaV2Config, SolanaConfig, Config } from "./config";
import { decodeFlow, flowCalls, flowChecks } from "./flow";
import { decodeGovernance, governanceCalls, governanceChecks } from "./governance";
import { buildMonitorReport, chainCalls, decodeChain, type ChainReadings } from "./monitor";
import { decimalsCall, decodeAggregate3, decodeFeed, encodeAggregate3, errorText, latestRoundDataCall } from "./multicall";
import type { CheckEntry } from "./report";
import { decodeSepolia, sepoliaCalls, sepoliaInputs } from "./sepolia";
import { base58ToBytes, buildSolanaReport, type EvmCrossReading, type SolanaAccountReading, type SolanaReads } from "./solana";
import { buildV2Report, v2Calls } from "./v2";
import { buildKeeperReport, keeperCalls, keeperTargetV2 } from "./keeperRead";
import { evaluateRebalancer } from "./rebalancer";
import { decodeRebalancer, rebalancerCalls, rebalancerTargetV2 } from "./rebalancerRead";
import { evaluateRebalancerExecute } from "./rebalancerExecute";
import { buildVaultReport } from "./vaultReport";
import defaultRpcs from "./live.rpcs.json";

export type Block = "finalized" | "latest";

/** The only I/O the runner does. Real: JSON-RPC over HTTPS. Tests: an in-memory fake chain. */
export type BlockHeader = { number: bigint; timestamp: number };
export type Transport = {
  evmCall(chainName: string, to: string, data: Hex, block: Block): Promise<Hex>;
  solanaAccounts(chainName: string, addresses: string[], commitment: "finalized" | "confirmed"): Promise<SolanaAccountReading[]>;
  /** Optional: the RPC's block header at a tag (eth_getBlockByNumber), used by the dashboard route's head-block sanity check. */
  blockHeader?(chainName: string, tag: Block): Promise<BlockHeader>;
  /** Optional: the latest block header from EACH endpoint already configured for the chain (one request each, no retries, no new endpoints). */
  endpointHeads?(chainName: string): Promise<EndpointHead[]>;
  /** Optional: host of the endpoint that answered the most recent successful read on the chain (null before any read). */
  usedEndpoint?(chainName: string): string | null;
};
export type EndpointHead = { endpoint: string; number?: bigint; timestamp?: number; error?: string };

export type ProfileName = "monitor" | "sepolia" | "sepoliaV2" | "solana";
export const PROFILES: ProfileName[] = ["monitor", "sepolia", "sepoliaV2", "solana"];

export type Severity = "ok" | "warning" | "critical";
const rank: Record<Severity, number> = { ok: 0, warning: 1, critical: 2 };

/** A profile report exactly as the CRE workflow returns it (JSON), plus the markdown the report carries. */
export type ProfileReport = {
  ok: boolean;
  severity: Severity;
  summary: string;
  failedChecks: string[];
  alert: string | null;
  checks: CheckEntry[];
  markdown: string;
  alertDelivery: { status: string; detail: string };
  [k: string]: unknown;
};

// ------------------------------------------------------------------ HTTP transport (public RPCs)

export type RpcMap = Record<string, string[] | string>;
export type HttpOptions = {
  rpcs?: RpcMap;
  fetchImpl?: typeof fetch;
  /** Attempts per URL on 429/5xx/network errors (default 2). */
  attemptsPerUrl?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const hostOf = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

export function httpTransport(opts: HttpOptions = {}): Transport {
  const rpcs = opts.rpcs ?? (defaultRpcs as RpcMap);
  const doFetch = opts.fetchImpl ?? fetch;
  const attempts = opts.attemptsPerUrl ?? 2;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // Remember the last endpoint that worked per chain so later reads in the run skip a dead one.
  const preferred = new Map<string, number>();

  const urlsFor = (chain: string): string[] => {
    const v = rpcs[chain];
    const list = (Array.isArray(v) ? v : v ? [v] : []).filter((u) => !u.startsWith("_"));
    if (list.length === 0) throw new Error(`no RPC configured for ${chain}`);
    return list;
  };

  async function rpc(chain: string, method: string, params: unknown[]): Promise<unknown> {
    const urls = urlsFor(chain);
    const start = preferred.get(chain) ?? 0;
    const failures: string[] = [];
    for (let k = 0; k < urls.length; k++) {
      const idx = (start + k) % urls.length;
      const url = urls[idx]!;
      for (let a = 0; a < attempts; a++) {
        try {
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), timeoutMs);
          let res: Response;
          try {
            // cache: "no-store": JSON-RPC answers must never be cached. Next.js 14 patches fetch and, in a GET route handler,
            // stores POST responses in its Data Cache by default (revalidate = 1 year), which served 8-9 day old eth_call
            // results on /api/chainlink-status (14 Dec 2026). Plain Node and bun ignore the flag for caching purposes.
            res = await doFetch(url, { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: ctl.signal });
          } finally {
            clearTimeout(timer);
          }
          if (res.status === 429 || res.status >= 500) {
            failures.push(`${hostOf(url)}: HTTP ${res.status}`);
            if (a + 1 < attempts) await sleep(500 * 2 ** a);
            continue; // retry same URL, then fall through to the next
          }
          if (!res.ok) {
            failures.push(`${hostOf(url)}: HTTP ${res.status}`);
            break; // 4xx other than 429 will not improve on retry: next URL
          }
          const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
          if (body.error || body.result === undefined) {
            failures.push(`${hostOf(url)}: ${body.error?.message ?? "empty result"}`.slice(0, 160));
            break;
          }
          preferred.set(chain, idx);
          return body.result;
        } catch (e) {
          failures.push(`${hostOf(url)}: ${errorText(e)}`.slice(0, 160));
          if (a + 1 < attempts) await sleep(500 * 2 ** a);
        }
      }
    }
    throw new Error(`all ${urls.length} RPC endpoint(s) failed for ${chain} (${method}): ${failures.slice(-4).join("; ")}`);
  }

  return {
    async evmCall(chainName, to, data, block) {
      const r = await rpc(chainName, "eth_call", [{ to, data }, block]);
      if (typeof r !== "string" || !r.startsWith("0x")) throw new Error(`eth_call returned a non-hex result on ${chainName}`);
      return r as Hex;
    },
    async endpointHeads(chainName) {
      const urls = urlsFor(chainName);
      return Promise.all(
        urls.map(async (url): Promise<EndpointHead> => {
          const endpoint = hostOf(url);
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), timeoutMs);
          try {
            const res = await doFetch(url, { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }), signal: ctl.signal });
            if (!res.ok) return { endpoint, error: `HTTP ${res.status}` };
            const body = (await res.json()) as { result?: { number?: string; timestamp?: string } | null; error?: { message?: string } };
            const r = body.result;
            if (!r || typeof r.number !== "string" || typeof r.timestamp !== "string") return { endpoint, error: (body.error?.message ?? "no block").slice(0, 120) };
            return { endpoint, number: BigInt(r.number), timestamp: Number(BigInt(r.timestamp)) };
          } catch (e) {
            return { endpoint, error: errorText(e).slice(0, 120) };
          } finally {
            clearTimeout(timer);
          }
        }),
      );
    },
    usedEndpoint(chainName) {
      const urls = urlsFor(chainName);
      const idx = preferred.get(chainName);
      return idx == null ? null : hostOf(urls[idx]!);
    },
    async blockHeader(chainName, tag) {
      const r = (await rpc(chainName, "eth_getBlockByNumber", [tag, false])) as { number?: string; timestamp?: string } | null;
      if (!r || typeof r.number !== "string" || typeof r.timestamp !== "string") throw new Error(`eth_getBlockByNumber(${tag}) returned no block on ${chainName}`);
      return { number: BigInt(r.number), timestamp: Number(BigInt(r.timestamp)) };
    },
    async solanaAccounts(chainName, addresses, commitment) {
      const r = (await rpc(chainName, "getMultipleAccounts", [addresses, { encoding: "base64", commitment }])) as {
        value?: ({ data: [string, string]; owner: string; lamports: number } | null)[];
      };
      if (!Array.isArray(r.value) || r.value.length !== addresses.length) throw new Error(`Solana returned ${r.value?.length ?? "no"} accounts, expected ${addresses.length}`);
      return r.value.map((a) => (a ? { owner: base58ToBytes(a.owner) ?? new Uint8Array(0), data: Uint8Array.from(Buffer.from(a.data[0], "base64")), lamports: BigInt(a.lamports) } : null));
    },
  };
}

// ------------------------------------------------------------------ profile runners (mirror main.ts)

const errText = (e: unknown) => errorText(e);

const withDelivery = <R extends { severity: Severity; ok: boolean; summary: string; failedChecks: string[]; alert: string | null }>(
  cfg: Config,
  profile: string,
  report: R,
  nowSeconds: number,
): R & { alertDelivery: { status: string; detail: string } } => {
  // The harness never delivers to a CRE relay; it reports what the workflow would decide, same as main.ts.
  const plan = planAlert(cfg.alerting, profile, report, nowSeconds);
  return { ...report, alertDelivery: plan.send ? { status: "failed", detail: "relay delivery is not performed by the live harness" } : { status: plan.status, detail: plan.reason } };
};

/** One line per cross-chain check the harness re-evaluated on aligned `latest` reads (see runMonitorLive). */
export type RecheckNote = {
  profile: ProfileName;
  check: string;
  /** explained: the finalized-read spread was timing skew between chains and the aligned reads agree (check reported as pass). confirmed: the aligned reads disagree too, unavailable: too few chains answered at latest (both leave the check unchanged). */
  outcome: "explained" | "confirmed" | "unavailable";
  finalized: string;
  aligned: string;
};

export type RunContext = { notes: RecheckNote[]; alignedRecheck: boolean };

const SPREAD_FAIL = /spread -?[\d.]+ bps/;

async function readMonitorChains(cfg: MonitorConfig, t: Transport, block: Block): Promise<ChainReadings[]> {
  return Promise.all(
    cfg.chains.map(async (chain) => {
      const calls = chainCalls(chain);
      try {
        const data = await t.evmCall(chain.chainName, chain.multicall3, encodeAggregate3(calls), block);
        return decodeChain(chain, decodeAggregate3(data, calls.length));
      } catch (e) {
        return decodeChain(chain, null, errText(e));
      }
    }),
  );
}

/**
 * Same reads and report as the CRE workflow (finalized block on every chain). One addition that CRE's 15-read budget does not allow:
 * chains finalize on very different clocks (Polygon and Avalanche within seconds, Ethereum and the L2s 15-30 minutes), so a fast market
 * makes the finalized-read cross-chain spread look wide even though every feed is correct. When a cross-chain spread check fails, the
 * harness reads every chain once more at `latest` (all within the same second) and re-evaluates only that check on those aligned prices.
 * If the aligned prices agree, the check is reported as a pass with both numbers in its detail; if they disagree too, the original
 * check is kept untouched and the aligned numbers go to `ctx.notes`. Per-feed checks always use the finalized read.
 */
export async function runMonitorLive(config: Config, t: Transport, nowSeconds: number, ctx?: RunContext): Promise<ProfileReport> {
  const cfg = config.monitor as MonitorConfig;
  const readings = await readMonitorChains(cfg, t, "finalized");
  let report = buildMonitorReport(cfg, readings, nowSeconds);
  const spreadFails = report.checks.filter((c) => c.name.startsWith("cross:") && c.status === "fail" && SPREAD_FAIL.test(c.detail));
  if (spreadFails.length > 0 && ctx?.alignedRecheck) {
    const aligned = buildMonitorReport(cfg, await readMonitorChains(cfg, t, "latest"), nowSeconds);
    const overrides: Record<string, CheckEntry> = {};
    for (const f of spreadFails) {
      const a = aligned.checks.find((c) => c.name === f.name);
      if (!a) continue;
      const measured = SPREAD_FAIL.test(a.detail); // false when too few chains could be read at latest
      const explained = a.status === "pass" && measured;
      ctx.notes.push({ profile: "monitor", check: f.name, outcome: explained ? "explained" : measured ? "confirmed" : "unavailable", finalized: f.detail, aligned: a.detail });
      if (explained) {
        overrides[f.name] = { ...f, status: "pass", detail: `${a.detail}. Finalized-block reads showed a wider spread (${f.detail}); reads at aligned latest blocks agree, so this is chain finalization lag, not a feed mismatch` } as CheckEntry;
      }
    }
    if (Object.keys(overrides).length > 0) report = buildMonitorReport(cfg, readings, nowSeconds, overrides);
  }
  return withDelivery(config, "monitor", report, nowSeconds) as unknown as ProfileReport;
}

export async function runSepoliaLive(config: Config, t: Transport, nowSeconds: number): Promise<ProfileReport> {
  const cfg = config.sepolia as SepoliaConfig;
  const block: Block = cfg.readBlock ?? "finalized";
  const read = async (calls: ReturnType<typeof sepoliaCalls>) => decodeAggregate3(await t.evmCall(cfg.chainName, cfg.multicall3, encodeAggregate3(calls), block), calls.length);

  let decoded;
  try {
    decoded = decodeSepolia(await read(sepoliaCalls(cfg)));
  } catch (e) {
    decoded = decodeSepolia(null, errText(e));
  }
  let extraChecks: CheckEntry[] = [];
  const govCalls = governanceCalls(cfg);
  if (govCalls.length > 0) {
    let gov;
    try {
      gov = decodeGovernance(await read(govCalls));
    } catch (e) {
      gov = decodeGovernance(null, errText(e));
    }
    extraChecks = governanceChecks(cfg, gov, nowSeconds);
  }
  const flowList = flowCalls(cfg);
  if (flowList.length > 0) {
    let flow;
    try {
      flow = decodeFlow(await read(flowList));
    } catch (e) {
      flow = decodeFlow(null, errText(e));
    }
    extraChecks = [...extraChecks, ...flowChecks(cfg, flow, nowSeconds)];
  }
  const report = buildVaultReport({ ...sepoliaInputs(cfg, decoded, nowSeconds), extraChecks });
  return withDelivery(config, "sepolia", report, nowSeconds) as unknown as ProfileReport;
}

export async function runSepoliaV2Live(config: Config, t: Transport, nowSeconds: number): Promise<ProfileReport> {
  const cfg = config.sepoliaV2 as SepoliaV2Config;
  const calls = v2Calls(cfg);
  let results: ReturnType<typeof decodeAggregate3> | null = null;
  let error: string | undefined;
  try {
    results = decodeAggregate3(await t.evmCall(cfg.chainName, cfg.multicall3, encodeAggregate3(calls), cfg.readBlock ?? "finalized"), calls.length);
  } catch (e) {
    error = errText(e);
  }
  const report = buildV2Report(cfg, results, error, nowSeconds);
  if (cfg.keeper) {
    // Agent 2 keeper: the same second, isolated read main.ts makes (handler_spec.ts parity-tests the two).
    const target = keeperTargetV2(cfg);
    const kCalls = keeperCalls(target, cfg.keeper);
    let kResults: ReturnType<typeof decodeAggregate3> | null = null;
    let kError: string | undefined;
    try {
      kResults = decodeAggregate3(await t.evmCall(cfg.chainName, cfg.multicall3, encodeAggregate3(kCalls), cfg.readBlock ?? "finalized"), kCalls.length);
    } catch (e) {
      kError = errText(e);
    }
    report.keeper = buildKeeperReport(target, cfg.keeper, kResults, kError, nowSeconds, report.sentinel?.tier ?? null);
  }
  if (cfg.rebalancer && cfg.rebalancerExecute) {
    const target = rebalancerTargetV2(cfg, cfg.rebalancer);
    const rCalls = rebalancerCalls(target);
    let rResults: ReturnType<typeof decodeAggregate3> | null = null;
    let rError: string | undefined;
    try {
      rResults = decodeAggregate3(await t.evmCall(cfg.chainName, cfg.multicall3, encodeAggregate3(rCalls), cfg.readBlock ?? "finalized"), rCalls.length);
    } catch (e) {
      rError = errText(e);
    }
    const snapshot = decodeRebalancer(target, rResults, rError, nowSeconds, report.sentinel?.tier ?? null);
    const proposal = evaluateRebalancer(snapshot, cfg.rebalancer);
    (report as { rebalancer?: unknown; rebalancerExecute?: unknown }).rebalancer = proposal;
    (report as { rebalancerExecute?: unknown }).rebalancerExecute = evaluateRebalancerExecute(snapshot, proposal, cfg.rebalancerExecute, null);
  }
  return withDelivery(config, "sepoliaV2", report, nowSeconds) as unknown as ProfileReport;
}

export async function runSolanaLive(config: Config, t: Transport, nowSeconds: number): Promise<ProfileReport> {
  const cfg = config.solana as SolanaConfig;
  let reads: SolanaReads;
  try {
    const accounts = await t.solanaAccounts(cfg.chainName, cfg.feeds.map((f) => f.transmissionsAccount), cfg.commitment === "confirmed" ? "confirmed" : "finalized");
    reads = { accounts };
  } catch (e) {
    reads = { accounts: null, error: errText(e) };
  }
  const evm: (EvmCrossReading | undefined)[] = await Promise.all(
    (cfg.crossChecks ?? []).map(async (c): Promise<EvmCrossReading> => {
      try {
        const calls = [latestRoundDataCall(c.feed as `0x${string}`), decimalsCall(c.feed as `0x${string}`)];
        const results = decodeAggregate3(await t.evmCall(c.chainName, c.multicall3, encodeAggregate3(calls), "finalized"), calls.length);
        const f = decodeFeed(results[0], results[1]);
        return f.ok ? { ok: true, answer: f.answer, updatedAt: f.updatedAt, decimals: f.decimals } : { ok: false, error: f.error };
      } catch (e) {
        return { ok: false, error: errText(e) };
      }
    }),
  );
  const report = buildSolanaReport(cfg, reads, evm, nowSeconds);
  return withDelivery(config, "solana", report, nowSeconds) as unknown as ProfileReport;
}

export const RUNNERS: Record<ProfileName, (c: Config, t: Transport, now: number, ctx?: RunContext) => Promise<ProfileReport>> = {
  monitor: runMonitorLive,
  sepolia: runSepoliaLive,
  sepoliaV2: runSepoliaV2Live,
  solana: runSolanaLive,
};

// ------------------------------------------------------------------ envelope, markdown, exit code

export const ENVELOPE_SCHEMA = "veriyield.monitor.live/v1";

export type LiveEnvelope = {
  schema: typeof ENVELOPE_SCHEMA;
  generatedAt: string;
  source: string;
  severity: Severity;
  /** 0 ok, 1 warning, 2 critical (same as monitor:report and solana:live). */
  exitCode: 0 | 1 | 2;
  summary: string;
  /** Profiles that failed on the first read and were healthy on the confirmation re-read. */
  transient: string[];
  /** Optional (absent when empty): what the first read of each `transient` profile looked like, so blips can be studied. */
  transientDetails?: { profile: ProfileName; severity: Severity; summary: string; failedChecks: string[] }[];
  /** Optional (absent when no cross-chain spread failed): aligned `latest` re-check results, see runMonitorLive. */
  rechecks?: RecheckNote[];
  profiles: Partial<Record<ProfileName, ProfileReport>>;
};

export const exitCodeFor = (s: Severity): 0 | 1 | 2 => (s === "ok" ? 0 : s === "warning" ? 1 : 2);

export type RunOptions = {
  now?: () => number; // unix seconds
  /** Re-read an unhealthy profile once after this delay before reporting it (filters RPC blips). 0 disables. */
  confirmDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Re-evaluate failing cross-chain spread checks on aligned `latest` reads (default true). */
  alignedRecheck?: boolean;
};

type ProfileResult = { report: ProfileReport; transient: boolean; first?: ProfileReport; notes: RecheckNote[] };

/** One profile, with a single confirmation re-read when it is not healthy. A crash becomes a critical report. */
export async function runProfile(name: ProfileName, config: Config, t: Transport, o: RunOptions = {}): Promise<ProfileResult> {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const ctx: RunContext = { notes: [], alignedRecheck: o.alignedRecheck !== false };
  const once = async (): Promise<ProfileReport> => {
    try {
      return await RUNNERS[name](config, t, now(), ctx);
    } catch (e) {
      const detail = `the live runner crashed: ${errText(e)}`;
      const check: CheckEntry = { name: `${name}:runner`, status: "fail", severity: "critical", detail } as CheckEntry;
      return { ok: false, severity: "critical", summary: `FAIL: ${detail}`, failedChecks: [check.name], alert: `[CRITICAL] ${detail}`, checks: [check], markdown: `**${name}**: ${detail}`, alertDelivery: { status: "disabled", detail: "runner crash" } };
    }
  };
  const first = await once();
  if (first.severity === "ok" || !o.confirmDelayMs) return { report: first, transient: false, notes: ctx.notes };
  await (o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(o.confirmDelayMs);
  const firstNotes = ctx.notes.splice(0);
  const second = await once();
  // Notes describe the report that is returned: keep the first read's notes only when the re-read was healthy (they explain the blip).
  return { report: second, transient: second.severity === "ok", first, notes: second.severity === "ok" ? [...firstNotes, ...ctx.notes] : ctx.notes };
}

export async function runLive(configs: Partial<Record<ProfileName, Config>>, t: Transport, o: RunOptions = {}): Promise<LiveEnvelope> {
  const names = PROFILES.filter((p) => configs[p]);
  const results = await Promise.all(names.map((n) => runProfile(n, configs[n]!, t, o)));
  const profiles: LiveEnvelope["profiles"] = {};
  const transient: string[] = [];
  const transientDetails: NonNullable<LiveEnvelope["transientDetails"]> = [];
  const rechecks: RecheckNote[] = [];
  names.forEach((n, i) => {
    const r = results[i]!;
    profiles[n] = r.report;
    rechecks.push(...r.notes);
    if (r.transient && r.first) {
      transient.push(n);
      transientDetails.push({ profile: n, severity: r.first.severity, summary: r.first.summary, failedChecks: r.first.failedChecks });
    }
  });
  const severity = names.reduce<Severity>((w, n) => (rank[profiles[n]!.severity] > rank[w] ? profiles[n]!.severity : w), "ok");
  // Informational checks (CheckEntry.informational) are shown but never counted.
  const counted = (n: ProfileName) => profiles[n]!.checks.filter((c) => !c.informational);
  const total = names.reduce((s, n) => s + counted(n).length, 0);
  const passed = names.reduce((s, n) => s + counted(n).filter((c) => c.status === "pass").length, 0);
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const explained = rechecks.filter((r) => r.outcome === "explained").length;
  return {
    schema: ENVELOPE_SCHEMA,
    generatedAt: new Date(now() * 1000).toISOString(),
    source: "live harness over public RPCs (not a CRE run)",
    severity,
    exitCode: exitCodeFor(severity),
    summary: `${severity === "ok" ? "PASS" : "FAIL"}: ${passed}/${total} checks passed across ${names.join(", ")}${transient.length ? ` (recovered on re-read: ${transient.join(", ")})` : ""}${explained ? ` (${explained} cross-chain spread explained by finalization lag)` : ""}`,
    transient,
    ...(transientDetails.length ? { transientDetails } : {}),
    ...(rechecks.length ? { rechecks } : {}),
    profiles,
  };
}

export function toMarkdown(env: LiveEnvelope): string {
  const lines = [`# VeriYield live monitor`, ``, `${env.summary} — severity **${env.severity}** (exit ${env.exitCode}). Generated ${env.generatedAt} (${env.source}).`, ``];
  const titles: Record<ProfileName, string> = { monitor: "Mainnet monitor (six chains)", sepolia: "Base Sepolia vault (testnet)", sepoliaV2: "Base Sepolia v2 vault (testnet)", solana: "Solana SOL / USD feed" };
  for (const n of PROFILES) {
    const r = env.profiles[n];
    if (!r) continue;
    lines.push(`## ${titles[n]}: ${r.severity}`, ``, r.markdown, ``);
  }
  if (env.transientDetails?.length) {
    lines.push(`## Recovered on re-read`, ``);
    for (const d of env.transientDetails) lines.push(`- **${d.profile}** first read was ${d.severity}: ${d.summary}`);
    lines.push(``);
  }
  if (env.rechecks?.length) {
    lines.push(`## Aligned cross-chain re-checks`, ``);
    for (const r of env.rechecks) lines.push(`- \`${r.check}\` **${r.outcome}**. Finalized reads: ${r.finalized}. Aligned latest reads: ${r.aligned}`);
    lines.push(``);
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Hex helper kept for symmetry with main.ts logging. */
export const hex = (b: Uint8Array) => bytesToHex(b);
