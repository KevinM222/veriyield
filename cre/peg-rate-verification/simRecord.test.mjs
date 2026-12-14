// Tests for the scheduled CRE simulation record (cre/scripts/cre-sim-record.mjs, cre-sim-publish.mjs, lib/simRecord.mjs).
// Fixtures in fixtures/sim-logs are trimmed captures of real `cre workflow simulate --engine-logs` output (CLI v1.42.0, 9 Dec 2026).
// Nothing here calls the real CRE CLI, the network or a secret: the record script runs against a fake `cre` shell script,
// the publisher against a local bare git repository.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SIM_MODE, SIM_NOTICE, SIM_SCHEMA, SIM_TARGETS, SIM_V2_TARGETS, v2TargetEntry, buildSimulationRecord, parseCliVersion, parseEngineReads, simulateError, sourceFromEnv, targetEntry, validateSimulationRecord } from "../scripts/lib/simRecord.mjs";
import { jobBlocks, simulateWorkflowGate } from "../scripts/lib/simWorkflowGate.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const logs = here("./fixtures/sim-logs");
const sepoliaLog = readFileSync(`${logs}/sepolia-settings.txt`, "utf8");
const mainnetLog = readFileSync(`${logs}/simulation-settings.txt`, "utf8");
const recordScript = here("../scripts/cre-sim-record.mjs");
const publishScript = here("../scripts/cre-sim-publish.mjs");
const workflowYaml = readFileSync(here("../../.github/workflows/cre-simulate.yml"), "utf8");
// Fixed in the past: the validator rejects records dated in the future, so tests must not depend on today's clock.
const NOW = new Date("2026-12-08T13:30:00Z");

const [SEPOLIA, MAINNET] = SIM_TARGETS;
const goodRecord = () => buildSimulationRecord({ entries: [targetEntry(SEPOLIA, sepoliaLog), targetEntry(MAINNET, mainnetLog)], cliVersion: "v1.42.0", now: NOW, source: { runner: "github-actions", runUrl: "https://github.com/KevinM222/veriyield/actions/runs/123" } });

describe("parsing real simulator output", () => {
  it("reads the CLI version", () => {
    expect(parseCliVersion("CRE CLI version v1.42.0\n")).toBe("v1.42.0");
    expect(parseCliVersion("garbage")).toBeNull();
    expect(parseCliVersion(undefined)).toBeNull();
  });
  it("counts EVM reads from the engine log, and returns null (never 0) when the log has none", () => {
    expect(parseEngineReads(sepoliaLog)).toBe(3);
    expect(parseEngineReads(mainnetLog)).toBe(6);
    expect(parseEngineReads("no engine logs here")).toBeNull();
  });
  it("turns the Base Sepolia run into an entry with its failed check named", () => {
    const e = targetEntry(SEPOLIA, sepoliaLog);
    expect(e).toMatchObject({ target: "sepolia-settings", ran: true, workflow: "peg-rate-verification", total: 26, passed: 25, failedChecks: ["reporter-freshness"], severity: "warning", reads: 3, readLimit: 15 });
    expect(e.checks).toHaveLength(26);
  });
  it("turns the mainnet run into a clean 39/39 entry", () => {
    const e = targetEntry(MAINNET, mainnetLog);
    expect(e).toMatchObject({ target: "simulation-settings", ran: true, total: 39, passed: 39, failedChecks: [], severity: "ok", reads: 6 });
  });
  it("marks a target that could not run, with the reason, instead of inventing numbers", () => {
    const auth = "Initializing...\n\n! You are not logged in\n\n✗ Authentication required: not logged in and no CRE_API_KEY set\n  → Run 'cre login' interactively, or\n";
    const e = targetEntry(SEPOLIA, auth);
    expect(e).toMatchObject({ ran: false, severity: "critical", passed: 0, total: 0, reads: null });
    expect(e.error).toContain("Authentication required");
    expect(simulateError("Error: cre api returned HTTP 520", 1)).toBe("HTTP 520");
    expect(simulateError("", 3)).toBe("exit 3, no simulation result in the output");
  });
});

