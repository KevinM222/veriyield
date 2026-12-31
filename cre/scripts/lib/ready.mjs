/**
 * Pure helpers for `npm run cre:ready` and `npm run cre:deploy` (no network, no CLI calls here).
 * Nothing in this file deploys, requests access or touches a secret.
 */

/** Parse the text printed by `cre whoami`. */
export function parseWhoami(text) {
  const t = String(text ?? "");
  const field = (label) => new RegExp(`${label}:\\s*([^\\n│]+)`, "i").exec(t)?.[1]?.trim() ?? "";
  const email = field("Email");
  const orgId = field("Organization ID");
  const orgName = field("Organization Name");
  const access = field("Deploy Access");
  const signedIn = Boolean(email || orgId);
  let deployAccess = "unknown";
  if (/^enabled\b/i.test(access)) deployAccess = "enabled";
  else if (/^not enabled\b/i.test(access)) deployAccess = "not-enabled";
  const hint = /HTTP\s+5\d\d/.exec(t)?.[0] ?? "";
  return { signedIn, email, orgId, orgName, deployAccess, transient: !signedIn && Boolean(hint), raw: access };
}

/** Gate over a parsed `cre whoami`. */
export function loginGate(w) {
  if (!w.signedIn) return { ok: false, detail: w.transient ? "could not reach the CRE API (transient HTTP 5xx): retry" : "not signed in: run `cre login`" };
  return { ok: true, detail: `signed in as ${w.email || "?"}${w.orgName ? ` (${w.orgName}${w.orgId ? `, ${w.orgId}` : ""})` : ""}` };
}

export function accessGate(w) {
  if (!w.signedIn) return { ok: false, detail: "unknown (not signed in)" };
  if (w.deployAccess === "enabled") return { ok: true, detail: "Deploy Access: Enabled" };
  if (w.deployAccess === "not-enabled") return { ok: false, detail: "Deploy Access: Not enabled. Only Chainlink can enable it for the organization; Kevin requests it with `cre account access` (not run by this script). Re-run when `cre whoami` shows Enabled." };
  return { ok: false, detail: `Deploy Access could not be read from \`cre whoami\` (got "${w.raw || "nothing"}")` };
}

/** Constants from contracts/src/libraries/BaseConstants.sol evaluated to BigInt. */
export function parseBaseConstants(solText) {
  const raw = {};
  for (const m of solText.matchAll(/uint256\s+internal\s+constant\s+([A-Z0-9_]+)\s*=\s*([^;]+);/g)) raw[m[1]] = m[2].trim();
  const vals = {};
  const unit = { second: 1n, seconds: 1n, minutes: 60n, hours: 3600n, days: 86400n, weeks: 604800n };
  const evalTerm = (term) => {
    const t = term.trim();
    let m = /^([\d_]+)\s+(seconds?|minutes|hours|days|weeks)$/.exec(t);
    if (m) return BigInt(m[1].replaceAll("_", "")) * unit[m[2]];
    m = /^(\d[\d_]*)e(\d+)$/.exec(t);
    if (m) return BigInt(m[1].replaceAll("_", "")) * 10n ** BigInt(m[2]);
    if (/^[\d_]+$/.test(t)) return BigInt(t.replaceAll("_", ""));
    if (/^[A-Z0-9_]+$/.test(t)) return get(t);
    throw new Error(`cannot evaluate "${t}"`);
  };
  const get = (name) => {
    if (vals[name] !== undefined) return vals[name];
    if (raw[name] === undefined) throw new Error(`unknown constant ${name}`);
    const expr = raw[name];
    // + and * only (BaseConstants uses `A + B` and `N * UNIT`); * binds tighter than +
    const sum = expr.split("+").map((part) => part.split("*").reduce((acc, f) => acc * evalTerm(f), 1n)).reduce((a, b) => a + b, 0n);
    vals[name] = sum;
    return sum;
  };
  const out = {};
  for (const name of Object.keys(raw)) {
    try {
      out[name] = get(name);
    } catch {
      /* strings and addresses are not numbers */
    }
  }
  return out;
}

const ALLOCATOR_PIN_KEYS = ["capAbs", "capBps", "epochMoveBps", "cooldown", "minIdleBps"];

/**
 * Strict security pin: a testnet config's allocatorExpected must equal that deployment's own
 * expected limits. Those limits are the live on-chain values, not the BaseConstants mainnet defaults.
 */
export function testnetAllocatorPinGate(label, expected, deploymentLimits) {
  const bad = [];
  for (const key of ALLOCATOR_PIN_KEYS) {
    if (deploymentLimits?.[key] === undefined) bad.push(`${label}.${key}: deployment limit missing`);
    else if (expected?.[key] === undefined || BigInt(expected[key]) !== BigInt(deploymentLimits[key])) {
      bad.push(`${label}.${key} (config ${expected?.[key] ?? "missing"}, deployment ${deploymentLimits[key]})`);
    }
  }
  return bad.length
    ? { ok: false, detail: `allocator pin drift: ${bad.join("; ")}` }
    : { ok: true, detail: `${label} matches the testnet deployment pin (capBps ${deploymentLimits.capBps}, minIdleBps ${deploymentLimits.minIdleBps}, capAbs ${deploymentLimits.capAbs})` };
}

/**
 * Mainnet / default launch numbers from BaseConstants.sol. Writer defaults must follow those
 * constants. Testnet allocatorExpected pins are checked separately and are not compared here.
 */
