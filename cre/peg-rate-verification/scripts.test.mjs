// Tests for cre/scripts (monitor:report summary + predeploy gates). Plain .mjs so tsc ignores it;
// vitest runs it with the rest. Fixtures are real simulation results captured on 3 Dec 2026.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { alertingOffGate, configSanityGate, forbiddenCommandScan, liveMonitorWorkflowGate, manifestGate, secretScan, simulationGate, solanaConfigGate, solanaLiveGate, workflowYamlGate, writerGate } from "../scripts/lib/gates.mjs";
import { assessChain, buildTargets, formatReport, probeEndpoint, updatedAtOf } from "../scripts/lib/rpcProbe.mjs";
import { compareRuns, explain, extractReport, summarize } from "../scripts/lib/summary.mjs";

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const mainnet = load("./fixtures/real-mainnet.json");
const sepolia = load("./fixtures/real-sepolia.json");
const manifest = load("../../contracts/deployments/base-sepolia.json");
const monitorCfg = load("./config.simulation.json");
const sepoliaCfg = load("./config.sepolia.json");
const NOW = new Date("2026-12-03T19:40:00Z");

const withCheck = (rep, name, patch) => {
  const checks = rep.checks.map((c) => (c.name === name ? { ...c, ...patch } : c));
  const failed = checks.filter((c) => c.status === "fail");
  const sev = failed.some((c) => c.severity === "critical") ? "critical" : failed.length ? "warning" : "ok";
  return { ...rep, checks, severity: sev, failedChecks: failed.map((c) => c.name), summary: `${failed.length ? "FAIL" : "PASS"}: ${checks.length - failed.length}/${checks.length} checks passed` };
};

describe("extractReport", () => {
  it("pulls the double-encoded JSON out of raw simulate output", () => {
    const inner = JSON.stringify({ ok: true, summary: "PASS: 1/1" });
    const log = `noise\n✓ Workflow Simulation Result:\n${JSON.stringify(inner)}\n\n2026 [SIMULATION] done`;
    expect(extractReport(log)).toEqual({ ok: true, summary: "PASS: 1/1" });
  });
  it("returns null when there is no result or it is malformed", () => {
    expect(extractReport("Error: cre api returned HTTP 520")).toBeNull();
    expect(extractReport('Simulation Result:\n"{not json"\n')).toBeNull();
  });
});

describe("summarize (real fixtures)", () => {
  const s = summarize({ monitor: mainnet, sepolia }, null, { now: NOW });
  it("says HEALTHY with the total check count and ET timestamp", () => {
    expect(s.worst).toBe("ok");
    expect(s.text).toContain("OVERALL: HEALTHY (65/65 checks passing)");
    expect(s.text).toContain("2:40 PM ET");
  });
  it("shows the key numbers in plain English", () => {
    expect(s.text).toContain("USDC: 0.9995 (base) to 0.9998 (optimism); chains differ by 3.02 bps");
    expect(s.text).toContain("ETH: chains differ by 73.4 bps");
    expect(s.text).toContain("L2 sequencers: base up, arbitrum up, optimism up");
    expect(s.text).toContain("Aave USDC supply APY: 2.98% to 8.19% across 6 chains");
    expect(s.text).toContain("Backing vs booked assets: +0.004 bps (fully backed)");
    expect(s.text).toContain("Withdraw liquidity: covered (6.000001 USDC idle + 3.999999 USDC pulled from the strategy");
    expect(s.text).toContain("Booked idle vs real cash: reconciled");
    expect(s.text).toMatch(/Read latest block \d+, (\d+s|\d+ min) old/);
    expect(s.text).toContain("Deposits: open");
    expect(s.text).toContain("Strategy holds 40.0% of assets (cap 80%)");
    expect(s.text).toContain("Shutdown: none recorded");
    expect(s.text).toContain("Chains: Ethereum 5/5, Base 6/6");
  });
  it("fits on one screen and is read-only", () => {
    expect(s.text.split("\n").length).toBeLessThanOrEqual(30);
    expect(s.text).toContain("nothing was deployed");
    expect(s.text).toContain("no previous run saved yet");
  });
});

