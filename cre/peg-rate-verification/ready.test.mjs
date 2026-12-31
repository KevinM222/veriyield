// Tests for `npm run cre:ready` / `npm run cre:deploy` (cre/scripts). Plain .mjs so tsc ignores it.
// The CLI integration tests point VERIYIELD_CRE_BIN at a FAKE `cre` shell script that only logs its arguments,
// so nothing here can contact Chainlink, deploy, or touch a key. The real CLI is never run by these tests.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEPLOYABLE_TARGETS, DEPLOY_OPT_IN_ENV, deployOptInGate, forbiddenCommandScan } from "../scripts/lib/gates.mjs";
import { DEPLOY_TARGET, WORKFLOW_NAME, WORKFLOW_PATH, accessGate, baseConstantsGate, deployArgs, loginGate, mainnetDefaultsGate, parseBaseConstants, parseWhoami, pauseArgs, readBudgetGate, simulationRunGate, testnetAllocatorPinGate, verifyCommands } from "../scripts/lib/ready.mjs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const sepoliaCfg = JSON.parse(read("./config.sepolia.json"));
const sepoliaReport = JSON.parse(read("./fixtures/real-sepolia.json"));
const baseConstants = read("../../contracts/src/libraries/BaseConstants.sol");
const testnetLimits = JSON.parse(read("./testnet-allocator-limits.json"));
const writerCfg = JSON.parse(read("../veriyield-writer/config.sepolia.json"));
const goLiveDoc = read("../../docs/cre-go-live.md");

// What `cre whoami` v1.42.0 prints (captured 5 Dec 2026), with the access line varied.
const whoami = (access) => `Initializing...\nFetching account details...\n\nAccount Details\n╭────────────────────────────╮\n│ Email:             kmandracchia@bnl.gov │\n│ Organization ID:   org_GaZ0T4ZzjAbdWqhp │\n│ Organization Name: VeriYield            │\n│ Deploy Access:     ${access.padEnd(20)} │\n╰────────────────────────────╯\n`;

describe("parseWhoami", () => {
  it("reads the real `cre whoami` box", () => {
    const w = parseWhoami(whoami("Not enabled"));
    expect(w).toMatchObject({ signedIn: true, email: "kmandracchia@bnl.gov", orgId: "org_GaZ0T4ZzjAbdWqhp", orgName: "VeriYield", deployAccess: "not-enabled" });
    expect(parseWhoami(whoami("Enabled")).deployAccess).toBe("enabled");
  });
  it("is not fooled by 'Not enabled' containing 'enabled', and unknown text stays unknown", () => {
    expect(parseWhoami(whoami("Not enabled")).deployAccess).not.toBe("enabled");
    expect(parseWhoami(whoami("Pending review")).deployAccess).toBe("unknown");
  });
  it("detects signed-out and transient API failures", () => {
    expect(parseWhoami("Error: not logged in").signedIn).toBe(false);
    const t = parseWhoami("Error: cre api returned HTTP 520");
    expect(t.signedIn).toBe(false);
    expect(t.transient).toBe(true);
    expect(loginGate(t).detail).toContain("retry");
    expect(loginGate(parseWhoami("")).detail).toContain("cre login");
  });
});

describe("accessGate", () => {
  it("passes only when Deploy Access is Enabled", () => {
    expect(accessGate(parseWhoami(whoami("Enabled"))).ok).toBe(true);
    const no = accessGate(parseWhoami(whoami("Not enabled")));
    expect(no.ok).toBe(false);
    expect(no.detail).toContain("Not enabled");
    expect(accessGate(parseWhoami(whoami("Maybe"))).ok).toBe(false);
    expect(accessGate(parseWhoami("")).ok).toBe(false);
  });
});