export function mainnetDefaultsGate(solText, writerConfig) {
  const k = parseBaseConstants(solText);
  const reb = writerConfig?.rebalancer ?? {};
  const pairs = [
    ["AAVE_CAP_ABS", reb.capAbs ?? reb.aaveCapAbs, k.AAVE_CAP_ABS],
    ["AAVE_CAP_BPS", reb.capBps ?? reb.targetDebtBps, k.AAVE_CAP_BPS],
    ["MIN_IDLE_BPS", reb.minIdleBps ?? reb.idleBufferBps, k.MIN_IDLE_BPS],
    ["MIN_IDLE", reb.minIdle ?? reb.minIdleAbs, k.MIN_IDLE],
    ["writer.targetDebtBps", reb.targetDebtBps, k.AAVE_CAP_BPS],
    ["writer.idleBufferBps", reb.idleBufferBps, k.MIN_IDLE_BPS],
  ];
  const bad = [];
  for (const [name, got, want] of pairs) {
    if (want === undefined) bad.push(`${name}: BaseConstants value not found`);
    else if (got === undefined || BigInt(got) !== want) bad.push(`${name} (got ${got ?? "missing"}, BaseConstants ${want})`);
  }
  return bad.length
    ? { ok: false, detail: `mainnet default drift: ${bad.join("; ")}` }
    : { ok: true, detail: `writer defaults match BaseConstants.sol (capBps ${k.AAVE_CAP_BPS}, minIdleBps ${k.MIN_IDLE_BPS}, capAbs ${k.AAVE_CAP_ABS}, minIdle ${k.MIN_IDLE})` };
}

/**
 * The Sepolia config must agree with the shared launch numbers in BaseConstants.sol
 * (peg band, feed heartbeat + margin, seed). Allocator-guard pins are deployment-specific
 * and are checked by testnetAllocatorPinGate, not against the mainnet defaults.
 */
export function baseConstantsGate(sepoliaConfig, solText) {
  const k = parseBaseConstants(solText);
  const s = sepoliaConfig.sepolia;
  const pairs = [
    ["pegMin", Math.round(s.pegMin * 1e8), k.DEPEG_MIN],
    ["pegMax", Math.round(s.pegMax * 1e8), k.DEPEG_MAX],
    ["feedHeartbeatSeconds", s.feedHeartbeatSeconds, k.PRICE_HEARTBEAT],
    ["stalenessMarginSeconds", s.stalenessMarginSeconds, k.STALENESS_MARGIN],
    ["flow.seedSharesMin", s.flow?.seedSharesMin, k.SEED],
  ];
  const bad = [];
  for (const [name, cfg, want] of pairs) {
    if (want === undefined) bad.push(`${name}: BaseConstants value not found`);
    else if (cfg === undefined || BigInt(cfg) !== want) bad.push(`${name} (config ${cfg ?? "missing"}, BaseConstants ${want})`);
  }
  return bad.length ? { ok: false, detail: `drift from BaseConstants.sol: ${bad.join("; ")}` } : { ok: true, detail: `${pairs.length} numbers match contracts/src/libraries/BaseConstants.sol` };
}

/** EVM reads one cron run makes for the Sepolia profile (<= 3 isolated multicalls + one per cross-check). */
export const SEPOLIA_BASE_READS = 3;
export const CRE_READ_LIMIT = 15;
export function readBudgetGate(sepoliaConfig) {
  const cross = (sepoliaConfig.sepolia?.crossChecks ?? []).length;
  const n = SEPOLIA_BASE_READS + cross;
  return n <= CRE_READ_LIMIT ? { ok: true, detail: `${n} EVM reads per run (3 multicalls + ${cross} cross-checks), limit ${CRE_READ_LIMIT}` } : { ok: false, detail: `${n} EVM reads per run exceeds CRE's limit of ${CRE_READ_LIMIT}` };
}

/**
 * The simulation must be a clean RUN: all 26 checks executed, alert delivery disabled, no HTTP from the workflow.
 * Vault health (the verdict of those checks) is returned separately: a real on-chain warning such as a stale
 * reporter is a finding, not a defect in the workflow, so it only blocks with { requireHealthy: true }.
 */
export function simulationRunGate(report, expectedChecks, { requireHealthy = false } = {}) {
  if (!report) return { ok: false, detail: "simulation returned no report", health: "unknown" };
  const n = report.checks?.length ?? 0;
  if (n !== expectedChecks) return { ok: false, detail: `${n} checks ran, expected ${expectedChecks}`, health: report.severity ?? "unknown" };
  if (report.alertDelivery?.status !== "disabled") return { ok: false, detail: `alert delivery is "${report.alertDelivery?.status}", expected "disabled"`, health: report.severity };
  const health = report.severity ?? "unknown";
  const failed = (report.failedChecks ?? []).join(", ");
  if (requireHealthy && health !== "ok") return { ok: false, detail: `ran ${n}/${expectedChecks} checks but vault health is ${health}${failed ? ` (${failed})` : ""}`, health };
  return { ok: true, detail: `ran ${n}/${expectedChecks} checks cleanly; vault health: ${health}${failed ? ` (failed: ${failed})` : ""}`, health };
}

/** The commands `cre:deploy` runs/prints (kept in one place so the docs and the tests agree). */
export const DEPLOY_TARGET = "sepolia-settings";
export const WORKFLOW_PATH = "peg-rate-verification";
export const WORKFLOW_NAME = "veriyield-sepolia-vault-monitor";
export const deployArgs = () => ["workflow", "deploy", WORKFLOW_PATH, "--target", DEPLOY_TARGET];
export const verifyCommands = () => [
  ["workflow", "list", "--registry", "private"],
  ["workflow", "get", WORKFLOW_PATH, "--target", DEPLOY_TARGET, "--output", "json"],
  ["execution", "list", WORKFLOW_NAME, "--limit", "5"],
];
export const pauseArgs = () => ["workflow", "pause", WORKFLOW_PATH, "--target", DEPLOY_TARGET];
