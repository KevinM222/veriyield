#!/usr/bin/env node
/**
 * One command that answers: "is the CRE monitor in a state worth asking Kevin to deploy?"
 *
 *   npm run predeploy                  (from cre/peg-rate-verification; needs network + `cre login`)
 *   npm run predeploy -- --offline     (static gates only; no network, no CRE login; used in CI)
 *   node cre/scripts/predeploy-check.mjs [--offline] [--skip-sims]
 *
 * Gates, in order:
 *   static  secrets scan, no deploy/broadcast commands, workflow.yaml do-not-deploy, alerting off,
 *           config addresses == Vault manifest, config sanity
 *   build   tsc, unit tests (vitest), handler tests (bun, CRE SDK test runtime)
 *   sources every address re-verified against Chainlink and Aave sources (network)
 *   cre     `cre whoami` (read-only login check)
 *   sims    both real simulations must be a clean pass with alerting disabled; the Solana profile gets a
 *           live read-only run of the same code instead (CRE can't simulate it without a funded key)
 *
 * This script NEVER deploys, never runs `cre account access`, never passes --broadcast and
 * touches no secrets. A PASS only means "ready for Kevin's decision".
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { alertingOffGate, configSanityGate, liveMonitorWorkflowGate, mainnetReadinessGate, multichainGate, rawManifestSelector, solanaConfigGate, solanaLiveGate, forbiddenCommandScan, manifestGate, secretScan, simulationGate, workflowYamlGate, writerGate } from "./lib/gates.mjs";
import { v2ConfigGate } from "./lib/gatesV2.mjs";
import { baseConstantsGate, mainnetDefaultsGate, testnetAllocatorPinGate } from "./lib/ready.mjs";
import { creBinary, simulate } from "./lib/runSim.mjs";

const creDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(creDir, "..");
const pkgDir = join(creDir, "peg-rate-verification");
const argv = process.argv.slice(2);
const offline = argv.includes("--offline");
const skipSims = argv.includes("--skip-sims");

const rows = [];
const record = (group, name, r, ms = 0) => {
  rows.push({ group, name, ...r, ms });
  console.log(`${r.skipped ? "SKIP" : r.ok ? "PASS" : "FAIL"}  ${group.padEnd(7)} ${name.padEnd(28)} ${r.detail}`);
};
const timed = (fn) => {
  const t = Date.now();
  const r = fn();
  return [r, Date.now() - t];
};
const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { ok: r.status === 0, out, status: r.status, error: r.error };
};
const json = (p) => JSON.parse(readFileSync(p, "utf8"));
const lastLine = (s, re) => s.split("\n").reverse().find((l) => re.test(l))?.trim() ?? "";

console.log(`VeriYield CRE pre-deploy check${offline ? " (offline: static gates only)" : ""}\n`);

// ------------------------------------------------------------ static gates
const tracked = run("git", ["ls-files", "cre"], repo).out.split("\n").filter(Boolean);
const scanFiles = {};
for (const f of tracked) {
  if (/package-lock\.json$/.test(f) || /\.(png|jpg|ico)$/.test(f)) continue;
  try {
    scanFiles[f] = readFileSync(join(repo, f), "utf8");
  } catch {
    /* deleted in working tree */
  }
}
let [r, ms] = timed(() => secretScan(scanFiles));
record("static", "secrets-scan", r, ms);
const cmdFiles = { "cre/peg-rate-verification/package.json": scanFiles["cre/peg-rate-verification/package.json"] ?? "" };
for (const f of run("git", ["ls-files", ".github/workflows"], repo).out.split("\n").filter(Boolean)) cmdFiles[f] = readFileSync(join(repo, f), "utf8");
[r, ms] = timed(() => forbiddenCommandScan(cmdFiles));
record("static", "no-deploy-commands", r, ms);
[r, ms] = timed(() => workflowYamlGate(readFileSync(join(pkgDir, "workflow.yaml"), "utf8")));
record("static", "workflow-yaml-do-not-deploy", r, ms);
const monitorCfg = json(join(pkgDir, "config.simulation.json"));
const sepoliaCfg = json(join(pkgDir, "config.sepolia.json"));
const solanaCfg = json(join(pkgDir, "config.solana.json"));
[r, ms] = timed(() => alertingOffGate({ "config.simulation.json": monitorCfg, "config.sepolia.json": sepoliaCfg, "config.solana.json": solanaCfg }));
record("static", "alerting-off", r, ms);
[r, ms] = timed(() => manifestGate(sepoliaCfg, json(join(repo, "contracts/deployments/base-sepolia.json"))));
record("static", "addresses-match-manifest", r, ms);
const sepoliaV2Cfg = json(join(pkgDir, "config.sepolia-v2.json"));
const v2ManifestRel = sepoliaV2Cfg.sepoliaV2?.candidateManifest ?? "contracts/deployments/base-sepolia.v2.redeploy.json";
const v2ManifestPath = join(repo, v2ManifestRel);
[r, ms] = timed(() => v2ConfigGate(sepoliaV2Cfg, existsSync(v2ManifestPath) ? json(v2ManifestPath) : null));
record("static", "v2-addresses-match-manifest", r, ms);
[r, ms] = timed(() => configSanityGate(monitorCfg, sepoliaCfg));
record("static", "config-sanity", r, ms);
[r, ms] = timed(() => solanaConfigGate(solanaCfg, readFileSync(join(creDir, "project.yaml"), "utf8")));
record("static", "solana-config", r, ms);
[r, ms] = timed(() => liveMonitorWorkflowGate(readFileSync(join(repo, ".github/workflows/cre-live-monitor.yml"), "utf8")));
record("static", "live-monitor-workflow", r, ms);
[r, ms] = timed(() => writerGate(
  readFileSync(join(creDir, "veriyield-writer/workflow.yaml"), "utf8"),
  json(join(creDir, "veriyield-writer/config.sepolia.json")),
  sepoliaV2Cfg,
));
record("static", "writer-simulation-only", r, ms);
const baseConstantsSol = readFileSync(join(repo, "contracts/src/libraries/BaseConstants.sol"), "utf8");
const testnetLimits = json(join(pkgDir, "testnet-allocator-limits.json"));
const testnetV2Limits = json(join(pkgDir, "testnet-allocator-limits.v2.json"));
[r, ms] = timed(() => baseConstantsGate(sepoliaCfg, baseConstantsSol));
record("static", "sepolia-shared-constants", r, ms);
[r, ms] = timed(() => testnetAllocatorPinGate("sepolia", sepoliaCfg.sepolia?.governance?.allocatorExpected, testnetLimits));
record("static", "sepolia-allocator-pin", r, ms);
[r, ms] = timed(() => testnetAllocatorPinGate("sepoliaV2", sepoliaV2Cfg.sepoliaV2?.governance?.allocatorExpected, testnetV2Limits));
record("static", "sepolia-v2-allocator-pin", r, ms);
[r, ms] = timed(() => mainnetDefaultsGate(baseConstantsSol, json(join(creDir, "veriyield-writer/config.sepolia.json"))));
record("static", "mainnet-defaults", r, ms);
{
  const catalog = json(join(creDir, "chains.json"));
  const manifests = {};
  for (const row of catalog.chains ?? []) {
    const text = readFileSync(join(repo, row.manifest), "utf8");
    manifests[row.name] = { ...json(join(repo, row.manifest)), rawCcipChainSelector: rawManifestSelector(text) };
  }
  [r, ms] = timed(() => multichainGate(catalog, manifests));
  record("static", "multichain-readiness", r, ms);
  if (process.env.VERIYIELD_MAINNET_READY === "1" || argv.includes("--mainnet-ready")) {
    [r, ms] = timed(() => mainnetReadinessGate(catalog, manifests, { approved: process.env.VERIYIELD_MAINNET_APPROVED === "1" }));
    record("static", "mainnet-readiness", r, ms);
  }
}