describe("deploy opt-in (blocks by default)", () => {
  it("is blocked with no env, a wrong value, a list, or a non-deployable target", () => {
    expect(deployOptInGate({}).ok).toBe(false);
    expect(deployOptInGate({}).detail).toContain("Kevin's explicit approval");
    expect(deployOptInGate({ [DEPLOY_OPT_IN_ENV]: "1" }).ok).toBe(false);
    expect(deployOptInGate({ [DEPLOY_OPT_IN_ENV]: "true" }).ok).toBe(false);
    expect(deployOptInGate({ [DEPLOY_OPT_IN_ENV]: "sepolia-settings,solana-settings" }).ok).toBe(false);
    expect(deployOptInGate({ [DEPLOY_OPT_IN_ENV]: "solana-settings" }, "solana-settings").ok).toBe(false);
    expect(deployOptInGate({ [DEPLOY_OPT_IN_ENV]: "simulation-settings" }, "simulation-settings").ok).toBe(false);
  });
  it("passes only for exactly the deployable target", () => {
    expect(deployOptInGate({ [DEPLOY_OPT_IN_ENV]: "sepolia-settings" }).ok).toBe(true);
    expect(deployOptInGate({ [DEPLOY_OPT_IN_ENV]: " sepolia-settings " }).ok).toBe(true);
    expect(DEPLOYABLE_TARGETS).toEqual(["sepolia-settings"]);
  });
});

describe("BaseConstants parsing and drift", () => {
  it("evaluates the real constants", () => {
    const k = parseBaseConstants(baseConstants);
    expect(k.PRICE_HEARTBEAT).toBe(86400n);
    expect(k.STALENESS_MARGIN).toBe(3600n);
    expect(k.STALENESS).toBe(90000n);
  });
  it("the committed Sepolia config matches the shared BaseConstants numbers", () => {
    expect(baseConstantsGate(sepoliaCfg, baseConstants)).toMatchObject({ ok: true });
  });
  it("the testnet allocator pins match the live deployment limits, not the mainnet defaults", () => {
    expect(testnetAllocatorPinGate("sepolia", sepoliaCfg.sepolia.governance.allocatorExpected, testnetLimits)).toMatchObject({ ok: true });
    expect(testnetLimits.capBps).toBe(8000);
    expect(testnetLimits.minIdleBps).toBe(2000);
    expect(testnetLimits.capAbs).toBe(40_000_000_000);
  });
  it("a pin that differs from the deployment limits fails", () => {
    const bad = { ...testnetLimits, capBps: 1 };
    const r = testnetAllocatorPinGate("sepolia", bad, testnetLimits);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("capBps");
  });
  it("writer defaults match the BaseConstants mainnet limits", () => {
    const k = parseBaseConstants(baseConstants);
    expect(k.AAVE_CAP_BPS).toBe(10000n);
    expect(k.MIN_IDLE_BPS).toBe(0n);
    expect(k.MIN_IDLE).toBe(0n);
    expect(k.AAVE_CAP_ABS).toBe(50_000_000_000n);
    expect(mainnetDefaultsGate(baseConstants, writerCfg)).toMatchObject({ ok: true });
    const drifted = structuredClone(writerCfg);
    drifted.rebalancer.targetDebtBps = 1;
    drifted.rebalancer.idleBufferBps = 1;
    const bad = mainnetDefaultsGate(baseConstants, drifted);
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain("AAVE_CAP_BPS");
    expect(bad.detail).toContain("MIN_IDLE_BPS");
  });
  it("names every drifted number", () => {
    const bad = structuredClone(sepoliaCfg);
    bad.sepolia.feedHeartbeatSeconds = 3600;
    const r = baseConstantsGate(bad, baseConstants);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("feedHeartbeatSeconds");
  });
  it("fails when BaseConstants no longer states a value", () => {
    expect(baseConstantsGate(sepoliaCfg, baseConstants.replace("PRICE_HEARTBEAT", "PRICE_HB")).ok).toBe(false);
  });
});

describe("read budget (CRE allows 15 EVM reads per run)", () => {
  it("passes the committed config (3 multicalls)", () => {
    expect(readBudgetGate(sepoliaCfg)).toMatchObject({ ok: true });
  });
  it("fails when cross-checks push a run over 15", () => {
    const big = structuredClone(sepoliaCfg);
    big.sepolia.crossChecks = Array.from({ length: 13 }, (_, i) => ({ id: i }));
    expect(readBudgetGate(big).ok).toBe(false);
    big.sepolia.crossChecks = big.sepolia.crossChecks.slice(0, 12);
    expect(readBudgetGate(big).ok).toBe(true);
  });
});

