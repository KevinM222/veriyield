import { readFileSync as nodeRead } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_NOTICE, ACTIVITY_SCHEMA, AGENT_IDS, DEFAULT_LIMIT, MAX_LIMIT, OUTCOMES, POLICY_LABEL, POLICY_SCHEMA, SOURCES,
  allReadsFailed, buildActivityEntries, buildActivityResponse, buildPolicySnapshot, collectAgentRun, encodeCursor, keeperSkipOutcome,
  maxAllowedTierFor, parseActivityQuery, rebalancerHoldOutcome, selectEntries, transportReader, type ActivityEntry, type AgentRun,
} from "./agentActivity";
import { fakeChain } from "./fakeChain";
import { decisionLogEntries } from "./decisionLog";
import { V2_NOW, answerV2, v2Cfg, type V2State } from "./fixtures.v2";
import { KEEPER_SCENARIOS } from "./keeperCli";
import { FIXTURE_RECEIVER, FIXTURE_TRADING, REBALANCER_SCENARIOS, runRebalancerCli } from "./rebalancerCli";
import { rebalancerCallCount } from "./rebalancerRead";
import { SCENARIOS as SENTINEL_SCENARIOS } from "./sentinelCli";

const readFileSync = nodeRead as unknown as (p: string, enc: string) => string;
const text = (rel: string) => readFileSync(new URL(rel, import.meta.url).pathname, "utf8");
const BASE = new URL(".", import.meta.url).pathname.replace(/\/$/, "");
const NOW_MS = V2_NOW * 1000;
const VAULT = v2Cfg.vault.vault.toLowerCase();

const cfgWith = (o: { receiver?: boolean; trading?: boolean } = {}) => ({
  ...v2Cfg,
  expectShutdown: false,
  rebalancer: { ...v2Cfg.rebalancer!, receiver: o.receiver ? FIXTURE_RECEIVER : null, tradingStrategy: o.trading ? FIXTURE_TRADING : null },
});
async function runOf(state: V2State, o: { receiver?: boolean; trading?: boolean } = {}): Promise<AgentRun> {
  return collectAgentRun(cfgWith(o), async (calls) => answerV2(calls, state), state.now * 1000);
}

const isoRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const decimalRe = /^\d+(\.\d+)?$/;

/** The contract for one entry (veriyield.agent-activity/v1 as locked 12 Dec 2026). */
function expectEntryShape(e: ActivityEntry) {
  expect(typeof e.id).toBe("string");
  expect(e.id.startsWith(e.agentId + ":")).toBe(true);
  expect(e.seq).toBeNull();
  expect(Number.isInteger(e.timestamp)).toBe(true); // epoch ms, not an ISO string
  expect(e.timestamp).toBeGreaterThan(1_000_000_000_000);
  expect(e.source).toBe("chainlink");
  expect(OUTCOMES).toContain(e.outcome);
  expect(Object.values(AGENT_IDS)).toContain(e.agentId);
  expect(e.title.length).toBeGreaterThan(0);
  expect(e.reasoning.length).toBeGreaterThan(0);
  expect(e.mode).toBe("simulation");
  expect(e.chainId).toBe(84532);
  expect(e.network).toBe("eip155:84532");
  expect(e.address).toBe(VAULT);
  expect(e.actor).toBeNull();
  expect(e.txHash).toBeNull();
  expect(e.hash).toBeNull();
  expect(e.prevHash).toBeNull();
  expect(e.decision.sent).toBe(false);
  expect(typeof e.chainlink.severity).toBe("string");
  expect(e.chainlink.schemaRef).toMatch(/^veriyield\.(sentinel|keeper|rebalancer|rebalancer-execute)\/v1$/);
  if (e.intentId !== null) expect(e.intentId).toMatch(/^0x[0-9a-f]{64}$/);
  for (const v of Object.values(e.decision.amounts ?? {})) if (v !== null) expect(v).toMatch(decimalRe);
  expect("guardrail" in e).toBe(false);
  expect("agentFirm" in e).toBe(false);
  expect(() => JSON.stringify(e)).not.toThrow();
}