describe("summarize with problems", () => {
  const bad = withCheck(withCheck(sepolia, "deposits-paused", { status: "fail", detail: "guardian pause active until 1 (7200s left)" }), "reporter-freshness", { status: "fail", detail: "strategy last reported 200000s ago (max 172800s)" });
  const s = summarize({ monitor: mainnet, sepolia: bad }, null, { now: NOW });
  it("flags critical first with an explanation and the runbook", () => {
    expect(s.worst).toBe("critical");
    expect(s.text).toContain("OVERALL: ACTION NEEDED");
    const i = s.text.indexOf("[CRITICAL] deposits-paused");
    const j = s.text.indexOf("[WARNING] reporter-freshness");
    expect(i).toBeGreaterThan(0);
    expect(j).toBeGreaterThan(i);
    expect(s.text).toContain("Deposits are paused (guardian pause or never opened)");
    expect(s.text).toContain("Deposits: BLOCKED");
    expect(s.text).toContain("docs/cre-alert-runbook.md");
  });
  it("a warning-only run is NEEDS ATTENTION", () => {
    const w = summarize({ monitor: withCheck(mainnet, "cross:eth-usd:spread", { status: "fail", detail: "ETH/USD spread 300.00 bps across 6 chains (low a 1, high b 2; warn > 200 bps)" }), sepolia }, null, { now: NOW });
    expect(w.worst).toBe("warning");
    expect(w.text).toContain("OVERALL: NEEDS ATTENTION");
  });
  it("a profile that could not run is ACTION NEEDED with the reason", () => {
    const m = summarize({ monitor: null, sepolia }, null, { now: NOW, errors: { monitor: "HTTP 520" } });
    expect(m.worst).toBe("critical");
    expect(m.text).toContain("COULD NOT RUN (HTTP 520)");
    expect(m.text).toContain("Sepolia vault (testnet): HEALTHY");
  });
  it("caps the problem list at 8 and says how many more", () => {
    let r = mainnet;
    for (const c of mainnet.checks.slice(0, 10)) r = withCheck(r, c.name, { status: "fail", detail: "x" });
    const many = summarize({ monitor: r, sepolia }, null, { now: NOW });
    expect(many.text).toContain("... and 2 more");
  });
});

describe("summarize flow problems", () => {
  it("a cash shortfall and a stale read are flagged with plain-English explanations", () => {
    let rep = withCheck(sepolia, "vault-idle-cash-shortfall", { status: "fail", detail: "booked idle 6000001 units but the vault holds only 5000000 units of USDC: 1000001 units missing (tolerance 1)" });
    rep = withCheck(rep, "withdraw-liquidity", { status: "fail", detail: "a 10 USDC withdrawal is NOT covered: idle 5 USDC + strategy pullable 4 USDC" });
    rep = withCheck(rep, "read-lag", { status: "fail", detail: "read at finalized block 67019807, 1368s old (max 300s): flows newer than this are not visible to this run" });
    const s = summarize({ monitor: mainnet, sepolia: rep }, null, { now: NOW });
    expect(s.worst).toBe("critical");
    expect(s.text).toContain("Booked idle vs real cash: MISMATCH");
    expect(s.text).toContain("Withdraw liquidity: NOT COVERED");
    expect(s.text).toContain("Read finalized block 67019807, 23 min old");
    expect(s.text).toContain("holds less USDC than it books as idle");
    expect(s.text).toContain("could not be paid from idle cash plus what Aave can return");
    expect(s.text).toContain("old block");
  });
});

