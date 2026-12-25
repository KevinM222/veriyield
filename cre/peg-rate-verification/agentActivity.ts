/**
 * Agent 5: the agent activity feed and the policy snapshot behind GET /api/agent-activity and GET /api/agent-policy.
 *
 * Contract: veriyield.agent-activity/v1 and veriyield.agent-policy/v1, locked by VeriYield Functionality and the Chainlink
 * bot on 12 Dec 2026 (no PUT in M1, maxAllowedTier, ISO-8601 strings for the *At fields, epoch ms for the entry
 * timestamp, USDC amounts as decimal strings or null). See docs/agent-5-activity-api.md for every assumption.
 *
 * What this is: the CURRENT decisions of Agent 1 (sentinel), Agent 2 (keeper) and Agent 3A (rebalancer), computed from
 * one read-only pass over Base Sepolia v2 at request time, with the same modules the CLIs use. There is no stored
 * history, no hash chain and no signer. It reads with eth_call only (Multicall3) and sends nothing.
 *
 * Pure of I/O: the chain read is an injected function, the clock is a parameter. The route (app/api/agent-activity) and the
 * tests both drive it.
 */
import { keccak256, toBytes } from "viem";
import type { SepoliaV2Config } from "./config";
import { DECISION_LOG_SCHEMA, type DecisionLogEntry, decisionLogEntries } from "./decisionLog";
import { intentId as deriveIntentId, CRE_ACTIONS } from "./creReport";
import { type DueAction, type KeeperResult, type SkipCode, type SkippedAction } from "./keeper";
import { buildKeeperReport, keeperCalls, keeperTargetV2 } from "./keeperRead";
import { type Call, type CallResult, decodeAggregate3, encodeAggregate3, errorText } from "./multicall";
import { type HoldCode, type RebalancerResult } from "./rebalancer";
import { evaluateRebalancerExecute, type RebalancerExecuteResult } from "./rebalancerExecute";
import { buildRebalancerReport, decodeRebalancer, rebalancerCalls, rebalancerTargetV2 } from "./rebalancerRead";
import { TIERS, type SentinelResult, type Tier } from "./sentinel";
import { buildV2Report, v2Calls } from "./v2";
import type { Transport } from "./live";

export const ACTIVITY_SCHEMA = "veriyield.agent-activity/v1";
export const POLICY_SCHEMA = "veriyield.agent-policy/v1";

/** Shown on every response. The feed is not an audit trail: it is recomputed on each (cached) read. */
export const ACTIVITY_NOTICE =
  "Current decisions computed at read time, not a persisted audit history. Agents 1, 2 and 3A are propose-only: nothing here was signed or sent, and the decisions are recomputed from live Base Sepolia reads on each request.";
export const POLICY_LABEL = "Enforced by agent runner";
export const POLICY_NOTICE =
  "Read-only snapshot of the agent runner's reviewed config (cre/peg-rate-verification/config.sepolia-v2.json). There is no PUT in M1. The x402 spend gate is off until the Agent Firm integration (1.17); its spend and usage fields are null.";

