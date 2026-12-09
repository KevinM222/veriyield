#!/usr/bin/env node
/**
 * Run the read-only CRE workflow in Chainlink's LOCAL SIMULATOR for each target and write one small JSON record.
 *
 *   npm run sim:record -- --out <file>             (from cre/peg-rate-verification)
 *   node cre/scripts/cre-sim-record.mjs --out sim.json [--targets sepolia-settings,simulation-settings]
 *        [--cre-bin <path>]  [--attempts 3]  [--from-logs <dir>]   (<dir>/<target>.txt: parse saved output, no CLI)
 *        [--with-v2]   also simulate sepolia-v2-settings and put its record under the new top-level key
 *                      "records" ({ "sepolia-v2-settings": {...} }). The two v1 targets and their totals are unchanged.
 *
 * What it runs, per target:  cre workflow simulate peg-rate-verification --target <t> --non-interactive
 *                                 --trigger-index 0 --engine-logs
 * Never `--broadcast`, never `cre workflow deploy`, no private key, no secret read here. `cre workflow simulate`
 * itself needs a signed-in CLI (`cre login`) or CRE_API_KEY in the environment; this script does not read either.
 *
 * Exit: 0 record written (at least one target ran), 1 no target could run (nothing written), 2 bad usage.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SIM_TARGETS, SIM_V2_TARGETS, WORKFLOW, v2TargetEntry, buildSimulationRecord, parseCliVersion, simulateError, sourceFromEnv, targetEntry } from "./lib/simRecord.mjs";
import { extractReport } from "./lib/summary.mjs";

const creDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opt = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const known = new Set(["--out", "--targets", "--cre-bin", "--attempts", "--from-logs", "--with-v2"]);
const withV2 = argv.includes("--with-v2");
for (let i = 0; i < argv.length; ) {
  if (argv[i] === "--with-v2") {
    i += 1;
    continue;
  }
  if (!known.has(argv[i]) || argv[i + 1] === undefined) {
    console.error(`usage: cre-sim-record.mjs --out <file> [--targets a,b] [--cre-bin <path>] [--attempts n] [--from-logs <dir>]\nunknown or incomplete option: ${argv[i]}`);
    process.exit(2);
  }
  i += 2;
}
const out = opt("--out");
if (!out) {
  console.error("--out <file> is required");
  process.exit(2);
}
const wanted = (opt("--targets") ?? SIM_TARGETS.map((t) => t.target).join(",")).split(",").map((s) => s.trim()).filter(Boolean);
const targets = wanted.map((w) => SIM_TARGETS.find((t) => t.target === w) ?? { target: w, label: w });
const attempts = Math.max(1, Number(opt("--attempts") ?? 3));
const fromLogs = opt("--from-logs");
const bin = opt("--cre-bin") ?? process.env.VERIYIELD_CRE_BIN ?? (existsSync(join(process.env.HOME ?? "", ".cre", "cre")) ? join(process.env.HOME, ".cre", "cre") : "cre");

let cliVersion = null;
if (!fromLogs) {
  const v = spawnSync(bin, ["version"], { encoding: "utf8", timeout: 30_000 });
  if (v.error) {
    console.error(`the \`cre\` CLI was not found (${bin}). Install it first (see docs/cre-simulation.md).`);
    process.exit(1);
  }
  cliVersion = parseCliVersion(`${v.stdout}${v.stderr}`);
} else if (existsSync(join(resolve(fromLogs), "version.txt"))) {
  cliVersion = parseCliVersion(readFileSync(join(resolve(fromLogs), "version.txt"), "utf8"));
}

/** Run (or read the saved log of) one target. */
function runTarget(t, entryFor) {
  if (fromLogs) {
    const p = join(resolve(fromLogs), `${t.target}.txt`);
    return existsSync(p) ? entryFor(t, readFileSync(p, "utf8")) : entryFor(t, "", { error: `no saved log at ${p}` });
  }
  // Read-only by construction: the argument list has no --broadcast and the subcommand is always `workflow simulate`.
  const args = ["workflow", "simulate", WORKFLOW, "--target", t.target, "--non-interactive", "--trigger-index", "0", "--engine-logs"];
  let log = "";
  let entry = null;
  for (let i = 0; i < attempts; i++) {
    process.stderr.write(`simulating ${t.target} (attempt ${i + 1}/${attempts})...\n`);
    const r = spawnSync(bin, args, { cwd: creDir, encoding: "utf8", timeout: 240_000, maxBuffer: 64 * 1024 * 1024 });
    log = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
    if (r.error) {
      entry = entryFor(t, log, { error: r.error.code === "ENOENT" ? "the `cre` CLI was not found" : String(r.error.message) });
      break;
    }
    if (extractReport(log)) {
      entry = entryFor(t, log);
      break;
    }
    entry = entryFor(t, log, { error: simulateError(log, r.status) });
    // Auth problems are not transient; only a CRE API 5xx is worth retrying.
    if (!/HTTP 5\d\d/.test(log)) break;
  }
  return entry;
}

const entries = targets.map((t) => runTarget(t, targetEntry));
const records = {};
if (withV2) for (const t of SIM_V2_TARGETS) records[t.target] = runTarget(t, v2TargetEntry);
for (const e of entries) {
  console.error(e.ran ? `${e.target}: ${e.summary} (${e.reads ?? "?"} reads)` : `${e.target}: COULD NOT RUN: ${e.error}`);
}
if (!entries.some((e) => e.ran)) {
  console.error("no target produced a simulation result; nothing written.");
  process.exit(1);
}
const record = buildSimulationRecord({ entries, cliVersion, source: sourceFromEnv(process.env), records });
mkdirSync(dirname(resolve(out)), { recursive: true });
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.error(`wrote ${out}: ${record.passed}/${record.total} checks across ${record.targetsRan}/${record.targetsTotal} targets`);