describe("compareRuns / since last run", () => {
  it("lists new, cleared and persistent failures", () => {
    expect(compareRuns({ failedChecks: ["a", "b"] }, { failedChecks: ["b", "c"] })).toEqual({ newlyFailing: ["c"], cleared: ["a"], stillFailing: ["b"] });
    expect(compareRuns(null, { failedChecks: [] })).toBeNull();
  });
  it("is rendered with the previous run's time", () => {
    const prev = { at: "2026-12-03T14:00:00Z", monitor: { failedChecks: ["cross:eth-usd:spread"] }, sepolia: { failedChecks: [] } };
    const cur = withCheck(sepolia, "vault-backing", { status: "fail", detail: "backing could not be read" });
    const t = summarize({ monitor: mainnet, sepolia: cur }, prev, { now: NOW }).text;
    expect(t).toContain("Since last run (Dec 3, 2026, 9:00 AM ET):");
    expect(t).toContain("NEW problems: vault-backing");
    expect(t).toContain("Cleared: cross:eth-usd:spread");
    const same = summarize({ monitor: mainnet, sepolia }, { at: "x", monitor: { failedChecks: [] }, sepolia: { failedChecks: [] } }, { now: NOW }).text;
    expect(same).toContain("no change in failing checks");
  });
});

describe("explain", () => {
  it("has a specific line for every check family and a safe fallback", () => {
    const names = [...new Set([...mainnet.checks, ...sepolia.checks].map((c) => c.name))];
    for (const n of names) expect(explain(n).length).toBeGreaterThan(20);
    expect(explain("something-new")).toContain("runbook");
  });
});

describe("predeploy static gates", () => {
  it("secrets-scan passes clean files and an .env.example template", () => {
    expect(secretScan({ "cre/a.ts": "const x = 1; // 0xcA11bde05977b3631167028862bE2a173976CA11", "cre/.env.example": "# do not put keys here\n" }).ok).toBe(true);
  });
  it("secrets-scan catches keys, tokens, webhooks and .env files", () => {
    const key = `0x${"ab".repeat(32)}`;
    for (const [files, why] of [
      [{ "cre/a.ts": `const k = "${key}"` }, "64-hex"],
      [{ "cre/x.txt": `-----BEGIN EC ${"PRIVATE"} KEY-----\nabc` }, "PEM"],
      [{ "cre/x.txt": `${"PRIVATE"}_KEY=abcdef123456` }, "assigned"],
      [{ "cre/x.txt": `${"CRE_API"}_KEY = 'AbCdEf12345678'` }, "assigned"],
      [{ "cre/x.txt": `token ${"ghp"}_abcdefghijklmnopqrstuvwxyz0123456789` }, "token"],
      [{ "cre/x.txt": `https://hooks.${"slack"}.com/services/T000/B000/XXXX` }, "Slack"],
      [{ "cre/.env": "A=1" }, "forbidden file"],
      [{ "cre/x/.env.local": "A=1" }, "forbidden file"],
    ]) {
      const r = secretScan(files);
      expect([why, r.ok]).toEqual([why, false]);
    }
  });
  it("forbidden-command scan flags deploy/broadcast/access in scripts and CI, ignores comments", () => {
    expect(forbiddenCommandScan({ "ci.yml": `run: cre workflow ${"deploy"} x` }).ok).toBe(false);
    expect(forbiddenCommandScan({ "p.json": '"x": "cre account access"' }).ok).toBe(false);
    expect(forbiddenCommandScan({ "ci.yml": "run: cre workflow simulate w --broadcast" }).ok).toBe(false);
    expect(forbiddenCommandScan({ "ci.yml": "# never run cre workflow deploy\nrun: npx vitest run" }).ok).toBe(true);
  });
  it("workflow.yaml: every target needs the do-not-deploy note except the one deploy candidate", () => {
    const t = (name, a) => `${name}:\n  user-workflow:\n    workflow-name: "x-${name}"\n    # ${a}\n    deployment-registry: "private"\n  workflow-artifacts:\n    config-path: "./config.${name === "sepolia-settings" ? "sepolia" : "other"}.json"\n    secrets-path: ""\n`;
    const cand = t("sepolia-settings", "Deploy candidate: read-only").replace("x-sepolia-settings", "veriyield-sepolia-vault-monitor");
    expect(workflowYamlGate(`${t("a-settings", "Do not deploy")}${cand}`).ok).toBe(true);
    expect(workflowYamlGate(`${t("a-settings", "fine")}${cand}`).ok).toBe(false); // a non-candidate lost its note
    expect(workflowYamlGate(t("only-settings", "Do not deploy")).ok).toBe(false);
    expect(workflowYamlGate(readFileSync(new URL("./workflow.yaml", import.meta.url), "utf8")).ok).toBe(true);
  });
  it("writer gate accepts the committed simulation config and rejects a live adapter", () => {
    const yaml = readFileSync(new URL("../veriyield-writer/workflow.yaml", import.meta.url), "utf8");
    const writer = load("../veriyield-writer/config.sepolia.json");
    const v2 = load("./config.sepolia-v2.json");
    expect(writerGate(yaml, writer, v2).ok).toBe(true);
    expect(writerGate(yaml, { ...writer, rebalancerAdapter: "0x1111111111111111111111111111111111111111" }, v2).ok).toBe(false);
  });
  it("alerting must be off with no URL in every config", () => {
    expect(alertingOffGate({ a: monitorCfg, b: sepoliaCfg }).ok).toBe(true);
    expect(alertingOffGate({ a: { ...monitorCfg, alerting: { enabled: true, relayUrl: "https://x.example" } } }).ok).toBe(false);
    expect(alertingOffGate({ a: { ...monitorCfg, alerting: { enabled: false, relayUrl: "https://x.example" } } }).ok).toBe(false);
    expect(alertingOffGate({ a: { cronSchedule: "x" } }).ok).toBe(false);
  });
  it("manifest gate passes on the committed config and names every drifted address", () => {
    expect(manifestGate(sepoliaCfg, manifest)).toMatchObject({ ok: true });
    const drifted = structuredClone(sepoliaCfg);
    drifted.sepolia.governance.guardianModule = "0x0000000000000000000000000000000000000bad";
    drifted.sepolia.vault.vault = "0x0000000000000000000000000000000000000001";
    const r = manifestGate(drifted, manifest);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("guardianModule");
    expect(r.detail).toContain("vault (config");
    expect(manifestGate(sepoliaCfg, { ...manifest, chainId: 8453 }).ok).toBe(false);
    expect(manifestGate(sepoliaCfg, { ...manifest, roleManager: undefined }).detail).toContain("roleManager");
  });
  it("config sanity passes the committed configs and catches bad sources and cron", () => {
    expect(configSanityGate(monitorCfg, sepoliaCfg).ok).toBe(true);
    const bad = structuredClone(monitorCfg);
    bad.monitor.chains[0].feeds[0].source = "https://example.com/feed";
    bad.cronSchedule = "*/15 * * * *";
    const r = configSanityGate(bad, sepoliaCfg);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("not a docs.chain.link page");
    expect(r.detail).toContain("cron is not six fields");
  });
  it("simulation gate demands a clean, full, alert-disabled pass", () => {
    expect(simulationGate("m", mainnet, 39).ok).toBe(true);
    expect(simulationGate("s", sepolia, 26).ok).toBe(true);
    expect(simulationGate("s", sepolia, 27).detail).toContain("26 checks ran, expected 27");
    expect(simulationGate("s", withCheck(sepolia, "vault-backing", { status: "fail" }), 26).ok).toBe(false);
    expect(simulationGate("s", { ...sepolia, alertDelivery: { status: "sent" } }, 26).detail).toContain("expected \"disabled\"");
    expect(simulationGate("s", null).ok).toBe(false);
  });
});