export const SOURCES = ["chainlink", "guardrail", "agent_firm", "agent"] as const;
export type ActivitySource = (typeof SOURCES)[number];
export const OUTCOMES = ["ok", "blocked", "warning", "critical", "error", "info"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const AGENT_IDS = { sentinel: "agent-1-sentinel", keeper: "agent-2-keeper", rebalancer: "agent-3a-rebalancer", rebalancerExecute: "agent-3b-rebalancer" } as const;
export type AgentId = (typeof AGENT_IDS)[keyof typeof AGENT_IDS];

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

// ---------------------------------------------------------------- the read

export type Reader = (calls: Call[], block: "finalized" | "latest") => Promise<CallResult[]>;

/** One Multicall3 aggregate3 eth_call through an injected transport (the route passes httpTransport). */
export const transportReader = (t: Transport, cfg: Pick<SepoliaV2Config, "chainName" | "multicall3">): Reader => async (calls, block) =>
  decodeAggregate3(await t.evmCall(cfg.chainName, cfg.multicall3, encodeAggregate3(calls), block), calls.length);

export type AgentRun = {
  chainId: number;
  network: string;
  label: string;
  vault: string;
  readAtMs: number;
  monitor: { severity: string; summary: string; passed: number; total: number } | null;
  sentinel: SentinelResult | null;
  keeper: KeeperResult | null;
  rebalancer: RebalancerResult | null;
  rebalancerExecute: RebalancerExecuteResult | null;
  /** Which of the three reads returned data. When none did the route reports unavailable. */
  reads: { check: boolean; keeper: boolean | null; rebalancer: boolean | null };
  errors: string[];
};

/**
 * One pass: the v2 check read (for the Agent 1 sentinel tier), then the keeper and rebalancer reads, with the same
 * policy the CLIs use. A failed read becomes a failed agent decision, never a throw.
 */
export async function collectAgentRun(cfg: SepoliaV2Config, read: Reader, nowMs: number): Promise<AgentRun> {
  const nowSeconds = Math.floor(nowMs / 1000);
  const errors: string[] = [];
  let checkResults: CallResult[] | null = null;
  let checkError: string | undefined;
  try {
    checkResults = await read(v2Calls(cfg), cfg.readBlock ?? "finalized");
  } catch (e) {
    checkError = errorText(e);
    errors.push("check read: " + checkError);
  }
  const report = buildV2Report(cfg, checkResults, checkError, nowSeconds);
  const sentinel = report.sentinel ? (({ markdown: _m, ...s }) => s as SentinelResult)(report.sentinel) : null;
  const tier = sentinel?.tier ?? null;
  const counted = report.checks.filter((c) => !c.informational);

  let keeper: KeeperResult | null = null;
  let keeperOk: boolean | null = null;
  const kTask = async () => {
    if (!cfg.keeper) return;
    const target = keeperTargetV2(cfg);
    let results: CallResult[] | null = null;
    let error: string | undefined;
    try {
      results = await read(keeperCalls(target, cfg.keeper), target.readBlock);
    } catch (e) {
      error = errorText(e);
      errors.push("keeper read: " + error);
    }
    const { markdown: _m, ...k } = buildKeeperReport(target, cfg.keeper, results, error, nowSeconds, tier);
    keeper = k;
    keeperOk = results !== null;
  };
  let rebalancer: RebalancerResult | null = null;
  let rebalancerExecute: RebalancerExecuteResult | null = null;
  let rebalancerOk: boolean | null = null;
  const rTask = async () => {
    if (!cfg.rebalancer) return;
    const target = rebalancerTargetV2(cfg, cfg.rebalancer);
    let results: CallResult[] | null = null;
    let error: string | undefined;
    try {
      results = await read(rebalancerCalls(target), target.readBlock);
    } catch (e) {
      error = errorText(e);
      errors.push("rebalancer read: " + error);
    }
    const snapshot = decodeRebalancer(target, results, error, nowSeconds, tier);
    const { markdown: _m, ...r } = buildRebalancerReport(target, cfg.rebalancer, results, error, nowSeconds, tier);
    rebalancer = r;
    rebalancerOk = results !== null;
    if (cfg.rebalancerExecute) {
      rebalancerExecute = evaluateRebalancerExecute(snapshot, r, cfg.rebalancerExecute, null);
    }
  };
  await Promise.all([kTask(), rTask()]);

  return {
    chainId: cfg.rebalancer?.chainId ?? cfg.keeper?.chainId ?? sentinel?.chainId ?? 84532,
    network: "eip155:" + (cfg.rebalancer?.chainId ?? cfg.keeper?.chainId ?? sentinel?.chainId ?? 84532),
    label: "Base Sepolia v2 vault",
    vault: cfg.vault.vault.toLowerCase(),
    readAtMs: nowMs,
    monitor: { severity: report.severity, summary: report.summary, passed: counted.filter((c) => c.status === "pass").length, total: counted.length },
    sentinel,
    keeper,
    rebalancer,
    rebalancerExecute,
    reads: { check: checkResults !== null, keeper: keeperOk, rebalancer: rebalancerOk },
    errors,
  };
}

/** True when no read returned anything: the route then serves its last good answer or 503, like chainlink-status. */
export const allReadsFailed = (r: AgentRun): boolean => !r.reads.check && !r.reads.keeper && !r.reads.rebalancer;

// ---------------------------------------------------------------- the entries

export type ActivityEntry = {
  id: string;
  /** No persisted sequence in M1 (nothing is stored): always null. */
  seq: null;
  /** epoch milliseconds, the time the decisions were computed */
  timestamp: number;
  source: ActivitySource;
  category: string;
  title: string;
  outcome: Outcome;
  reasoning: string;
  agentId: AgentId;
  /** bytes32 of an executeTrade / flattenToUSDC intent, else null. */
  intentId: string | null;
  correlationId: null;
  /** Always "simulation": the agents are propose-only, nothing is executed. */
  mode: "simulation";
  chainId: number;
  /** CAIP-2 */
  network: string;
  /** The public vault the decision is about (lowercase); the agents hold no wallet. */
  address: string;
  actor: null;
  txHash: null;
  prevHash: null;
  hash: null;
  chainlink: { severity: string; tier: Tier | null; passed: number | null; total: number | null; schemaRef: string };
  /** Additive: the agent's own decision fields (reason code, action, amounts, payload). Ignorable by a UI. */
  decision: {
    code: string;
    action: string | null;
    lane?: "allocation" | "trading";
    nonce?: string | null;
    amounts?: { currentDebt: string | null; targetDebt: string | null; minUsdcOut: string | null };
    payload?: string | null;
    report?: string | null;
    deliverable?: boolean | null;
    blockNumber: string | null;
    sent: false;
    requiresHumanSignature: boolean;
  };
};

const tierOutcome = (t: Tier): Outcome => (t === "CRITICAL" ? "critical" : t === "WARNING" ? "warning" : t === "WATCH" ? "info" : "ok");

const KEEPER_SKIP_OUTCOME: Record<SkipCode, Outcome> = {
  READ_FAILED: "error", DATA_UNAVAILABLE: "error",
  TOO_SOON: "ok", NOTHING_TO_BOOK: "ok", TEND_UNSUPPORTED: "ok", TEND_NOT_READY: "ok",
  REPORTER_MISWIRED: "blocked", INACTIVE: "blocked", REPORTER_LACKS_ROLE: "blocked", STRATEGY_SHUTDOWN: "blocked", VAULT_SHUTDOWN: "blocked", SENTINEL_HOLD: "blocked", PREFLIGHT_REVERTED: "blocked",
};

const REBALANCER_HOLD_OUTCOME: Record<HoldCode, Outcome> = {
  READ_FAILED: "error", SENTINEL_UNAVAILABLE: "error", FEED_UNREADABLE: "error",
  COOLDOWN: "ok", EPOCH_BUDGET_EXHAUSTED: "ok", NO_ROOM: "ok", WITHIN_BAND: "ok", TRADING_NOT_CONFIGURED: "ok", NOTHING_TO_FLATTEN: "ok", WITHIN_LIMITS: "ok",
  SENTINEL_HOLD: "blocked", VAULT_SHUTDOWN: "blocked", STRATEGY_SHUTDOWN: "blocked", STRATEGY_INACTIVE: "blocked", STRATEGY_NOT_APPROVED: "blocked", STRATEGY_IMPAIRED: "blocked", FEED_STALE: "blocked", FEED_BAD_ROUND: "blocked", FEED_DEPEG: "blocked",
};
export const keeperSkipOutcome = (c: SkipCode): Outcome => KEEPER_SKIP_OUTCOME[c];
export const rebalancerHoldOutcome = (c: HoldCode): Outcome => REBALANCER_HOLD_OUTCOME[c];

const usdc = (v: string | null | undefined) => (v == null ? null : v);

/** Stable ids: agent, code, block and action (plus the lane or a counter when two entries would still collide). */
function idFor(agent: AgentId, code: string, block: string | null, action: string | null, seen: Map<string, number>, qualifier = ""): string {
  const base = [agent, code, block ?? "noblock", action ?? "none", ...(qualifier ? [qualifier] : [])].join(":");
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : base + "#" + (n + 1);
}

export function buildActivityEntries(run: AgentRun, nowMs: number = run.readAtMs): ActivityEntry[] {
  const out: ActivityEntry[] = [];
  const seen = new Map<string, number>();
  const tier = run.sentinel?.tier ?? null;
  const common = (agentId: AgentId, schemaRef: string) => ({
    seq: null as null,
    timestamp: nowMs,
    source: "chainlink" as const,
    agentId,
    correlationId: null as null,
    mode: "simulation" as const,
    chainId: run.chainId,
    network: run.network,
    address: run.vault,
    actor: null as null,
    txHash: null as null,
    prevHash: null as null,
    hash: null as null,
    chainlink: { severity: run.monitor?.severity ?? "unknown", tier, passed: run.monitor?.passed ?? null, total: run.monitor?.total ?? null, schemaRef },
  });

  const s = run.sentinel;
  if (s) {
    const c = common(AGENT_IDS.sentinel, s.schema);
    const dec = (code: string, action: string | null, human: boolean) => ({ code, action, blockNumber: s.blockNumber, sent: false as const, requiresHumanSignature: human });
    out.push({ ...c, id: idFor(AGENT_IDS.sentinel, "TIER_" + s.tier, s.blockNumber, "assess", seen), category: "risk_tier", title: "Sentinel risk tier " + s.tier, outcome: tierOutcome(s.tier), reasoning: s.summary, intentId: null, decision: dec("TIER_" + s.tier, null, false) });
    for (const a of s.alerts) {
      const detail = a.message + (a.value != null ? " (value " + a.value + (a.threshold != null ? ", threshold " + a.threshold : "") + ")" : "");
      out.push({ ...c, id: idFor(AGENT_IDS.sentinel, a.code, s.blockNumber, "alert", seen), category: "risk_alert", title: "Sentinel " + a.tier + ": " + a.code, outcome: tierOutcome(a.tier), reasoning: detail, intentId: null, decision: dec(a.code, null, false) });
    }
    for (const p of s.proposals) {
      out.push({
        ...c, id: idFor(AGENT_IDS.sentinel, p.action, s.blockNumber, "guardian_proposal", seen, p.id), category: "guardian_proposal",
        title: "Sentinel prepared " + p.action + " (unsigned, needs the guardian's signature)", outcome: tierOutcome(p.tier),
        reasoning: p.summary + (p.triggers.length ? " Triggered by " + p.triggers.join(", ") + "." : "") + (p.expectedRevert ? " Would revert now: " + p.expectedRevert + "." : ""),
        intentId: null, decision: dec(p.action, p.action, true),
      });
    }
  }

  const k = run.keeper;
  if (k) {
    const c = common(AGENT_IDS.keeper, k.schema);
    const dec = (code: string, action: string) => ({ code, action, blockNumber: k.blockNumber, sent: false as const, requiresHumanSignature: true });
    for (const d of k.due as DueAction[]) {
      out.push({ ...c, id: idFor(AGENT_IDS.keeper, d.code, k.blockNumber, d.action, seen), category: "keeper_due", title: "Keeper: " + d.action + " is due (" + d.code + ")", outcome: "info", reasoning: d.detail, intentId: null, decision: dec(d.code, d.action) });
    }
    for (const x of k.skipped as SkippedAction[]) {
      out.push({ ...c, id: idFor(AGENT_IDS.keeper, x.code, k.blockNumber, x.action, seen), category: "keeper_skip", title: "Keeper: " + x.action + " not sent (" + x.code + ")", outcome: KEEPER_SKIP_OUTCOME[x.code], reasoning: x.detail, intentId: null, decision: dec(x.code, x.action) });
    }
  }

  const r = run.rebalancer;
  if (r) {
    const c = common(AGENT_IDS.rebalancer, r.schema);
    const lines: DecisionLogEntry[] = decisionLogEntries({ mode: "live-rpc", scenario: null, rebalancer: r }, run.chainId, nowMs);
    for (const l of lines) {
      const lane = r.lanes.find((x) => x.lane === l.lane)!;
      const p = lane.proposal;
      const propose = l.decision === "propose";
      const flatten = propose && l.action === "flattenToUSDC" && p != null && l.nonce != null;
      const strategy = flatten ? String(p!.args.strategy ?? "") : "";
      out.push({
        ...c, id: idFor(AGENT_IDS.rebalancer, l.code, l.blockNumber, l.action ?? "hold", seen, l.lane), category: propose ? "rebalance_proposal" : "rebalance_hold",
        title: propose ? "Rebalancer proposes " + l.action + " (" + l.code + ")" : "Rebalancer holds the " + l.lane + " lane (" + l.code + ")",
        outcome: propose ? "info" : REBALANCER_HOLD_OUTCOME[lane.hold!.code], reasoning: l.detail,
        intentId: flatten && /^0x[0-9a-fA-F]{40}$/.test(strategy) ? deriveIntentId(run.chainId, strategy as never, BigInt(l.nonce!), CRE_ACTIONS.flattenToUSDC) : null,
        decision: { code: l.code, action: l.action, lane: l.lane, nonce: l.nonce, amounts: { currentDebt: usdc(l.amounts.currentDebt), targetDebt: usdc(l.amounts.targetDebt), minUsdcOut: usdc(l.amounts.minUsdcOut) }, payload: l.payload, report: l.report, deliverable: l.deliverable, blockNumber: l.blockNumber, sent: false, requiresHumanSignature: false },
      });
    }
  }

  const x = run.rebalancerExecute;
  if (x) {
    const c = common(AGENT_IDS.rebalancerExecute, x.schema);
    const code = x.hold?.code ?? "ENCODED";
    out.push({
      ...c,
      id: idFor(AGENT_IDS.rebalancerExecute, code, x.blockNumber, "setTargetDebt", seen),
      category: "rebalance_execute",
      title: "Rebalancer execute holds (" + code + ")",
      outcome: x.hold ? "blocked" : "info",
      reasoning: (x.hold?.detail ?? "report encoded") + " Adapter " + (x.adapter ?? "not deployed") + ". Mode simulation, sent false.",
      intentId: null,
      decision: { code, action: "setTargetDebt", nonce: x.nonce, payload: x.payload, report: x.report, deliverable: false, blockNumber: x.blockNumber, sent: false, requiresHumanSignature: false },
    });
  }
  return out;
}

// ---------------------------------------------------------------- the query

export type ActivityQuery = { wallet: string | null; source: ActivitySource | null; limit: number; offset: number; agentId: string | null; outcome: Outcome | null; category: string | null; since: number | null };
const KEYS = new Set(["wallet", "source", "limit", "cursor", "agentId", "outcome", "category", "since"]);
const CURSOR_PREFIX = "o1.";

export const encodeCursor = (offset: number) => CURSOR_PREFIX + offset;

/** Strict: an unknown, repeated or malformed parameter is a 400 (the same posture as /api/chainlink-status). */
export function parseActivityQuery(params: URLSearchParams): { ok: true; query: ActivityQuery } | { ok: false; error: string } {
  const seen = new Set<string>();
  for (const k of params.keys()) {
    if (!KEYS.has(k)) return { ok: false, error: "unknown parameter " + k };
    if (seen.has(k)) return { ok: false, error: "repeated parameter " + k };
    seen.add(k);
  }
  const get = (k: string) => params.get(k);
  const q: ActivityQuery = { wallet: null, source: null, limit: DEFAULT_LIMIT, offset: 0, agentId: null, outcome: null, category: null, since: null };
  const wallet = get("wallet");
  if (wallet !== null) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) return { ok: false, error: "wallet must be a 0x address" };
    q.wallet = wallet.toLowerCase();
  }
  const source = get("source");
  if (source !== null) {
    if (!(SOURCES as readonly string[]).includes(source)) return { ok: false, error: "source must be one of " + SOURCES.join("|") };
    q.source = source as ActivitySource;
  }
  const limit = get("limit");
  if (limit !== null) {
    if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > MAX_LIMIT) return { ok: false, error: "limit must be an integer from 1 to " + MAX_LIMIT };
    q.limit = Number(limit);
  }
  const cursor = get("cursor");
  if (cursor !== null) {
    const m = /^o1\.(\d{1,6})$/.exec(cursor);
    if (!m) return { ok: false, error: "cursor is not one this API issued" };
    q.offset = Number(m[1]);
  }
  const agentId = get("agentId");
  if (agentId !== null) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(agentId)) return { ok: false, error: "agentId is malformed" };
    q.agentId = agentId;
  }
  const outcome = get("outcome");
  if (outcome !== null) {
    if (!(OUTCOMES as readonly string[]).includes(outcome)) return { ok: false, error: "outcome must be one of " + OUTCOMES.join("|") };
    q.outcome = outcome as Outcome;
  }
  const category = get("category");
  if (category !== null) {
    if (!/^[a-z0-9_]{1,64}$/.test(category)) return { ok: false, error: "category is malformed" };
    q.category = category;
  }
  const since = get("since");
  if (since !== null) {
    if (!/^\d{1,15}$/.test(since)) return { ok: false, error: "since must be epoch milliseconds" };
    q.since = Number(since);
  }
  return { ok: true, query: q };
}