const ALL_STATES: [string, V2State, { receiver?: boolean; trading?: boolean }][] = [
  ...Object.entries(SENTINEL_SCENARIOS).map(([n, s]) => ["sentinel/" + n, s.state(), {}] as [string, V2State, {}]),
  ...Object.entries(KEEPER_SCENARIOS).map(([n, s]) => ["keeper/" + n, s.state(), {}] as [string, V2State, {}]),
  ...Object.entries(REBALANCER_SCENARIOS).map(([n, s]) => ["rebalancer/" + n, s.state(), { receiver: s.receiver, trading: s.trading }] as [string, V2State, { receiver?: boolean; trading?: boolean }]),
];

describe("agent-activity/v1 entries: every scenario of Agents 1, 2 and 3A", () => {
  it.each(ALL_STATES)("%s maps to valid entries with unique ids", async (name, state, o) => {
    const run = await runOf(state, o);
    const entries = buildActivityEntries(run, state.now * 1000);
    expect(entries.length).toBeGreaterThan(0);
    entries.forEach(expectEntryShape);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
    // deterministic: the same state gives byte-identical entries
    expect(JSON.stringify(buildActivityEntries(await runOf(state, o), state.now * 1000))).toBe(JSON.stringify(entries));
    if (name.endsWith("rpc-down")) expect(allReadsFailed(run)).toBe(true);
    else expect(allReadsFailed(run)).toBe(false);
  });

  it("every entry has the three agents' fields where they apply, and nothing is ever sent", async () => {
    const run = await runOf(KEEPER_SCENARIOS["report-due"]!.state());
    const entries = buildActivityEntries(run, NOW_MS);
    expect(new Set(entries.map((e) => e.agentId))).toEqual(new Set(Object.values(AGENT_IDS)));
    expect(entries.every((e) => e.decision.sent === false && e.mode === "simulation")).toBe(true);
  });
});

describe("mapping: Agent 1 sentinel", () => {
  const tierEntry = async (sc: string) => buildActivityEntries(await runOf(SENTINEL_SCENARIOS[sc]!.state()), NOW_MS).find((e) => e.category === "risk_tier")!;
  it("maps each tier to an outcome and names the tier in the title", async () => {
    expect(await tierEntry("allocated")).toMatchObject({ outcome: "ok", title: "Sentinel risk tier NORMAL", chainlink: { tier: "NORMAL", severity: "ok" } });
    expect(await tierEntry("depeg-watch")).toMatchObject({ outcome: "info", title: "Sentinel risk tier WATCH" });
    expect(await tierEntry("depeg-warning")).toMatchObject({ outcome: "warning", title: "Sentinel risk tier WARNING" });
    expect(await tierEntry("depeg-critical")).toMatchObject({ outcome: "critical", title: "Sentinel risk tier CRITICAL" });
  });
  it("emits one entry per alert and per unsigned guardian proposal, flagged for a human signature", async () => {
    const run = await runOf(SENTINEL_SCENARIOS["depeg-critical"]!.state());
    const entries = buildActivityEntries(run, NOW_MS);
    const alerts = entries.filter((e) => e.category === "risk_alert");
    expect(alerts.map((e) => e.decision.code)).toEqual(run.sentinel!.alerts.map((a) => a.code));
    expect(alerts.some((e) => e.outcome === "critical")).toBe(true);
    const props = entries.filter((e) => e.category === "guardian_proposal");
    expect(props.length).toBe(run.sentinel!.proposals.length);
    expect(props.length).toBeGreaterThan(0);
    expect(props.every((e) => e.decision.requiresHumanSignature === true && e.decision.sent === false)).toBe(true);
  });
  it("ids are built from agent, code, block and action", async () => {
    const run = await runOf(SENTINEL_SCENARIOS["depeg-warning"]!.state());
    const e = buildActivityEntries(run, NOW_MS).find((x) => x.category === "risk_alert")!;
    expect(e.id).toBe(["agent-1-sentinel", e.decision.code, run.sentinel!.blockNumber, "alert"].join(":"));
  });
});