describe("solana gates", () => {
  const solanaCfg = load("./config.solana.json");
  const project = readFileSync(new URL("../project.yaml", import.meta.url), "utf8");
  const clone = () => JSON.parse(JSON.stringify(solanaCfg));

  it("accepts the committed config and project.yaml", () => {
    const r = solanaConfigGate(solanaCfg, project);
    expect(r.ok).toBe(true);
    expect(r.detail).toContain("1 feed(s) in one read, 1 cross-check(s)");
  });
  it("alerting-off covers config.solana.json", () => {
    expect(alertingOffGate({ "config.solana.json": solanaCfg }).ok).toBe(true);
    const on = clone();
    on.alerting.enabled = true;
    expect(alertingOffGate({ "config.solana.json": on }).ok).toBe(false);
  });
  it("rejects an undocumented source, a stablecoin feed, a bad cron and a missing RPC", () => {
    const a = clone();
    a.solana.feeds[0].source = "trust me";
    expect(solanaConfigGate(a, project).detail).toContain("not a docs.chain.link RDD");
    const b = clone();
    b.solana.feeds[0].kind = "stablecoin";
    expect(solanaConfigGate(b, project).detail).toContain("no official USDC/USD");
    const c = clone();
    c.cronSchedule = "0 */15 * * *";
    expect(solanaConfigGate(c, project).detail).toContain("six fields");
    expect(solanaConfigGate(solanaCfg, "targets:\n").detail).toContain("no RPC for solana-mainnet");
  });
  it("the live gate requires a clean 5-check pass", () => {
    const ok = { ok: true, severity: "ok", summary: "PASS: 5/5 checks passed", checks: [1, 2, 3, 4, 5] };
    expect(solanaLiveGate(ok, 5).ok).toBe(true);
    expect(solanaLiveGate({ ...ok, checks: [1] }, 5).detail).toContain("expected 5");
    expect(solanaLiveGate({ ...ok, ok: false, severity: "warning", summary: "FAIL" }, 5).ok).toBe(false);
    expect(solanaLiveGate(null, 5).ok).toBe(false);
  });
  it("workflow.yaml has four targets: three do-not-deploy (incl. sepolia-v2-settings) and the sepolia deploy candidate", () => {
    const yaml = readFileSync(new URL("./workflow.yaml", import.meta.url), "utf8");
    const r = workflowYamlGate(yaml);
    expect(r.ok).toBe(true);
    const targets = yaml.split("\n").filter((l) => /^[a-z0-9-]+-settings:\s*$/.test(l)).map((l) => l.trim().slice(0, -1));
    expect(targets).toEqual(["simulation-settings", "sepolia-settings", "solana-settings", "sepolia-v2-settings"]);
    expect(r.detail).toContain("4 targets");
    expect(r.detail).toContain('3 marked "Do not deploy"');
    expect(r.detail).toContain("sepolia-v2-settings");
  });
});