/** Filter, order (newest first, stable) and page. guardrail, agent_firm and agent are valid sources that this side leaves empty. */
export function selectEntries(all: ActivityEntry[], q: ActivityQuery): { entries: ActivityEntry[]; nextCursor?: string } {
  const filtered = all
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => (q.source === null || e.source === q.source) && (q.wallet === null || e.address === q.wallet || e.actor === q.wallet) && (q.agentId === null || e.agentId === q.agentId) && (q.outcome === null || e.outcome === q.outcome) && (q.category === null || e.category === q.category) && (q.since === null || e.timestamp >= q.since))
    .sort((a, b) => b.e.timestamp - a.e.timestamp || a.i - b.i)
    .map(({ e }) => e);
  const page = filtered.slice(q.offset, q.offset + q.limit);
  const next = q.offset + q.limit;
  return next < filtered.length ? { entries: page, nextCursor: encodeCursor(next) } : { entries: page };
}

export function buildActivityResponse(run: AgentRun, q: ActivityQuery, opts: { nowMs: number; stale?: boolean; runner: unknown }) {
  const all = buildActivityEntries(run, run.readAtMs);
  const { entries, nextCursor } = selectEntries(all, q);
  return {
    ok: true as const,
    schema: ACTIVITY_SCHEMA,
    updatedAt: new Date(run.readAtMs).toISOString(),
    stale: opts.stale === true,
    persisted: false as const,
    notice: ACTIVITY_NOTICE,
    runner: opts.runner,
    enforcement: { mode: "none" as const, runtimeSeenAt: null },
    read: {
      chainId: run.chainId, network: run.network, label: run.label, vault: run.vault, sentinelTier: run.sentinel?.tier ?? null,
      monitor: run.monitor, reads: run.reads, blockNumbers: { check: run.sentinel?.blockNumber ?? null, keeper: run.keeper?.blockNumber ?? null, rebalancer: run.rebalancer?.blockNumber ?? null },
    },
    entries,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

// ---------------------------------------------------------------- the policy snapshot

/** The highest tier that is still allowed when an agent holds from blockedFrom upward (null: even NORMAL is held). */
export const maxAllowedTierFor = (blockedFrom: Tier): Tier | null => {
  const i = TIERS.indexOf(blockedFrom);
  return i <= 0 ? null : TIERS[i - 1]!;
};

export function buildPolicySnapshot(cfg: SepoliaV2Config, nowMs: number) {
  const keeper = cfg.keeper ?? null;
  const reb = cfg.rebalancer ?? null;
  const allowed = [keeper ? maxAllowedTierFor(keeper.tendBlockedFromTier) : undefined, reb ? maxAllowedTierFor(reb.proposalBlockedFromTier) : undefined].filter((x): x is Tier | null => x !== undefined);
  const strictest = allowed.some((x) => x === null) ? null : allowed.length ? allowed.reduce((lo, t) => (TIERS.indexOf(t!) < TIERS.indexOf(lo!) ? t : lo)) : null;
  const agents = [
    { agentId: AGENT_IDS.sentinel, proposeOnly: true, blockedFromTier: null, maxAllowedTier: null, settings: { proposals: "unsigned GuardianModule calls; a human signs", chainId: cfg.sentinel?.chainId ?? null } },
    ...(keeper ? [{ agentId: AGENT_IDS.keeper, proposeOnly: true, blockedFromTier: keeper.tendBlockedFromTier, maxAllowedTier: maxAllowedTierFor(keeper.tendBlockedFromTier), settings: { reportIntervalSeconds: keeper.reportIntervalSeconds, preflight: keeper.preflight, note: "reports are accounting-only and never held; tend is held from blockedFromTier" } }] : []),
    ...(reb ? [{ agentId: AGENT_IDS.rebalancer, proposeOnly: true, blockedFromTier: reb.proposalBlockedFromTier, maxAllowedTier: maxAllowedTierFor(reb.proposalBlockedFromTier), settings: { targetDebtBps: reb.targetDebtBps, idleBufferBps: reb.idleBufferBps, minMoveBps: reb.minMoveBps, minMoveUnits: reb.minMoveUnits, reportExpirySeconds: reb.reportExpirySeconds, receiverConfigured: reb.receiver !== null, tradingConfigured: reb.tradingStrategy !== null } }] : []),
    ...(cfg.rebalancerExecute ? [{ agentId: AGENT_IDS.rebalancerExecute, proposeOnly: true, blockedFromTier: reb?.proposalBlockedFromTier ?? null, maxAllowedTier: reb ? maxAllowedTierFor(reb.proposalBlockedFromTier) : null, settings: { executeEnabled: cfg.rebalancerExecute.executeEnabled, adapterConfigured: cfg.rebalancerExecute.adapter !== null, maxDeltaBps: cfg.rebalancerExecute.maxDeltaBps, mode: "simulation", sent: false } }] : []),
  ];
  const policy = {
    enabled: false,
    mode: "off" as const,
    maxPerCallUsdc: null,
    maxSpendUsdcPerPeriod: null,
    period: null,
    maxCallsPerPeriod: null,
    maxAllowedTier: strictest,
    failMode: "closed" as const,
    appliesTo: null,
    capabilityAllowlist: [] as string[],
    allowedNetworks: [] as string[],
    maxQuoteDriftBps: null,
    walletAddress: null,
    configHash: "",
    updatedAt: null,
    source: "repo-config" as const,
  };
  policy.configHash = keccak256(toBytes(JSON.stringify({ policy: { ...policy, configHash: undefined }, agents })));
  return {
    ok: true as const,
    schema: POLICY_SCHEMA,
    label: POLICY_LABEL,
    notice: POLICY_NOTICE,
    updatedAt: new Date(nowMs).toISOString(),
    stale: false,
    policy,
    usage: { spentUsdc: null, callsUsed: null, periodStart: null, periodResetAt: null, lastCallAt: null },
    availableSkills: [] as unknown[],
    enforcement: { mode: "runner-config" as const, runtimeSeenAt: null, hardCeilings: { maxPerCallUsdc: null, maxSpendUsdcPerPeriod: null } },
    agents,
  };
}

export { DECISION_LOG_SCHEMA };
