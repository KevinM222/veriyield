// Tests for cre/scripts (monitor:report summary + predeploy gates). Plain .mjs so tsc ignores it;
// vitest runs it with the rest. Fixtures are real simulation results captured on 3 Dec 2026.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { alertingOffGate, configSanityGate, forbiddenCommandScan, liveMonitorWorkflowGate, manifestGate, secretScan, simulationGate, solanaConfigGate, solanaLiveGate, workflowYamlGate } from "../scripts/lib/gates.mjs";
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
  it("workflow.yaml has three targets: two do-not-deploy and the sepolia deploy candidate", () => {
    const r = workflowYamlGate(readFileSync(new URL("./workflow.yaml", import.meta.url), "utf8"));
    expect(r.ok).toBe(true);
    expect(r.detail).toContain("3 targets");
    expect(r.detail).toContain('2 marked "Do not deploy"');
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
