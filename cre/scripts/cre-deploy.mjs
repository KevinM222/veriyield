#!/usr/bin/env node
/**
 * `npm run cre:deploy` (from cre/peg-rate-verification): the ONE command that deploys the read-only
 * `sepolia-settings` workflow to the private Chainlink-hosted registry, once Kevin has said yes.
 *
 *   VERIYIELD_CRE_DEPLOY_OK=sepolia-settings npm run cre:deploy              deploys (asks the CLI's own confirmation)
 *   VERIYIELD_CRE_DEPLOY_OK=sepolia-settings npm run cre:deploy -- --dry-run prints the exact command, runs nothing
 *
 * It refuses unless (1) the opt-in env var names the target exactly and (2) the full `cre:ready` check passes
 * (which includes Deploy Access: Enabled and a real simulation). It deploys only `sepolia-settings`, never
 * passes --broadcast, never runs `cre account access`, activate, link-key or secrets commands.
 * This repository's CI and agents never run it; only a person with Kevin's approval does.
 */
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deployOptInGate } from "./lib/gates.mjs";
import { DEPLOY_TARGET, deployArgs, pauseArgs, verifyCommands } from "./lib/ready.mjs";
import { creBinary } from "./lib/runSim.mjs";

const creDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dry = process.argv.includes("--dry-run");
const cre = creBinary();
const show = (args) => `cre ${args.join(" ")}`;

const optIn = deployOptInGate(process.env, DEPLOY_TARGET);
if (!optIn.ok) {
  console.error(`REFUSED: ${optIn.detail}`);
  process.exit(3);
}

console.log("Running the readiness check first (npm run cre:ready)...\n");
const ready = spawnSync("node", [join(creDir, "scripts/cre-ready.mjs")], { cwd: creDir, stdio: "inherit", env: process.env });
if (ready.status !== 0) {
  console.error(`\nREFUSED: the readiness check did not pass (exit ${ready.status}). Nothing was deployed.`);
  process.exit(ready.status ?? 1);
}

console.log(`\nDeploy command: ${show(deployArgs())}   (run from ${creDir})`);
if (dry) {
  console.log("--dry-run: not running it.");
  process.exit(0);
}
const d = spawnSync(cre, deployArgs(), { cwd: creDir, stdio: "inherit", env: process.env });
if (d.status !== 0) {
  console.error(`\nThe deploy command failed (exit ${d.status}). Check \`${show(["workflow", "list", "--registry", "private"])}\` before retrying.`);
  process.exit(d.status ?? 1);
}
console.log("\nDeployed. Verify (read-only):");
for (const v of verifyCommands()) console.log(`  ${show(v)}`);
console.log(`Pause it any time: ${show(pauseArgs())}`);