describe("the record carries the honest labels", () => {
  it("says local simulator, creDonRun false, broadcast false", () => {
    const r = goodRecord();
    expect(r).toMatchObject({ schema: SIM_SCHEMA, mode: SIM_MODE, creDonRun: false, broadcast: false, passed: 64, total: 65, targetsRan: 2, targetsTotal: 2, severity: "warning" });
    expect(r.notice).toBe(SIM_NOTICE);
    expect(r.notice).toContain("not a CRE DON run");
    expect(r.cli.version).toBe("v1.42.0");
  });
  it("counts only targets that ran, and lists the one that did not", () => {
    const r = buildSimulationRecord({ entries: [targetEntry(SEPOLIA, sepoliaLog), targetEntry(MAINNET, "", { error: "HTTP 520" })], cliVersion: null, now: NOW });
    expect(r).toMatchObject({ passed: 25, total: 26, targetsRan: 1, targetsTotal: 2, severity: "critical" });
    expect(r.targets[1]).toMatchObject({ ran: false, error: "HTTP 520" });
  });
  it("reads the run link from GitHub's own env, with no secret", () => {
    expect(sourceFromEnv({})).toEqual({ runner: "local" });
    expect(sourceFromEnv({ GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "9", GITHUB_SHA: "abc" })).toEqual({ runner: "github-actions", runUrl: "https://github.com/o/r/actions/runs/9", commit: "abc" });
  });
});

describe("validateSimulationRecord (what the site and the publisher accept)", () => {
  const ok = (r) => validateSimulationRecord(r, { nowMs: NOW.getTime() + 60_000 });
  it("accepts a real record and returns a small sanitized view", () => {
    const v = ok(JSON.parse(JSON.stringify(goodRecord())));
    expect(v).toMatchObject({ at: NOW.toISOString(), cliVersion: "v1.42.0", passed: 64, total: 65, targetsRan: 2, targetsTotal: 2, severity: "warning", runUrl: "https://github.com/KevinM222/veriyield/actions/runs/123" });
    expect(v.targets.map((t) => t.target)).toEqual(["sepolia-settings", "simulation-settings"]);
    expect(v.targets[0].failedChecks).toEqual(["reporter-freshness"]);
    expect(JSON.stringify(v)).not.toContain("notice");
  });
  it.each([
    ["creDonRun true", (r) => ({ ...r, creDonRun: true })],
    ["creDonRun missing", (r) => ({ ...r, creDonRun: undefined })],
    ["broadcast true", (r) => ({ ...r, broadcast: true })],
    ["another mode", (r) => ({ ...r, mode: "cre-don-run" })],
    ["another schema", (r) => ({ ...r, schema: "other/v1" })],
    ["a time in the future", (r) => ({ ...r, at: "2027-01-01T00:00:00Z" })],
    ["no time", (r) => ({ ...r, at: "nope" })],
    ["no targets", (r) => ({ ...r, targets: [] })],
    ["a bad severity", (r) => ({ ...r, targets: [{ ...r.targets[0], severity: "fine" }] })],
    ["passed above total", (r) => ({ ...r, targets: [{ ...r.targets[0], passed: 99, total: 26 }] })],
    ["a hostile target name", (r) => ({ ...r, targets: [{ ...r.targets[0], target: "<script>" }] })],
  ])("refuses a record with %s", (_n, mutate) => {
    expect(ok(mutate(JSON.parse(JSON.stringify(goodRecord()))))).toBeNull();
  });
  it("refuses non-objects and ignores a run link that is not a GitHub Actions run", () => {
    expect(ok(null)).toBeNull();
    expect(ok("x")).toBeNull();
    const r = JSON.parse(JSON.stringify(goodRecord()));
    r.source.runUrl = "https://evil.example/actions/runs/1";
    expect(ok(r).runUrl).toBeNull();
  });
});