describe("simulationRunGate", () => {
  it("accepts the real 26-check run, even with a real on-chain warning (health is reported, not blocking)", () => {
    expect(simulationRunGate(sepoliaReport, 26)).toMatchObject({ ok: true, health: "ok" });
    const warn = { ...sepoliaReport, severity: "warning", failedChecks: ["reporter-freshness"] };
    const r = simulationRunGate(warn, 26);
    expect(r.ok).toBe(true);
    expect(r.detail).toContain("reporter-freshness");
  });
  it("blocks on a warning only when asked to require health", () => {
    const warn = { ...sepoliaReport, severity: "warning", failedChecks: ["reporter-freshness"] };
    expect(simulationRunGate(warn, 26, { requireHealthy: true }).ok).toBe(false);
    expect(simulationRunGate(sepoliaReport, 26, { requireHealthy: true }).ok).toBe(true);
  });
  it("blocks on a short run, enabled alert delivery, or no report", () => {
    expect(simulationRunGate({ ...sepoliaReport, checks: sepoliaReport.checks.slice(1) }, 26).ok).toBe(false);
    expect(simulationRunGate({ ...sepoliaReport, alertDelivery: { status: "sent" } }, 26).ok).toBe(false);
    expect(simulationRunGate(null, 26).ok).toBe(false);
  });
});