describe("live monitor workflow gate", () => {
  const yml = readFileSync(new URL("../../.github/workflows/cre-live-monitor.yml", import.meta.url), "utf8");
  const bad = (from, to) => liveMonitorWorkflowGate(yml.replace(from, to));

  it("accepts the committed workflow", () => {
    expect(liveMonitorWorkflowGate(yml).ok).toBe(true);
  });
  it("rejects pull_request_target, extra write permissions, secrets and unpinned actions", () => {
    expect(bad("  pull_request:\n    paths", "  pull_request_target:\n    paths").detail).toContain("pull_request_target");
    expect(bad("      issues: write", "      issues: write\n      contents: write").detail).toContain("write permission beyond issues: contents");
    expect(bad("${{ secrets.GITHUB_TOKEN }}", "${{ secrets.ALCHEMY_KEY }}").detail).toContain("references secrets: ALCHEMY_KEY");
    expect(bad("actions/checkout@v4", "actions/checkout@main").detail).toContain("not version-pinned");
  });
  it("rejects a missing timeout, concurrency, fork guard, dispatch or a six-field cron", () => {
    expect(bad("timeout-minutes: 10", "").detail).toContain("no timeout-minutes");
    expect(bad("concurrency:", "xconcurrency:").detail).toContain("no concurrency group");
    expect(bad("github.event.repository.fork == false", "true").detail).toContain("no fork guard");
    expect(bad("  workflow_dispatch:", "  other:").detail).toContain("no workflow_dispatch");
    expect(bad('"11,41 * * * *"', '"0 11,41 * * * *"').detail).toContain("not five fields");
  });
  it("rejects a loosened top-level permission", () => {
    expect(bad("permissions:\n  contents: read\n\n# One run", "permissions: write-all\n\n# One run").ok).toBe(false);
  });
  it("only the job asks for issues: write, the top level stays contents: read", () => {
    const top = yml.split("jobs:")[0];
    expect(top).toMatch(/permissions:\n  contents: read/);
    expect(top).not.toMatch(/issues: write/);
  });
});

// ------------------------------------------------------------------------------------- rpc probe (npm run probe:rpcs)

