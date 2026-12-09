/**
 * Pure helpers for the scheduled CRE *simulation* record (no network, no CLI calls, no secrets).
 *
 * `cre workflow simulate` runs the workflow in Chainlink's local simulator. It is NOT a DON run: nothing is deployed,
 * nothing is registered, there is no DON consensus. The record built here says so in its own fields
 * (`mode: "cre-workflow-simulate"`, `creDonRun: false`, `broadcast: false`) and the website refuses to show a record
 * that does not.
 */
import { extractReport } from "./summary.mjs";

export const SIM_SCHEMA = "veriyield.cre-simulation/v1";
export const SIM_MODE = "cre-workflow-simulate";
export const SIM_NOTICE =
  "Result of `cre workflow simulate` (Chainlink's local simulator). It is not a CRE DON run: nothing is deployed to CRE and there is no DON consensus. Broadcast is off, so nothing is written onchain.";
export const CRE_READ_LIMIT = 15;
export const WORKFLOW = "peg-rate-verification";

/**
 * Extra read-only target (Base Sepolia v2 vault, #96). Opt-in (`--with-v2`): it is NOT added to `targets`, so the v1
 * `latest.json` shape (two targets, its totals) is unchanged. Its record goes under the new top-level key `records`.
 */
export const SIM_V2_TARGETS = Object.freeze([{ target: "sepolia-v2-settings", label: "Base Sepolia v2 vault" }]);

/** The two read-only targets from cre/project.yaml that run without a private key. */
export const SIM_TARGETS = Object.freeze([
  { target: "sepolia-settings", label: "Base Sepolia vault" },
  { target: "simulation-settings", label: "Mainnet monitor (6 chains)" },
]);

const RANK = { ok: 0, warning: 1, critical: 2 };
const SEVERITIES = new Set(Object.keys(RANK));

/** `cre version` prints "CRE CLI version v1.42.0". */
export function parseCliVersion(text) {
  const m = /CRE CLI version\s+(v\d+\.\d+\.\d+[\w.+-]*)/i.exec(String(text ?? ""));
  return m ? m[1] : null;
}

/**
 * EVM reads one run made. With `--engine-logs` the simulator logs one `EVM Chain CallContract Finished` line per
 * eth_call-style capability call (CRE's budget is 15 per run). Returns null when the log has no such line, because an
 * unknown count must never be shown as zero.
 */
export function parseEngineReads(logText) {
  const n = (String(logText ?? "").match(/"msg":"EVM Chain CallContract Finished"/g) ?? []).length;
  return n > 0 ? n : null;
}