describe("the commands (single source for scripts and docs)", () => {
  it("deploys exactly sepolia-settings from the cre/ project root, with no broadcast/--yes/unsigned flags", () => {
    expect(deployArgs()).toEqual(["workflow", "deploy", "peg-rate-verification", "--target", "sepolia-settings"]);
    for (const a of [...deployArgs(), ...pauseArgs(), ...verifyCommands().flat()]) expect(a).not.toMatch(/broadcast|--yes|unsigned|secrets|link-key|access/);
  });
  it("the workflow name matches workflow.yaml for the deploy target", () => {
    const y = read("./workflow.yaml");
    const block = y.split(/^(?=[a-z][\w-]*-settings:)/m).find((b) => b.startsWith(`${DEPLOY_TARGET}:`)) ?? "";
    expect(block).toContain(`workflow-name: "${WORKFLOW_NAME}"`);
    expect(WORKFLOW_PATH).toBe("peg-rate-verification");
  });
  it("docs/cre-go-live.md shows the exact commands the scripts use", () => {
    expect(goLiveDoc).toContain(`${DEPLOY_OPT_IN_ENV}=${DEPLOY_TARGET} npm run cre:deploy`);
    expect(goLiveDoc).toContain(`cre ${deployArgs().join(" ")}`);
    expect(goLiveDoc).toContain(`cre ${pauseArgs().join(" ")}`);
    for (const v of verifyCommands()) expect(goLiveDoc).toContain(`cre ${v.join(" ")}`);
  });
  it("the package scripts exist and the deploy-command scan still passes on package.json", () => {
    const pkg = JSON.parse(read("./package.json"));
    expect(pkg.scripts["cre:ready"]).toBe("node ../scripts/cre-ready.mjs");
    expect(pkg.scripts["cre:deploy"]).toBe("node ../scripts/cre-deploy.mjs");
    expect(forbiddenCommandScan({ "package.json": JSON.stringify(pkg, null, 2) }).ok).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------ fake-CLI runs
const fakeCli = ({ access, signedIn = true, report = sepoliaReport }) => {
  const dir = mkdtempSync(join(tmpdir(), "fake-cre-"));
  const log = join(dir, "calls.log");
  const files = { who: join(dir, "who.txt"), sim: join(dir, "sim.txt") };
  writeFileSync(files.who, signedIn ? whoami(access) : "Error: not logged in. Run cre login\n");
  writeFileSync(files.sim, `✓ Workflow Simulation Result:\n\n${JSON.stringify(JSON.stringify(report))}\n\n`);
  const bin = join(dir, "cre");
  writeFileSync(bin, `#!/usr/bin/env bash\necho "$@" >> "${log}"\ncase "$1 $2" in\n  "whoami "*) cat "${files.who}";;\n  "workflow simulate") cat "${files.sim}";;\n  *) echo "fake cre: unhandled $*" >&2; exit 9;;\nesac\n`);
  chmodSync(bin, 0o755);
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
};
const runScript = (script, args, env) => {
  const r = spawnSync("node", [new URL(`../scripts/${script}`, import.meta.url).pathname, ...args], {
    cwd: new URL("../", import.meta.url).pathname,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    timeout: 120_000,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

describe("cre-ready.mjs (fake CLI, --quick)", () => {
  it("exits 2 with a clear reason while Deploy Access is Not enabled", () => {
    const f = fakeCli({ access: "Not enabled" });
    const r = runScript("cre-ready.mjs", ["--quick"], { VERIYIELD_CRE_BIN: f.bin });
    expect(r.status).toBe(2);
    expect(r.out).toContain("FAIL  deploy access (cre whoami)");
    expect(r.out).toContain("Deploy Access: Not enabled");
    expect(r.out).toContain("PASS  simulate sepolia-settings");
    expect(r.out).toContain("Everything else is ready");
    expect(f.calls().some((c) => /workflow (deploy|activate|delete)|account access/.test(c))).toBe(false);
  });
  it("exits 2 when access is Enabled but nobody opted in", () => {
    const f = fakeCli({ access: "Enabled" });
    const r = runScript("cre-ready.mjs", ["--quick"], { VERIYIELD_CRE_BIN: f.bin });
    expect(r.status).toBe(2);
    expect(r.out).toContain("PASS  deploy access (cre whoami)");
    expect(r.out).toContain("FAIL  deploy opt-in");
  });
  it("exits 0 and prints the deploy command (without running it) when everything passes", () => {
    const f = fakeCli({ access: "Enabled" });
    const r = runScript("cre-ready.mjs", ["--quick"], { VERIYIELD_CRE_BIN: f.bin, [DEPLOY_OPT_IN_ENV]: "sepolia-settings" });
    expect(r.status).toBe(0);
    expect(r.out).toContain("READY");
    expect(r.out).toContain("This script did not deploy anything.");
    expect(f.calls().some((c) => c.startsWith("workflow deploy"))).toBe(false);
  });
  it("exits 1 (not 2) when not signed in, or when the simulation is broken", () => {
    const out = runScript("cre-ready.mjs", ["--quick"], { VERIYIELD_CRE_BIN: fakeCli({ access: "x", signedIn: false }).bin });
    expect(out.status).toBe(1);
    expect(out.out).toContain("FAIL  cre login");
    const short = runScript("cre-ready.mjs", ["--quick"], { VERIYIELD_CRE_BIN: fakeCli({ access: "Enabled", report: { ...sepoliaReport, checks: [] } }).bin, [DEPLOY_OPT_IN_ENV]: "sepolia-settings" });
    expect(short.status).toBe(1);
    expect(short.out).toContain("0 checks ran, expected 26");
  });
  it("--require-healthy blocks on a real vault warning, the default does not", () => {
    const warn = { ...sepoliaReport, severity: "warning", failedChecks: ["reporter-freshness"] };
    const f = fakeCli({ access: "Enabled", report: warn });
    const env = { VERIYIELD_CRE_BIN: f.bin, [DEPLOY_OPT_IN_ENV]: "sepolia-settings" };
    expect(runScript("cre-ready.mjs", ["--quick"], env).status).toBe(0);
    const strict = runScript("cre-ready.mjs", ["--quick", "--require-healthy"], env);
    expect(strict.status).toBe(1);
    expect(strict.out).toContain("reporter-freshness");
  });
});

describe("cre-deploy.mjs refusals (fake CLI)", () => {
  // The full readiness check runs tsc/vitest/bun, which is far too slow (and recursive) inside a unit test, so these
  // tests cover the early refusals, which happen before the readiness check starts.
  it("refuses without the opt-in env var and never calls the CLI", () => {
    const f = fakeCli({ access: "Enabled" });
    const r = runScript("cre-deploy.mjs", [], { VERIYIELD_CRE_BIN: f.bin });
    expect(r.status).toBe(3);
    expect(r.out).toContain("REFUSED");
    expect(f.calls()).toEqual([]);
  });
  it("refuses a wrong opt-in value", () => {
    const f = fakeCli({ access: "Enabled" });
    const r = runScript("cre-deploy.mjs", ["--dry-run"], { VERIYIELD_CRE_BIN: f.bin, [DEPLOY_OPT_IN_ENV]: "all" });
    expect(r.status).toBe(3);
    expect(f.calls()).toEqual([]);
  });
});