describe("rpc probe", () => {
  const rpcs = load("./live.rpcs.json");
  const word = (n) => BigInt(n).toString(16).padStart(64, "0");
  const round = (updatedAt) => `0x${word(1)}${word(300000000000)}${word(updatedAt - 5)}${word(updatedAt)}${word(1)}`;
  const reply = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result }) });
  const fail = (status) => ({ ok: false, status, json: async () => ({}) });
  const mock = (handlers) => async (url, init) => {
    const body = JSON.parse(init.body);
    const h = handlers[new URL(url).host];
    if (!h) throw new Error("ECONNRESET");
    return h(body);
  };
  const evm = { url: "https://a.example/rpc", kind: "evm", chainId: 137, feed: "0xF9680D99D6C9589e2a93a78A04A279e509205945" };

  it("updatedAt is the fourth word of latestRoundData; junk is null", () => {
    expect(updatedAtOf(round(1_700_000_123))).toBe(1_700_000_123);
    expect(updatedAtOf("0x")).toBeNull();
    expect(updatedAtOf("nope")).toBeNull();
    expect(updatedAtOf(undefined)).toBeNull();
  });

  it("a healthy endpoint answers eth_chainId and a finalized eth_call, and the call asks for the finalized tag", async () => {
    const seen = [];
    const f = mock({ "a.example": (b) => { seen.push(b); return reply(b.method === "eth_chainId" ? "0x89" : round(1_700_000_000)); } });
    const r = await probeEndpoint(f, evm);
    expect(r).toMatchObject({ host: "a.example", ok: true, updatedAt: 1_700_000_000 });
    expect(seen.map((b) => b.method)).toEqual(["eth_chainId", "eth_call"]);
    expect(seen[1].params[1]).toBe("finalized");
    expect(seen[1].params[0].data).toBe("0xfeaf968c");
  });

  it("flags a wrong chain id, a 403 on the finalized call (the Arbitrum publicnode case), an rpc error and a dead host without leaking the path", async () => {
    const wrong = await probeEndpoint(mock({ "a.example": () => reply("0x1") }), evm);
    expect(wrong).toMatchObject({ ok: false });
    expect(wrong.problem).toContain("expected 137");
    const forbidden = await probeEndpoint(mock({ "a.example": (b) => (b.method === "eth_chainId" ? reply("0x89") : fail(403)) }), evm);
    expect(forbidden).toMatchObject({ ok: false, problem: "HTTP 403" });
    const rpcErr = await probeEndpoint(mock({ "a.example": (b) => (b.method === "eth_chainId" ? reply("0x89") : { ok: true, json: async () => ({ error: { code: -32000, message: "historical state not available" } }) }) }), evm);
    expect(rpcErr.problem).toContain("rpc error -32000");
    const dead = await probeEndpoint(mock({}), { ...evm, url: "https://dead.example/v2/SECRETKEY" });
    expect(dead).toMatchObject({ host: "dead.example", ok: false });
    expect(JSON.stringify(dead)).not.toContain("SECRETKEY");
  });

  it("solana: getHealth ok vs anything else", async () => {
    const t = { url: "https://s.example", kind: "solana" };
    expect((await probeEndpoint(mock({ "s.example": () => reply("ok") }), t)).ok).toBe(true);
    expect((await probeEndpoint(mock({ "s.example": () => reply("behind") }), t)).ok).toBe(false);
  });

  it("assessChain: first answering endpoint is the reference; a lagging fallback is not comparable; severity follows usable count", () => {
    const ok = (host, updatedAt) => ({ host, ok: true, updatedAt, ms: 1 });
    const a = assessChain([ok("p", 1000), ok("q", 1100), ok("r", 1900)]);
    expect(a.rows.map((r) => r.verdict)).toEqual(["ok", "ok", "lag"]);
    expect(a.usable).toBe(2);
    expect(a.severity).toBe("ok");
    expect(assessChain([ok("p", 1000), ok("r", 1900)]).severity).toBe("warning");
    const down = { host: "p", ok: false, updatedAt: null, ms: 1, problem: "HTTP 403" };
    expect(assessChain([down, ok("q", 5), ok("r", 6)]).rows[1].skew).toBe(0); // reference is the first that answers
    expect(assessChain([down, down]).severity).toBe("critical");
    expect(assessChain([ok("p", 1000), ok("q", 1300)], { lagToleranceSeconds: 299 }).rows[1].verdict).toBe("lag");
  });

  it("buildTargets covers every chain in live.rpcs.json with the right chain id and a known feed", () => {
    const groups = buildTargets(rpcs, monitorCfg, sepoliaCfg);
    const names = Object.keys(rpcs).filter((k) => !k.startsWith("_"));
    expect(groups.map((g) => g.chain)).toEqual(names);
    const pol = groups.find((g) => g.chain === "polygon-mainnet");
    expect(pol.targets.every((t) => t.chainId === 137 && t.feed === "0xF9680D99D6C9589e2a93a78A04A279e509205945")).toBe(true);
    expect(groups.find((g) => g.chain === "ethereum-testnet-sepolia-base-1").targets[0].chainId).toBe(84532);
    expect(groups.find((g) => g.chain === "solana-mainnet").targets[0].kind).toBe("solana");
  });

  it("the committed fallback list has at least two endpoints for every chain, https only, no keys, no duplicates", () => {
    for (const [name, urls] of Object.entries(rpcs)) {
      if (name.startsWith("_")) continue;
      expect(urls.length, name).toBeGreaterThanOrEqual(2);
      expect(new Set(urls).size, name).toBe(urls.length);
      for (const u of urls) {
        expect(u.startsWith("https://"), u).toBe(true);
        expect(/[?#@]|\/v\d\/[A-Za-z0-9]{16,}|api[-_]?key/i.test(u), u).toBe(false);
      }
    }
    expect(rpcs["polygon-mainnet"].length).toBeGreaterThanOrEqual(4);
    expect(rpcs["ethereum-mainnet-arbitrum-1"]).not.toContain("https://arbitrum-one-rpc.publicnode.com"); // returns 403 for finalized eth_call (4 Dec 2026)
  });

  it("formatReport prints one line per endpoint with the verdict", () => {
    const text = formatReport([{ chain: "x", assessment: assessChain([{ host: "p", ok: true, updatedAt: 1, ms: 5 }, { host: "q", ok: false, updatedAt: null, ms: 9, problem: "HTTP 403" }]) }]);
    expect(text).toContain("x: 1 usable of 2 (warning)");
    expect(text).toContain("[FAIL] q");
    expect(text).toContain("HTTP 403");
  });
});