describe("cre-sim-record.mjs (against a fake `cre` binary)", () => {
  let dir;
  const fakeCre = (body) => {
    const p = join(dir, `cre-${Math.random().toString(36).slice(2)}`);
    writeFileSync(p, `#!/bin/sh\necho "$@" >> "${dir}/argv.log"\n${body}\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const record = (bin, extra = []) => spawnSync(process.execPath, [recordScript, "--cre-bin", bin, "--out", join(dir, "out", "sim.json"), ...extra], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir } });
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "cre-sim-test-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const happy = `case "$1" in
  version) echo "CRE CLI version v1.42.0";;
  workflow) for a in "$@"; do last=$a; case "$prev" in --target) t=$a;; esac; prev=$a; done; cat "${logs}/$t.txt";;
esac`;

  it("runs `workflow simulate` for both targets, never with --broadcast, and writes a valid record", () => {
    rmSync(join(dir, "argv.log"), { force: true });
    const r = record(fakeCre(happy));
    expect(r.status).toBe(0);
    const argv = readFileSync(join(dir, "argv.log"), "utf8").trim().split("\n");
    const sims = argv.filter((l) => l.startsWith("workflow"));
    expect(sims).toEqual([
      "workflow simulate peg-rate-verification --target sepolia-settings --non-interactive --trigger-index 0 --engine-logs",
      "workflow simulate peg-rate-verification --target simulation-settings --non-interactive --trigger-index 0 --engine-logs",
    ]);
    expect(argv.join("\n")).not.toMatch(/--broadcast|deploy|activate|login|secrets/);
    const out = JSON.parse(readFileSync(join(dir, "out", "sim.json"), "utf8"));
    expect(out).toMatchObject({ mode: "cre-workflow-simulate", creDonRun: false, broadcast: false, passed: 64, total: 65, cli: { version: "v1.42.0" } });
    expect(validateSimulationRecord(out)).not.toBeNull();
  });

  it("exits 1 and writes nothing when the CLI is not signed in (the no-credentials case)", () => {
    rmSync(join(dir, "out"), { recursive: true, force: true });
    const r = record(fakeCre(`case "$1" in version) echo "CRE CLI version v1.42.0";; *) echo "✗ Authentication required: not logged in and no CRE_API_KEY set" >&2; exit 1;; esac`));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("COULD NOT RUN: ✗ Authentication required");
    expect(r.stderr).toContain("nothing written");
    expect(existsSync(join(dir, "out", "sim.json"))).toBe(false);
  });

  it("does not retry an authentication failure, but retries a CRE API HTTP 5xx", () => {
    rmSync(join(dir, "argv.log"), { force: true });
    record(fakeCre(`case "$1" in version) echo "CRE CLI version v1.42.0";; *) echo "Authentication required" >&2; exit 1;; esac`), ["--targets", "sepolia-settings"]);
    expect(readFileSync(join(dir, "argv.log"), "utf8").split("\n").filter((l) => l.startsWith("workflow"))).toHaveLength(1);
    rmSync(join(dir, "argv.log"), { force: true });
    record(fakeCre(`case "$1" in version) echo "CRE CLI version v1.42.0";; *) echo "cre api returned HTTP 520" >&2; exit 1;; esac`), ["--targets", "sepolia-settings", "--attempts", "2"]);
    expect(readFileSync(join(dir, "argv.log"), "utf8").split("\n").filter((l) => l.startsWith("workflow"))).toHaveLength(2);
  });

  it("still writes a record when one target runs and the other cannot, and says which", () => {
    rmSync(join(dir, "out"), { recursive: true, force: true });
    const r = record(fakeCre(`case "$1" in version) echo "CRE CLI version v1.42.0";; workflow) case "$*" in *sepolia-settings*) cat "${logs}/sepolia-settings.txt";; *) echo "Error: boom" >&2; exit 1;; esac;; esac`));
    expect(r.status).toBe(0);
    const out = JSON.parse(readFileSync(join(dir, "out", "sim.json"), "utf8"));
    expect(out).toMatchObject({ targetsRan: 1, targetsTotal: 2, passed: 25, total: 26 });
    expect(out.targets[1]).toMatchObject({ ran: false, error: "Error: boom" });
  });

  it("exits 1 with a clear message when the cre CLI is not installed", () => {
    const r = record(join(dir, "no-such-cre"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("`cre` CLI was not found");
  });

  it("builds a record from saved logs with no CLI at all (the pull-request preflight)", () => {
    rmSync(join(dir, "out"), { recursive: true, force: true });
    const r = spawnSync(process.execPath, [recordScript, "--from-logs", logs, "--out", join(dir, "out", "sim.json")], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "out", "sim.json"), "utf8"))).toMatchObject({ passed: 64, total: 65, cli: { version: "v1.42.0" } });
  });

  it("rejects bad usage with exit 2", () => {
    expect(spawnSync(process.execPath, [recordScript], { encoding: "utf8" }).status).toBe(2);
    expect(spawnSync(process.execPath, [recordScript, "--out", join(dir, "x.json"), "--broadcast", "true"], { encoding: "utf8" }).status).toBe(2);
  });

  it("source never passes --broadcast to the CLI", () => {
    const src = readFileSync(recordScript, "utf8").split("\n").filter((l) => !/^\s*(\*|\/\/)/.test(l)).join("\n");
    expect(src).not.toMatch(/--broadcast|"deploy"|"activate"|"login"/);
  });
});

describe("cre-sim-publish.mjs (against a local bare repository)", () => {
  let dir;
  let remote;
  let work;
  const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
  const publish = (inFile, extra = []) => spawnSync(process.execPath, [publishScript, "--in", inFile, "--remote", "origin", ...extra], { cwd: work, encoding: "utf8" });
  const write = (name, obj) => {
    const p = join(dir, name);
    writeFileSync(p, typeof obj === "string" ? obj : JSON.stringify(obj));
    return p;
  };
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "cre-sim-pub-"));
    remote = join(dir, "remote.git");
    work = join(dir, "work");
    git(dir, "init", "--bare", "--quiet", remote);
    mkdirSync(work);
    git(work, "init", "--quiet", "-b", "main");
    git(work, "config", "user.name", "t");
    git(work, "config", "user.email", "t@example.com");
    writeFileSync(join(work, "app.txt"), "app\n");
    git(work, "add", ".");
    git(work, "commit", "--quiet", "-m", "app");
    git(work, "remote", "add", "origin", remote);
    git(work, "push", "--quiet", "origin", "main");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("dry run validates and pushes nothing", () => {
    const r = publish(write("ok.json", goodRecord()), ["--dry-run"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("dry run: would publish 64/65 checks (2/2 targets)");
    expect(git(dir, "--git-dir", remote, "branch", "--list", "cre-sim-data").stdout.trim()).toBe("");
  });

  it("refuses a record that claims a DON run or a broadcast, and one where nothing ran", () => {
    for (const bad of [{ ...goodRecord(), creDonRun: true }, { ...goodRecord(), broadcast: true }, buildSimulationRecord({ entries: [targetEntry(SEPOLIA, "", { error: "x" })], cliVersion: null, now: NOW })]) {
      const r = publish(write("bad.json", bad), ["--dry-run"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("refusing to publish");
    }
    expect(publish(write("notjson.json", "{oops")).status).toBe(1);
  });

  it("refuses branch names that could touch the app (main) or leave the cre-sim namespace", () => {
    expect(publish(write("ok.json", goodRecord()), ["--branch", "main"]).status).toBe(2);
    expect(publish(write("ok.json", goodRecord()), ["--branch", "release"]).status).toBe(2);
    expect(git(dir, "--git-dir", remote, "rev-parse", "main").stdout.trim()).toBe(git(work, "rev-parse", "main").stdout.trim());
  });

  it("creates an orphan branch holding only latest.json and a README, leaving main untouched", () => {
    const mainBefore = git(work, "rev-parse", "origin/main").stdout.trim();
    const r = publish(write("ok.json", goodRecord()));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("published 64/65 checks");
    const files = git(dir, "--git-dir", remote, "ls-tree", "-r", "--name-only", "cre-sim-data").stdout.trim().split("\n");
    expect(files).toEqual(["README.md", "latest.json"]);
    const parents = git(dir, "--git-dir", remote, "rev-list", "--parents", "-n", "1", "cre-sim-data").stdout.trim().split(" ");
    expect(parents).toHaveLength(1); // a root commit: no shared history with the app
    const latest = JSON.parse(git(dir, "--git-dir", remote, "show", "cre-sim-data:latest.json").stdout);
    expect(latest).toMatchObject({ creDonRun: false, broadcast: false, mode: "cre-workflow-simulate" });
    expect(git(dir, "--git-dir", remote, "show", "cre-sim-data:README.md").stdout).toContain("not a Chainlink CRE DON run");
    expect(git(dir, "--git-dir", remote, "log", "-1", "--format=%s", "cre-sim-data").stdout).toContain("local simulator, not a DON run");
    expect(git(dir, "--git-dir", remote, "rev-parse", "main").stdout.trim()).toBe(mainBefore);
  });

  it("does nothing, successfully, when the record is identical to what is already published", () => {
    const before = git(dir, "--git-dir", remote, "rev-parse", "cre-sim-data").stdout.trim();
    const cur = git(dir, "--git-dir", remote, "show", "cre-sim-data:latest.json").stdout;
    const r = publish(write("same.json", cur));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("already identical");
    expect(git(dir, "--git-dir", remote, "rev-parse", "cre-sim-data").stdout.trim()).toBe(before);
  });

  it("adds one normal commit per run on top of the last one (history is kept, nothing is rewritten)", () => {
    const first = git(dir, "--git-dir", remote, "rev-parse", "cre-sim-data").stdout.trim();
    const next = { ...goodRecord(), at: "2026-12-08T19:30:00.000Z" };
    expect(publish(write("next.json", next)).status).toBe(0);
    const parents = git(dir, "--git-dir", remote, "rev-list", "--parents", "-n", "1", "cre-sim-data").stdout.trim().split(" ");
    expect(parents[1]).toBe(first);
    expect(JSON.parse(git(dir, "--git-dir", remote, "show", "cre-sim-data:latest.json").stdout).at).toBe("2026-12-08T19:30:00.000Z");
  });

  it("re-bases onto the remote tip and retries when a push is rejected, without forcing", () => {
    const hook = join(remote, "hooks", "pre-receive");
    writeFileSync(hook, `#!/bin/sh\nif [ ! -f "${dir}/rejected-once" ]; then touch "${dir}/rejected-once"; echo "rejected for the test" >&2; exit 1; fi\n`);
    chmodSync(hook, 0o755);
    const before = git(dir, "--git-dir", remote, "rev-parse", "cre-sim-data").stdout.trim();
    const r = publish(write("again.json", { ...goodRecord(), at: "2026-12-08T20:30:00.000Z" }));
    rmSync(hook);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("push attempt 1 rejected");
    const parents = git(dir, "--git-dir", remote, "rev-list", "--parents", "-n", "1", "cre-sim-data").stdout.trim().split(" ");
    expect(parents[1]).toBe(before);
  });

  it("source has no force push", () => {
    const src = readFileSync(publishScript, "utf8");
    const pushes = src.split("\n").filter((l) => /\["push"/.test(l));
    expect(pushes.length).toBeGreaterThan(0);
    for (const l of pushes) expect(l).not.toMatch(/--force|"-f"|--force-with-lease|\+refs|"\+/);
  });
});

