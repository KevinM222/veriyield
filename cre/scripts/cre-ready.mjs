#!/usr/bin/env node
/**
 * `npm run cre:ready` (from cre/peg-rate-verification): is the read-only `sepolia-settings` workflow ready
 * to deploy THE MOMENT Chainlink enables Deploy Access?
 *
 *   npm run cre:ready                  full check (needs network, `cre login`, bun)
 *   npm run cre:ready -- --quick       skips the slow build gates (tsc, vitest, bun) and address re-verification
 *   npm run cre:ready -- --require-healthy   also blocks while the live vault verdict is not "ok"
 *
 * Exit codes: 0 ready to deploy; 1 something is wrong; 2 the ONLY blocker is Deploy Access (not enabled).
 *
 * It checks: CLI signed in, Deploy Access (parsed from `cre whoami`), the explicit deploy opt-in env var,
 * static predeploy gates, workflow.yaml deploy-candidate rules, config == contracts/deployments/base-sepolia.json,
 * config numbers == BaseConstants.sol, the 15-read budget, and a real `cre workflow simulate` of sepolia-settings.
 *
 * It NEVER deploys, never runs `cre account access`, never passes --broadcast, touches no secrets.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEPLOY_OPT_IN_ENV, alertingOffGate, deployOptInGate, forbiddenCommandScan, manifestGate, secretScan, workflowYamlGate } from "./lib/gates.mjs";
import { DEPLOY_TARGET, accessGate, baseConstantsGate, loginGate, mainnetDefaultsGate, parseWhoami, readBudgetGate, simulationRunGate, testnetAllocatorPinGate } from "./lib/ready.mjs";
import { creBinary, simulate } from "./lib/runSim.mjs";

const creDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(creDir, "..");
const pkgDir = join(creDir, "peg-rate-verification");
const argv = process.argv.slice(2);
const quick = argv.includes("--quick");
const requireHealthy = argv.includes("--require-healthy");

const rows = [];
const record = (name, r) => {
  rows.push({ name, ...r });
  console.log(`${r.skipped ? "SKIP" : r.ok ? "PASS" : "FAIL"}  ${name.padEnd(30)} ${r.detail}`);
};
const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, error: r.error };
};
const json = (p) => JSON.parse(readFileSync(p, "utf8"));

console.log(`VeriYield CRE go-live readiness: ${DEPLOY_TARGET}${quick ? " (quick)" : ""}\n`);

// 1. CLI signed in + Deploy Access (retry the CRE API's transient HTTP 5xx)
let who = parseWhoami("");
for (let i = 0; i < 3; i++) {
  const x = run(creBinary(), ["whoami"], creDir);
  if (x.error) {
    who = { ...parseWhoami(""), transient: false };
    record("cre CLI", { ok: false, detail: "the `cre` CLI was not found (install it, then `cre login`)" });
    break;
  }
  who = parseWhoami(x.out);
  if (who.signedIn || !who.transient) break;
}
if (rows.length === 0 || rows[0].name !== "cre CLI") record("cre login", loginGate(who));
record("deploy access (cre whoami)", accessGate(who));

// 2. explicit opt-in (blocks otherwise)
record("deploy opt-in", deployOptInGate(process.env, DEPLOY_TARGET));

// 3. static gates
const sepoliaCfg = json(join(pkgDir, "config.sepolia.json"));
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
record("secrets-scan", secretScan(scanFiles));
const cmdFiles = { "cre/peg-rate-verification/package.json": scanFiles["cre/peg-rate-verification/package.json"] ?? "" };
for (const f of run("git", ["ls-files", ".github/workflows"], repo).out.split("\n").filter(Boolean)) cmdFiles[f] = readFileSync(join(repo, f), "utf8");
record("no-deploy-commands-in-ci", forbiddenCommandScan(cmdFiles));
record("workflow.yaml deploy candidate", workflowYamlGate(readFileSync(join(pkgDir, "workflow.yaml"), "utf8")));
record("alerting-off (no HTTP)", alertingOffGate({ "config.sepolia.json": sepoliaCfg }));
record("config == base-sepolia.json", manifestGate(sepoliaCfg, json(join(repo, "contracts/deployments/base-sepolia.json"))));
record("config == BaseConstants.sol", baseConstantsGate(sepoliaCfg, readFileSync(join(repo, "contracts/src/libraries/BaseConstants.sol"), "utf8")));
const testnetLimits = json(join(pkgDir, "testnet-allocator-limits.json"));
record("sepolia allocator pin", testnetAllocatorPinGate("sepolia", sepoliaCfg.sepolia?.governance?.allocatorExpected, testnetLimits));
record("mainnet defaults == BaseConstants.sol", mainnetDefaultsGate(readFileSync(join(repo, "contracts/src/libraries/BaseConstants.sol"), "utf8"), json(join(creDir, "veriyield-writer/config.sepolia.json"))));
record("read budget", readBudgetGate(sepoliaCfg));

// 4. the repo's own predeploy gates (offline static set always; build + sources unless --quick)
{
  const args = [join(creDir, "scripts/predeploy-check.mjs"), ...(quick ? ["--offline"] : ["--skip-sims"])];
  const x = run("node", args, pkgDir);
  const verdict = x.out.split("\n").reverse().find((l) => /ALL \d+ GATES PASSED|NOT READY/.test(l))?.trim() ?? "no verdict";
  record(quick ? "predeploy gates (offline)" : "predeploy gates (build+sources)", { ok: x.ok, detail: verdict });
}

// 5. a real simulation of the deploy target (read-only; never --broadcast)
{
  const s = simulate(creDir, DEPLOY_TARGET);
  record("simulate sepolia-settings", s.report ? simulationRunGate(s.report, 26, { requireHealthy }) : { ok: false, detail: s.error ?? "no report" });
}

// verdict
const failed = rows.filter((r) => !r.ok && !r.skipped);
const onlyAccess = failed.length > 0 && failed.every((r) => r.name === "deploy access (cre whoami)" || r.name === "deploy opt-in");
console.log("");
if (!failed.length) {
  console.log("READY: every check passed. Deploying still needs Kevin's explicit OK, then:");
  console.log("  VERIYIELD_CRE_DEPLOY_OK=sepolia-settings npm run cre:deploy");
  console.log("This script did not deploy anything.");
  process.exit(0);
}
console.log(`NOT READY: ${failed.length} check(s) failed: ${failed.map((r) => r.name).join(", ")}`);
for (const r of failed) console.log(`  - ${r.name}: ${r.detail}`);
if (onlyAccess) {
  console.log(`\nEverything else is ready. The remaining blockers are Chainlink's Deploy Access and Kevin's opt-in (${DEPLOY_OPT_IN_ENV}).`);
  console.log("Nothing was deployed or changed.");
  process.exit(2);
}
console.log("\nFix those first. Nothing was deployed or changed.");
process.exit(1);