describe("sepolia staleness config matches the vault's hook (read-only look at contracts/)", () => {
  const sol = readFileSync(new URL("../../contracts/src/libraries/BaseConstants.sol", import.meta.url), "utf8");
  const num = (name) => {
    const m = sol.match(new RegExp(`${name}\\s*=\\s*([0-9_]+)(\\s*hours)?;`));
    if (!m) throw new Error(`${name} not found in BaseConstants.sol`);
    return Number(m[1].replaceAll("_", "")) * (m[2] ? 3600 : 1);
  };
  it("heartbeat + margin in config.sepolia.json equals BaseConstants.STALENESS (PRICE_HEARTBEAT + STALENESS_MARGIN = 90,000 s)", () => {
    const cutoff = num("PRICE_HEARTBEAT") + num("STALENESS_MARGIN");
    expect(cutoff).toBe(90_000);
    expect(sepoliaCfg.sepolia.feedHeartbeatSeconds).toBe(num("PRICE_HEARTBEAT"));
    expect(sepoliaCfg.sepolia.stalenessMarginSeconds).toBe(num("STALENESS_MARGIN"));
    // the early-warning window sits strictly inside the open period: grace past the heartbeat, headroom before the cutoff
    const s = sepoliaCfg.sepolia;
    expect(s.feedHeartbeatSeconds + s.feedLateGraceSeconds).toBeLessThan(cutoff - s.feedCriticalHeadroomSeconds);
  });
});

describe("explain() for the sepolia freshness check", () => {
  it("has its own text that says deposits stop and withdrawals do not", () => {
    const text = explain("sepolia-usdc-feed-freshness");
    expect(text).toContain("90,000");
    expect(text).toContain("withdrawals do not");
  });
});