describe("cre-simulate.yml", () => {
  it("passes the static gate: secret only in the read-only simulate job, clean skip, separate publish job, pinned CLI", () => {
    expect(simulateWorkflowGate(workflowYaml)).toMatchObject({ ok: true });
  });
  it("splits into the three jobs", () => {
    expect(Object.keys(jobBlocks(workflowYaml))).toEqual(["preflight", "simulate", "publish"]);
  });
  it("runs the simulation only when CRE_API_KEY is set (skip cleanly otherwise)", () => {
    const sim = jobBlocks(workflowYaml).simulate;
    expect(sim).toContain("secrets.CRE_API_KEY != ''");
    expect(sim).toContain("CRE simulation SKIPPED");
    // the skip is visible: a warning annotation and a SKIPPED summary line, and the run still does not fail
    expect(sim).toContain("::warning title=CRE simulation SKIPPED::");
    expect(sim).not.toContain("::notice title=CRE simulation skipped::");
    expect(sim).toContain("### CRE simulation SKIPPED: CRE_API_KEY is not set");
    // every step after the check, and every step that runs the CLI, is gated on the check
    const afterCheck = sim.split("name: Check for the CRE_API_KEY secret")[1].split(/\n      - /).slice(1);
    for (const step of afterCheck) expect(step).toMatch(/steps\.key\.outputs\.present == 'true'|steps\.record\.outputs\.ran == 'true'/);
    // the steps that need the CLI, the key or the repository are gated on the key check itself
    for (const step of afterCheck.filter((x) => /checkout|setup-|npm ci|cre-sim-record|Install the CRE CLI/.test(x))) expect(step).toContain("steps.key.outputs.present == 'true'");
  });
  it.each([
    ["a deploy command", workflowYaml.replace("node ../scripts/cre-sim-record.mjs", "cre workflow deploy x\n          node ../scripts/cre-sim-record.mjs")],
    ["--broadcast", workflowYaml.replace("--out \"$RUNNER_TEMP/sim/sim.json\"\n", "--out \"$RUNNER_TEMP/sim/sim.json\" --broadcast\n")],
    ["the secret in the publish job", workflowYaml.replace("node cre/scripts/cre-sim-publish.mjs --in", "echo \"${{ secrets.CRE_API_KEY }}\" && node cre/scripts/cre-sim-publish.mjs --in")],
    ["write access in the simulate job", workflowYaml.replace("    permissions:\n      contents: read\n    outputs:", "    permissions:\n      contents: write\n    outputs:")],
    ["an unpinned action", workflowYaml.replace("actions/checkout@v4", "actions/checkout@main")],
    ["another secret", workflowYaml.replace("secrets.GITHUB_TOKEN", "secrets.OTHER").replace("steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n      - name: Build", "steps:\n      - run: echo ${{ secrets.OTHER }}\n      - name: Build")],
    ["no checksum", workflowYaml.replace('echo "${CRE_SHA256}  cre.tar.gz" | sha256sum -c -', "true")],
  ])("the gate catches %s", (_n, mutated) => {
    expect(mutated).not.toBe(workflowYaml);
    expect(simulateWorkflowGate(mutated).ok).toBe(false);
  });
});

