#!/usr/bin/env node
/**
 * One-screen, plain-English health summary of the VeriYield CRE monitor.
 *
 *   npm run monitor:report                    (from cre/peg-rate-verification)
 *   node cre/scripts/monitor-report.mjs [--json] [--no-history]
 *        [--monitor-config <file>] [--sepolia-config <file>]   (local failure-injection copies)
 *        [--from-logs <dir>]                  (summarize saved simulate output: monitor.log, sepolia.log)
 *
 * Runs both simulations (read-only: no deploy, no --broadcast, no keys, no secrets), prints the
 * summary, and compares with the previous run saved in cre/monitor-history/ (git-ignored).
 * Exit code: 0 healthy, 1 needs attention (warnings), 2 action needed or could not run.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { simulate } from "./lib/runSim.mjs";
import { extractReport, summarize } from "./lib/summary.mjs";

const creDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);

const reports = {};
const errors = {};
const fromLogs = opt("--from-logs");
for (const [key, target, file] of [["monitor", "simulation-settings", "monitor.log"], ["sepolia", "sepolia-settings", "sepolia.log"]]) {
  if (fromLogs) {
    const p = join(resolve(fromLogs), file);
    reports[key] = existsSync(p) ? extractReport(readFileSync(p, "utf8")) : null;
    if (!reports[key]) errors[key] = `no report in ${p}`;
    continue;
  }
  process.stderr.write(`running ${target} simulation...\n`);
  const r = simulate(creDir, target, { configPath: opt(key === "monitor" ? "--monitor-config" : "--sepolia-config") });
  reports[key] = r.report;
  if (!r.report) errors[key] = r.error;
}

const histDir = join(creDir, "monitor-history");
const histFile = join(histDir, "last.json");
const usingInjected = Boolean(opt("--monitor-config") || opt("--sepolia-config") || fromLogs);
let previous = null;
if (!flag("--no-history") && existsSync(histFile)) {
  try {
    previous = JSON.parse(readFileSync(histFile, "utf8"));
  } catch {
    previous = null;
  }
}

const out = summarize(reports, previous, { errors });
if (flag("--json")) {
  console.log(JSON.stringify({ overall: out.worst, passed: out.passed, total: out.total, problems: out.problems, reports }, null, 2));
} else {
  console.log(out.text);
}
// Never overwrite the baseline with a run that used injected/test configs or logs.
if (!flag("--no-history") && !usingInjected && reports.monitor && reports.sepolia) {
  mkdirSync(histDir, { recursive: true });
  const slim = (r) => ({ severity: r.severity, summary: r.summary, failedChecks: r.failedChecks });
  writeFileSync(histFile, `${JSON.stringify({ at: new Date().toISOString(), monitor: slim(reports.monitor), sepolia: slim(reports.sepolia) }, null, 1)}\n`);
}
process.exit(out.worst === "ok" ? 0 : out.worst === "warning" ? 1 : 2);