describe("mapping: Agent 2 keeper", () => {
  const entriesOf = async (sc: string) => buildActivityEntries(await runOf(KEEPER_SCENARIOS[sc]!.state()), NOW_MS).filter((e) => e.agentId === AGENT_IDS.keeper);
  it("a due call is info, with its reason code and the unsigned-call flag", async () => {
    const due = (await entriesOf("report-due")).filter((e) => e.category === "keeper_due");
    expect(due.length).toBeGreaterThan(0);
    expect(due[0]).toMatchObject({ outcome: "info", decision: { sent: false, requiresHumanSignature: true } });
    expect(due[0]!.title).toMatch(/^Keeper: reportStrategy is due \(/);
  });
  it("skips map to ok, blocked or error by their code", async () => {
    expect((await entriesOf("too-soon")).find((e) => e.decision.code === "TOO_SOON")!.outcome).toBe("ok");
    expect((await entriesOf("tend-held")).find((e) => e.decision.code === "SENTINEL_HOLD")!.outcome).toBe("blocked");
    expect((await entriesOf("strategy-shutdown")).find((e) => e.decision.code === "STRATEGY_SHUTDOWN")!.outcome).toBe("blocked");
    expect((await entriesOf("rpc-down")).every((e) => e.outcome === "error")).toBe(true);
  });
  it("covers every SkipCode in keeper.ts (drift test)", () => {
    const codes = [...text("keeper.ts").match(/export type SkipCode =([\s\S]*?);/)![1]!.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThanOrEqual(13);
    for (const c of codes) expect(OUTCOMES).toContain(keeperSkipOutcome(c as never));
  });
});

describe("mapping: Agent 3A rebalancer (the decision log format)", () => {
  const rebEntries = async (sc: string) => {
    const s = REBALANCER_SCENARIOS[sc]!;
    return { run: await runOf(s.state(), { receiver: s.receiver, trading: s.trading }), state: s.state() };
  };
  it("a proposal carries the payload, amounts and preview nonce; a hold carries its reason", async () => {
    const { run } = await rebEntries("live-9dec");
    const e = buildActivityEntries(run, NOW_MS).filter((x) => x.agentId === AGENT_IDS.rebalancer);
    const alloc = e.find((x) => x.decision.lane === "allocation")!;
    expect(alloc).toMatchObject({ category: "rebalance_proposal", outcome: "info", decision: { code: "INCREASE_TO_TARGET", action: "setTargetDebt", deliverable: false, amounts: { currentDebt: "0.000000", targetDebt: "15.000000" } } });
    expect(alloc.decision.payload).toMatch(/^0x[0-9a-f]{192}$/); // 96 bytes
    expect(alloc.intentId).toBeNull(); // setTargetDebt has no intent id
    const trading = e.find((x) => x.decision.lane === "trading")!;
    expect(trading).toMatchObject({ category: "rebalance_hold", outcome: "ok", decision: { code: "TRADING_NOT_CONFIGURED" } });
  });
  it("holds at WARNING and above are blocked, still reported", async () => {
    const { run } = await rebEntries("warning-hold");
    const hold = buildActivityEntries(run, NOW_MS).find((x) => x.agentId === AGENT_IDS.rebalancer && x.decision.lane === "allocation")!;
    expect(hold).toMatchObject({ outcome: "blocked", decision: { code: "SENTINEL_HOLD" } });
  });
  it("a flatten proposal exposes its intentId (the first word of the payload)", async () => {
    const { run } = await rebEntries("trading-breaker");
    const fl = buildActivityEntries(run, NOW_MS).find((x) => x.decision.action === "flattenToUSDC")!;
    expect(fl.intentId).toBe("0x" + fl.decision.payload!.slice(2, 66));
    expect(fl.decision.report).toMatch(/^0x/); // receiver configured: full report
  });
  it("is the same data the CLI writes with --log (shared decisionLogEntries)", async () => {
    const lines: string[] = [];
    const s = REBALANCER_SCENARIOS["with-receiver"]!;
    const code = await runRebalancerCli(["--mode", "fixture", "--scenario", "with-receiver", "--log", "x.jsonl"], {
      readText: () => "", writeText: () => {}, appendText: (_p, t) => lines.push(...t.trim().split("\n")), now: () => NOW_MS, out: () => {}, err: () => {},
    }, BASE);
    expect(code).toBe(0);
    const run = await runOf(s.state(), { receiver: true, trading: false });
    const direct = decisionLogEntries({ mode: "fixture", scenario: "with-receiver", rebalancer: run.rebalancer! }, 84532, NOW_MS);
    expect(lines.map((l) => JSON.parse(l))).toEqual(direct);
    const mapped = buildActivityEntries(run, NOW_MS).filter((x) => x.agentId === AGENT_IDS.rebalancer);
    expect(mapped.map((m) => [m.decision.lane, m.decision.code, m.decision.action, m.decision.nonce, m.decision.payload, m.decision.report])).toEqual(direct.map((d) => [d.lane, d.code, d.action, d.nonce, d.payload, d.report]));
  });
  it("covers every HoldCode in rebalancer.ts (drift test)", () => {
    const codes = [...text("rebalancer.ts").match(/export type HoldCode =([\s\S]*?);/)![1]!.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]!);
    expect(codes.length).toBe(19);
    for (const c of codes) expect(OUTCOMES).toContain(rebalancerHoldOutcome(c as never));
  });
});

describe("the read: Multicall3 eth_call only, one pass", () => {
  it("makes exactly three evmCall reads and nothing else", async () => {
    const fake = fakeChain({ now: V2_NOW });
    const calls: string[] = [];
    const t = { ...fake.transport, evmCall: async (...a: Parameters<typeof fake.transport.evmCall>) => { calls.push(a[1].toLowerCase()); return fake.transport.evmCall(...a); } };
    const run = await collectAgentRun({ ...v2Cfg, expectShutdown: false }, transportReader(t as never, v2Cfg), NOW_MS);
    expect(calls).toHaveLength(3);
    expect(new Set(calls)).toEqual(new Set([v2Cfg.multicall3.toLowerCase()]));
    expect(fake.seen.every((s) => s.chain === v2Cfg.chainName)).toBe(true);
    expect(run.reads).toEqual({ check: true, keeper: true, rebalancer: true });
    expect(run.sentinel!.tier).toBe("NORMAL");
  });
  it("one failed read becomes an error decision, not a throw; all three failing is reported", async () => {
    const run = await collectAgentRun({ ...v2Cfg, expectShutdown: false }, async () => { throw new Error("boom"); }, NOW_MS);
    expect(allReadsFailed(run)).toBe(true);
    expect(run.errors).toHaveLength(3);
    const partial = await collectAgentRun({ ...v2Cfg, expectShutdown: false }, async (c) => { if (c.length === rebalancerCallCount({ receiver: null, tradingStrategy: null })) throw new Error("only the rebalancer read fails"); return answerV2(c, V2_STATE); }, NOW_MS);
    expect(partial.reads.rebalancer).toBe(false);
    expect(allReadsFailed(partial)).toBe(false);
    expect(buildActivityEntries(partial, NOW_MS).find((e) => e.decision.lane === "allocation")!.outcome).toBe("error");
  });
  it("the source has no signer, key or send path", () => {
    for (const f of ["agentActivity.ts", "decisionLog.ts"]) {
      expect(text(f)).not.toMatch(/sendTransaction|sendRawTransaction|writeReport|privateKey|private-key|signMessage|signTransaction|PRIVATE_KEY|process\.env/i);
    }
  });
});
const V2_STATE = SENTINEL_SCENARIOS["live-9dec"]!.state();

describe("query parsing and paging", () => {
  const q = (s: string) => parseActivityQuery(new URLSearchParams(s));
  it("defaults and bounds", () => {
    expect(q("")).toEqual({ ok: true, query: { wallet: null, source: null, limit: DEFAULT_LIMIT, offset: 0, agentId: null, outcome: null, category: null, since: null } });
    expect(DEFAULT_LIMIT).toBe(50);
    expect(MAX_LIMIT).toBe(200);
    expect(q("limit=200")).toMatchObject({ ok: true });
    for (const bad of ["limit=0", "limit=201", "limit=x", "limit=1.5", "limit=-1"]) expect(q(bad).ok).toBe(false);
  });
  it("accepts the four locked sources and the optional filters; rejects anything else", () => {
    expect(SOURCES).toEqual(["chainlink", "guardrail", "agent_firm", "agent"]);
    for (const s of SOURCES) expect(q("source=" + s)).toMatchObject({ ok: true });
    for (const bad of ["source=x", "wallet=0x12", "wallet=abc", "outcome=bad", "since=-1", "since=yesterday", "cursor=7", "cursor=o1.", "agentId=A B", "category=A!", "foo=1", "limit=1&limit=2"]) expect(q(bad).ok, bad).toBe(false);
    expect(q("wallet=" + VAULT.toUpperCase().replace("0X", "0x"))).toMatchObject({ ok: true, query: { wallet: VAULT } });
    expect(q("outcome=blocked&agentId=agent-3a-rebalancer&category=rebalance_hold&since=1")).toMatchObject({ ok: true });
  });
  it("filters by source, wallet, agent, outcome, category and since; guardrail and agent_firm are valid and empty", async () => {
    const entries = buildActivityEntries(await runOf(KEEPER_SCENARIOS["report-due"]!.state(), {}), NOW_MS);
    const sel = (s: string) => { const p = q(s); if (!p.ok) throw new Error(p.error); return selectEntries(entries, p.query); };
    expect(sel("source=chainlink").entries).toHaveLength(entries.length);
    for (const s of ["guardrail", "agent_firm", "agent"]) expect(sel("source=" + s).entries).toEqual([]);
    expect(sel("wallet=" + VAULT).entries).toHaveLength(entries.length);
    expect(sel("wallet=0x" + "1".repeat(40)).entries).toEqual([]);
    expect(sel("agentId=agent-2-keeper").entries.every((e) => e.agentId === "agent-2-keeper")).toBe(true);
    expect(sel("outcome=info").entries.every((e) => e.outcome === "info")).toBe(true);
    expect(sel("category=keeper_due").entries.every((e) => e.category === "keeper_due")).toBe(true);
    expect(sel("since=" + (NOW_MS + 1)).entries).toEqual([]);
    expect(sel("since=" + NOW_MS).entries).toHaveLength(entries.length);
  });
  it("pages with an opaque cursor", async () => {
    const entries = buildActivityEntries(await runOf(KEEPER_SCENARIOS["report-due"]!.state()), NOW_MS);
    expect(entries.length).toBeGreaterThan(3);
    const first = selectEntries(entries, { wallet: null, source: null, limit: 3, offset: 0, agentId: null, outcome: null, category: null, since: null });
    expect(first.entries).toHaveLength(3);
    expect(first.nextCursor).toBe(encodeCursor(3));
    const p = parseActivityQuery(new URLSearchParams("limit=3&cursor=" + first.nextCursor));
    if (!p.ok) throw new Error(p.error);
    const second = selectEntries(entries, p.query);
    expect([...first.entries, ...second.entries].map((e) => e.id)).toEqual(entries.slice(0, 6).map((e) => e.id));
    const last = selectEntries(entries, { ...p.query, limit: 200, offset: 0 });
    expect(last.nextCursor).toBeUndefined();
  });
});

describe("the response", () => {
  it("is veriyield.agent-activity/v1 and says plainly that it is not a persisted audit history", async () => {
    const run = await runOf(KEEPER_SCENARIOS["report-due"]!.state());
    const res = buildActivityResponse(run, { wallet: null, source: null, limit: 50, offset: 0, agentId: null, outcome: null, category: null, since: null }, { nowMs: NOW_MS, runner: { creDonRun: false } });
    expect(res).toMatchObject({ ok: true, schema: ACTIVITY_SCHEMA, stale: false, persisted: false, enforcement: { mode: "none", runtimeSeenAt: null } });
    expect(res.updatedAt).toMatch(isoRe);
    expect(res.updatedAt).toBe(new Date(NOW_MS).toISOString());
    expect(res.notice).toBe(ACTIVITY_NOTICE);
    expect(res.notice).toContain("not a persisted audit history");
    expect(res.read).toMatchObject({ chainId: 84532, network: "eip155:84532", vault: VAULT, sentinelTier: run.sentinel!.tier });
    expect(res.entries.length).toBeGreaterThan(0);
    res.entries.forEach(expectEntryShape);
    expect(buildActivityResponse(run, { wallet: null, source: null, limit: 50, offset: 0, agentId: null, outcome: null, category: null, since: null }, { nowMs: NOW_MS, stale: true, runner: {} }).stale).toBe(true);
  });
});

describe("agent-policy/v1 snapshot", () => {
  const snap = buildPolicySnapshot(v2Cfg, NOW_MS);
  it("is read-only, labeled, and has no x402 spend until 1.17", () => {
    expect(snap).toMatchObject({ ok: true, schema: POLICY_SCHEMA, label: POLICY_LABEL, stale: false });
    expect(POLICY_LABEL).toBe("Enforced by agent runner");
    expect(snap.updatedAt).toMatch(isoRe);
    expect(snap.policy).toMatchObject({ enabled: false, mode: "off", maxPerCallUsdc: null, maxSpendUsdcPerPeriod: null, period: null, maxCallsPerPeriod: null, failMode: "closed", walletAddress: null, updatedAt: null, source: "repo-config" });
    expect(snap.usage).toEqual({ spentUsdc: null, callsUsed: null, periodStart: null, periodResetAt: null, lastCallAt: null });
    expect(snap.availableSkills).toEqual([]);
    expect(snap.enforcement).toEqual({ mode: "runner-config", runtimeSeenAt: null, hardCeilings: { maxPerCallUsdc: null, maxSpendUsdcPerPeriod: null } });
    expect("requiredRiskThreshold" in snap.policy).toBe(false);
  });
  it("maxAllowedTier is the highest tier still allowed, from the configured block tiers", () => {
    expect(maxAllowedTierFor("WARNING")).toBe("WATCH");
    expect(maxAllowedTierFor("CRITICAL")).toBe("WARNING");
    expect(maxAllowedTierFor("WATCH")).toBe("NORMAL");
    expect(maxAllowedTierFor("NORMAL")).toBeNull();
    expect(snap.policy.maxAllowedTier).toBe("WATCH");
    expect(snap.agents.map((a) => a.agentId)).toEqual(["agent-1-sentinel", "agent-2-keeper", "agent-3a-rebalancer", "agent-3b-rebalancer"]);
    expect(snap.agents.every((a) => a.proposeOnly === true)).toBe(true);
    const stricter = buildPolicySnapshot({ ...v2Cfg, rebalancer: { ...v2Cfg.rebalancer!, proposalBlockedFromTier: "WATCH" } }, NOW_MS);
    expect(stricter.policy.maxAllowedTier).toBe("NORMAL");
    expect(buildPolicySnapshot({ ...v2Cfg, rebalancer: { ...v2Cfg.rebalancer!, proposalBlockedFromTier: "NORMAL" } }, NOW_MS).policy.maxAllowedTier).toBeNull();
  });
  it("the config hash is deterministic and changes with the policy", () => {
    expect(snap.policy.configHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(buildPolicySnapshot(v2Cfg, NOW_MS + 5_000).policy.configHash).toBe(snap.policy.configHash);
    expect(buildPolicySnapshot({ ...v2Cfg, rebalancer: { ...v2Cfg.rebalancer!, targetDebtBps: 4_000 } }, NOW_MS).policy.configHash).not.toBe(snap.policy.configHash);
  });
  it("carries no secret-shaped field", () => {
    expect(JSON.stringify(snap)).not.toMatch(/key|secret|token|mnemonic|password/i);
  });
});