/** First useful error line from a failed `cre workflow simulate` (never includes env or tokens: the CLI does not print them). */
export function simulateError(logText, status) {
  const lines = String(logText ?? "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const hit =
    /HTTP 5\d\d/.exec(logText ?? "")?.[0] ??
    lines.find((l) => /authentication required/i.test(l)) ??
    lines.find((l) => /not logged in|CRE_API_KEY|must be|please log in/i.test(l)) ??
    lines.find((l) => /error|failed/i.test(l) && !/^! Using default private key/.test(l));
  return (hit ?? `exit ${status ?? "?"}, no simulation result in the output`).slice(0, 160);
}

/** One target's entry from its raw simulate output. `error` marks a target that could not run. */
export function targetEntry({ target, label }, logText, { error } = {}) {
  const report = error ? null : extractReport(logText);
  if (!report || !Array.isArray(report.checks)) {
    return { target, label, workflow: WORKFLOW, ran: false, error: String(error ?? simulateError(logText)).slice(0, 160), severity: "critical", passed: 0, total: 0, failedChecks: [], reads: null, readLimit: CRE_READ_LIMIT, checks: [] };
  }
  const checks = report.checks.map((c) => ({ name: String(c.name), status: c.status === "pass" ? "pass" : "fail", severity: SEVERITIES.has(c.severity) ? c.severity : "warning" }));
  const failedChecks = checks.filter((c) => c.status === "fail").map((c) => c.name);
  return {
    target,
    label,
    workflow: WORKFLOW,
    ran: true,
    severity: SEVERITIES.has(report.severity) ? report.severity : failedChecks.length ? "warning" : "ok",
    summary: String(report.summary ?? "").slice(0, 200),
    passed: checks.length - failedChecks.length,
    total: checks.length,
    failedChecks,
    reads: parseEngineReads(logText),
    readLimit: CRE_READ_LIMIT,
    checks,
  };
}

/**
 * Same as targetEntry, except that checks the report marks `informational` (the v2 testnet findings: 60 s timelock
 * delays, temporary signers) are listed under `informational` and are not counted in passed/total or failedChecks,
 * the same rule the v2 monitor and /api/chainlink-status use.
 */
export function v2TargetEntry(target, logText, opts = {}) {
  const e = targetEntry(target, logText, opts);
  if (!e.ran) return { ...e, informational: [] };
  const report = extractReport(logText);
  const info = new Set((report.checks ?? []).filter((c) => c && c.informational === true).map((c) => String(c.name)));
  const checks = e.checks.map((c) => (info.has(c.name) ? { ...c, informational: true } : c));
  const counted = checks.filter((c) => !c.informational);
  return {
    ...e,
    checks,
    passed: counted.filter((c) => c.status === "pass").length,
    total: counted.length,
    failedChecks: counted.filter((c) => c.status === "fail").map((c) => c.name),
    informational: checks.filter((c) => c.informational).map((c) => ({ name: c.name, status: c.status })),
  };
}

/**
 * @param {{ entries: object[], cliVersion: string|null, now?: Date, source?: object }} p
 * Totals count only targets that ran; a target that could not run is listed with its error and `ran: false`.
 */
export function buildSimulationRecord({ entries, cliVersion, now = new Date(), source, records }) {
  const ran = entries.filter((e) => e.ran);
  const severity = entries.reduce((w, e) => (RANK[e.severity] > RANK[w] ? e.severity : w), "ok");
  return {
    schema: SIM_SCHEMA,
    at: now.toISOString(),
    mode: SIM_MODE,
    creDonRun: false,
    broadcast: false,
    cli: { version: cliVersion },
    source: source ?? { runner: "local" },
    notice: SIM_NOTICE,
    severity,
    passed: ran.reduce((n, e) => n + e.passed, 0),
    total: ran.reduce((n, e) => n + e.total, 0),
    targetsRan: ran.length,
    targetsTotal: entries.length,
    targets: entries,
    // New, optional: extra per-target records keyed by target name (e.g. "sepolia-v2-settings"). Absent when not asked for.
    ...(records && Object.keys(records).length ? { records } : {}),
  };
}

/** Where the scheduled job runs, from GitHub's own default env vars (no secrets involved). */
export function sourceFromEnv(env) {
  if (env.GITHUB_ACTIONS !== "true") return { runner: "local" };
  const repo = env.GITHUB_REPOSITORY ?? "";
  const id = env.GITHUB_RUN_ID ?? "";
  return { runner: "github-actions", ...(repo && id ? { runUrl: `https://github.com/${repo}/actions/runs/${id}` } : {}), ...(env.GITHUB_SHA ? { commit: env.GITHUB_SHA } : {}) };
}

const isInt = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * Consumer-side check of a record fetched from the public data branch. Returns a small, sanitized view, or null.
 * It refuses anything that does not carry the honest labels, so a malformed or tampered file cannot make the site
 * claim a DON run or a broadcast.
 */
export function validateSimulationRecord(raw, { nowMs = Date.now() } = {}) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.schema !== SIM_SCHEMA || raw.mode !== SIM_MODE || raw.creDonRun !== false || raw.broadcast !== false) return null;
  const atMs = Date.parse(raw.at);
  if (!Number.isFinite(atMs) || atMs > nowMs + 5 * 60_000) return null;
  if (!Array.isArray(raw.targets) || raw.targets.length < 1 || raw.targets.length > 8) return null;
  const targets = [];
  for (const t of raw.targets) {
    if (!t || typeof t !== "object" || typeof t.target !== "string" || !/^[a-z0-9-]{1,40}$/.test(t.target) || typeof t.ran !== "boolean") return null;
    if (!SEVERITIES.has(t.severity) || !isInt(t.passed, 500) || !isInt(t.total, 500) || t.passed > t.total) return null;
    targets.push({
      target: t.target,
      label: str(t.label, 60) || t.target,
      ran: t.ran,
      severity: t.severity,
      passed: t.passed,
      total: t.total,
      reads: isInt(t.reads, 1000) ? t.reads : null,
      failedChecks: Array.isArray(t.failedChecks) ? t.failedChecks.filter((n) => typeof n === "string").slice(0, 10).map((n) => n.slice(0, 80)) : [],
    });
  }
  const records = validateExtraRecords(raw.records);
  const passed = targets.filter((t) => t.ran).reduce((n, t) => n + t.passed, 0);
  const total = targets.filter((t) => t.ran).reduce((n, t) => n + t.total, 0);
  return {
    at: new Date(atMs).toISOString(),
    runUrl: /^https:\/\/github\.com\/[\w.-]{1,40}\/[\w.-]{1,100}\/actions\/runs\/\d{1,20}$/.test(raw.source?.runUrl ?? "") ? raw.source.runUrl : null,
    cliVersion: /^v\d+\.\d+\.\d+[\w.+-]{0,20}$/.test(raw.cli?.version ?? "") ? raw.cli.version : null,
    targets,
    passed,
    total,
    targetsRan: targets.filter((t) => t.ran).length,
    targetsTotal: targets.length,
    severity: targets.reduce((w, t) => (RANK[t.severity] > RANK[w] ? t.severity : w), "ok"),
    ...(records ? { records } : {}),
  };
}

/**
 * Optional `records` map: target name -> one target entry, same shape as an item of `targets` plus `informational`.
 * A malformed map or entry is dropped (never makes the whole record invalid, so old data stays valid).
 */
function validateExtraRecords(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [key, t] of Object.entries(raw).slice(0, 8)) {
    if (!/^[a-z0-9-]{1,40}$/.test(key) || !t || typeof t !== "object" || t.target !== key || typeof t.ran !== "boolean") continue;
    if (!SEVERITIES.has(t.severity) || !isInt(t.passed, 500) || !isInt(t.total, 500) || t.passed > t.total) continue;
    out[key] = {
      target: key,
      label: str(t.label, 60) || key,
      ran: t.ran,
      severity: t.severity,
      passed: t.passed,
      total: t.total,
      reads: isInt(t.reads, 1000) ? t.reads : null,
      failedChecks: Array.isArray(t.failedChecks) ? t.failedChecks.filter((n) => typeof n === "string").slice(0, 10).map((n) => n.slice(0, 80)) : [],
      informational: Array.isArray(t.informational)
        ? t.informational.filter((c) => c && typeof c.name === "string").slice(0, 10).map((c) => ({ name: c.name.slice(0, 80), status: c.status === "pass" ? "pass" : "fail" }))
        : [],
      ...(t.ran === false && typeof t.error === "string" ? { error: t.error.slice(0, 160) } : {}),
    };
  }
  return Object.keys(out).length ? out : null;
}