describe("v2 vault in the scheduled CRE simulation (records key)", () => {
  const v2Log = readFileSync(`${logs}/sepolia-v2-settings.txt`, "utf8");
  const V2 = SIM_V2_TARGETS[0];
  const logs2 = logs;

  it("the v2 entry counts 31/31: the two informational testnet findings are listed, not counted", () => {
    const e = v2TargetEntry(V2, v2Log);
    expect(e).toMatchObject({ target: "sepolia-v2-settings", label: "Base Sepolia v2 vault", ran: true, severity: "ok", passed: 31, total: 31, reads: 2 });
    expect(e.failedChecks).toEqual([]);
    expect(e.informational).toEqual([
      { name: "v2-timelock-min-delay", status: "fail" },
      { name: "v2-temp-signers", status: "fail" },
    ]);
    expect(e.checks).toHaveLength(33);
  });

  it("the Agent 1 sentinel and Agent 2 keeper log lines (and the keeper's own second read) do not change the v2 counts", () => {
    expect(v2Log).toMatch(/\[USER LOG\] keeper v2: /);
    expect(v2Log).toMatch(/\[USER LOG\] sentinel /);
    const e = v2TargetEntry(V2, v2Log);
    expect(e.reads).toBe(2);
    expect(e.reads).toBeLessThanOrEqual(e.readLimit);
    expect(e.checks.some((c) => /keeper|sentinel/i.test(c.name))).toBe(false);
    expect(e.total).toBe(31);
  });

  it("keeps the v1 record unchanged and adds the v2 record only under `records`", () => {
    const plain = goodRecord();
    const withV2 = buildSimulationRecord({ entries: [targetEntry(SEPOLIA, sepoliaLog), targetEntry(MAINNET, mainnetLog)], cliVersion: "v1.42.0", now: NOW, source: { runner: "github-actions", runUrl: "https://github.com/KevinM222/veriyield/actions/runs/123" }, records: { "sepolia-v2-settings": v2TargetEntry(V2, v2Log) } });
    expect("records" in plain).toBe(false);
    const { records, ...rest } = withV2;
    expect(rest).toEqual(plain);
    expect(Object.keys(records)).toEqual(["sepolia-v2-settings"]);
  });

  it("validator: passes a valid records map through, drops a malformed one, never invalidates the v1 record", () => {
    const good = buildSimulationRecord({ entries: [targetEntry(SEPOLIA, sepoliaLog), targetEntry(MAINNET, mainnetLog)], cliVersion: "v1.42.0", now: NOW, records: { "sepolia-v2-settings": v2TargetEntry(V2, v2Log) } });
    const v = validateSimulationRecord(good, { nowMs: NOW.getTime() + 1000 });
    expect(v.records["sepolia-v2-settings"]).toMatchObject({ ran: true, passed: 31, total: 31, reads: 2 });
    expect(v.records["sepolia-v2-settings"].checks).toBeUndefined();
    for (const bad of ["x", 5, [], { "sepolia-v2-settings": { target: "other", ran: true, severity: "ok", passed: 1, total: 1 } }, { "Bad Key": {} }]) {
      const r = validateSimulationRecord({ ...good, records: bad }, { nowMs: NOW.getTime() + 1000 });
      expect(r).not.toBeNull();
      expect(r.records).toBeUndefined();
      expect(r.passed).toBe(64);
    }
    const old = validateSimulationRecord(goodRecord(), { nowMs: NOW.getTime() + 1000 });
    expect(old.records).toBeUndefined();
  });

  it("record script: --with-v2 adds the v2 record from saved logs; without it the output has no records key", () => {
    const dir = mkdtempSync(join(tmpdir(), "cre-sim-v2-"));
    try {
      const run = (extra) => spawnSync(process.execPath, [recordScript, "--from-logs", logs2, "--out", join(dir, "o.json"), ...extra], { encoding: "utf8" });
      expect(run([]).status).toBe(0);
      const plain = JSON.parse(readFileSync(join(dir, "o.json"), "utf8"));
      expect("records" in plain).toBe(false);
      expect(run(["--with-v2"]).status).toBe(0);
      const v2 = JSON.parse(readFileSync(join(dir, "o.json"), "utf8"));
      expect(v2.records["sepolia-v2-settings"]).toMatchObject({ ran: true, passed: 31, total: 31 });
      const { records, ...rest } = v2;
      expect(rest.targets.map((t) => t.target)).toEqual(plain.targets.map((t) => t.target));
      expect([rest.passed, rest.total, rest.targetsRan, rest.targetsTotal]).toEqual([plain.passed, plain.total, plain.targetsRan, plain.targetsTotal]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("record script: a missing v2 log is a ran:false v2 record, and the v1 record is still written", () => {
    const dir = mkdtempSync(join(tmpdir(), "cre-sim-v2b-"));
    try {
      mkdirSync(join(dir, "logs"));
      writeFileSync(join(dir, "logs", "sepolia-settings.txt"), sepoliaLog);
      writeFileSync(join(dir, "logs", "simulation-settings.txt"), mainnetLog);
      const r = spawnSync(process.execPath, [recordScript, "--from-logs", join(dir, "logs"), "--with-v2", "--out", join(dir, "o.json")], { encoding: "utf8" });
      expect(r.status).toBe(0);
      const out = JSON.parse(readFileSync(join(dir, "o.json"), "utf8"));
      expect(out.records["sepolia-v2-settings"]).toMatchObject({ ran: false, passed: 0, total: 0 });
      expect(out.records["sepolia-v2-settings"].error).toContain("no saved log");
      expect(out.targetsRan).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the workflow runs the record step with --with-v2 in both preflight and simulate", () => {
    expect(workflowYaml.match(/cre-sim-record\.mjs[^\n]*--with-v2/g)).toHaveLength(2);
  });
});