if (!offline) {
  // ---------------------------------------------------------------- build gates
  let t = Date.now();
  let x = run("npx", ["tsc", "--noEmit", "-p", "."], pkgDir);
  record("build", "typecheck (tsc)", { ok: x.ok, detail: x.ok ? "clean" : lastLine(x.out, /error/) }, Date.now() - t);
  t = Date.now();
  x = run("npx", ["vitest", "run"], pkgDir);
  record("build", "unit tests (vitest)", { ok: x.ok, detail: lastLine(x.out, /Tests\s/) || lastLine(x.out, /fail|error/i) }, Date.now() - t);
  t = Date.now();
  x = run("bun", ["test", "./handler_spec.ts"], pkgDir);
  record("build", "handler tests (bun)", { ok: x.ok, detail: x.error ? "bun not found (needed for CRE too)" : `${lastLine(x.out, /^\s*\d+ pass/)} / ${lastLine(x.out, /^\s*\d+ fail/)}` }, Date.now() - t);

  // ---------------------------------------------------------------- sources + cre
  t = Date.now();
  x = run("node", [join(creDir, "scripts/verify-sources.mjs")], pkgDir);
  record("sources", "addresses vs official docs", { ok: x.ok, detail: x.ok ? lastLine(x.out, /all addresses match/) : lastLine(x.out, /mismatch|MISMATCH|FAIL|error/i) || "see `npm run verify:sources`" }, Date.now() - t);
  t = Date.now();
  x = run(creBinary(), ["whoami"], creDir);
  const who = /Email:\s*(\S+)/i.exec(x.out)?.[1] ?? "";
  const org = /Organization:\s*([^\n│]+)/i.exec(x.out)?.[1]?.trim() ?? "";
  const deploy = /Deploy Access:\s*([^\n│]+)/i.exec(x.out)?.[1]?.trim() ?? "unknown";
  record("cre", "cre whoami (read-only)", { ok: x.ok, detail: x.ok ? `signed in${who ? ` as ${who}` : ""}${org ? ` (${org})` : ""}; Deploy Access: ${deploy.trim()}` : "not signed in: run `cre login`" }, Date.now() - t);

  // ---------------------------------------------------------------- simulations
  if (skipSims) {
    record("sims", "simulations", { ok: true, skipped: true, detail: "skipped (--skip-sims)" });
  } else {
    for (const [label, target, cfg, n] of [
      ["mainnet monitor", "simulation-settings", monitorCfg, 39],
      ["sepolia vault", "sepolia-settings", sepoliaCfg, 26],
    ]) {
      t = Date.now();
      const s = simulate(creDir, target);
      const g = s.report ? simulationGate(label, s.report, n) : { ok: false, detail: `${label}: ${s.error}` };
      record("sims", `${target}`, g, Date.now() - t);
    }
    // The Solana profile cannot be simulated without a funded CRE_SOLANA_PRIVATE_KEY (forbidden here), so
    // it is checked by a live read-only run of the same pure code instead. See docs/chainlink-solana-feeds.md.
    t = Date.now();
    const live = run("bun", [join(creDir, "scripts/solana-live-check.ts"), "--json"], pkgDir);
    let liveReport = null;
    try {
      liveReport = JSON.parse(live.out);
    } catch {
      /* not JSON: report below */
    }
    record("sims", "solana live read (no CRE sim)", liveReport ? solanaLiveGate(liveReport, 5) : { ok: false, detail: live.error ? "bun not found" : lastLine(live.out, /error|fail/i) || "no output" }, Date.now() - t);
  }
}

// ------------------------------------------------------------------------ verdict
const failed = rows.filter((x) => !x.ok && !x.skipped);
console.log("");
if (failed.length) {
  console.log(`NOT READY: ${failed.length} gate(s) failed: ${failed.map((x) => x.name).join(", ")}`);
  console.log("Fix those first. Nothing was deployed or changed.");
  process.exit(1);
}
console.log(`ALL ${rows.filter((x) => !x.skipped).length} GATES PASSED${offline ? " (offline subset)" : ""}.`);
console.log("This does NOT deploy anything. Deploying is Kevin's decision: see docs/cre-deploy-access.md");
console.log("(`cre account access` and `cre workflow deploy` were not run and are not run by this script).");
