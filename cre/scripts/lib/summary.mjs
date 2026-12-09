/**
 * Plain-English health summary of the two CRE simulations (pure functions; no network, no secrets).
 * Input is the JSON string the workflow returns (`cre workflow simulate` prints it after
 * "Simulation Result:"). Used by `npm run monitor:report`.
 */

const SEV_WORD = { ok: "HEALTHY", warning: "NEEDS ATTENTION", critical: "ACTION NEEDED" };
const rank = { ok: 0, warning: 1, critical: 2 };

/** Pull the returned report object out of raw `cre workflow simulate` output. */
export function extractReport(logText) {
  const m = /Simulation Result:\s*\n("(?:[^"\\]|\\.)*")\s*\n/.exec(logText);
  if (!m) return null;
  try {
    const inner = JSON.parse(m[1]);
    return typeof inner === "string" ? JSON.parse(inner) : inner;
  } catch {
    return null;
  }
}

const check = (r, name) => r?.checks?.find((c) => c.name === name);
const num = (re, text) => {
  const m = re.exec(text ?? "");
  return m ? Number(m[1]) : null;
};
const dur = (s) => {
  if (s == null) return "unknown";
  if (s < 120) return `${Math.round(s)}s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} days`;
};

/** What each failing check means, in one line, plus where to read more. Matched by name. */
const EXPLAIN = [
  [/^cross:usdc-usd:spread$/, "USDC is priced differently on different chains. Stop routing deposits to the low chain until it closes."],
  [/^cross:eth-usd:spread$/, "ETH differs between chains; usually a fast price move (finalized-block lag). If it persists in a calm market, one feed is wrong."],
  [/:sequencer$/, "An L2 sequencer is down or just restarted. Do not act on that chain's prices until the 1h grace period passes."],
  [/:usdc-usd:price$/, "A USDC price feed is outside 0.98-1.02. Compare with data.chain.link; a real de-peg affects every position."],
  [/:(eth|pol|avax)-usd:price$/, "A price feed is outside its sanity band (likely a feed migration or config error)."],
  [/^sepolia-usdc-feed-freshness$/, "The Sepolia USDC/USD feed is late (warning) or close to the vault's 90,000 s cutoff (critical): deposits stop at the cutoff, withdrawals do not."],
  [/:freshness$/, "A price feed has not updated within heartbeat + 1h."],
  [/:aave-usdc-apy$/, "Aave USDC supply APY is outside 0-25% or unreadable (check utilization on app.aave.com)."],
  [/^vault-strategy-wiring$|^hook-wiring$|^guardian-wiring$|^allocator-wiring$|^reporter-roles-wiring$/, "Contracts no longer point at each other as the manifest says. Treat as serious until explained."],
  [/^vault-backing$/, "Vault cash + strategy assets are below what depositors are owed."],
  [/^vault-unreported-yield$/, "Aave interest has accrued but is not booked yet; call Reporter.reportStrategy."],
  [/^deposits-paused$/, "Deposits are paused (guardian pause or never opened). Confirm it was intended."],
  [/^shutdown-flags$|^vault-not-shutdown$/, "A shutdown has been recorded. Confirm it was intended."],
  [/^deposit-capacity$/, "Deposit cap nearly reached, or the hook reports zero capacity."],
  [/^allocator-params$/, "An allocator-guard limit is looser than the pinned expectation, or the strategy is unapproved."],
  [/^allocator-caps$/, "The strategy holds more than the allocator caps allow."],
  [/^allocator-idle-floor$/, "Idle cash is below the allocator guard's floor; withdrawals may be constrained."],
  [/^reporter-freshness$/, "The strategy has not been reported for too long; interest is not being booked."],
  [/^vault-idle-cash-shortfall$/, "The vault holds less USDC than it books as idle: money left without being booked. Treat as serious."],
  [/^vault-idle-cash-surplus$/, "The vault holds USDC it does not book as idle (a direct transfer or donation). Harmless to depositors, but find the source."],
  [/^vault-conversion-consistency$/, "pricePerShare/convertToAssets/convertToShares disagree with the vault's own totals; do not trust share maths until explained."],
  [/^seed-shares-locked$/, "The launch seed shares at the dead address are below the configured minimum."],
  [/^withdraw-liquidity$/, "One configured-size withdrawal could not be paid from idle cash plus what Aave can return."],
  [/^read-lag$/, "This run read an old block; deposits and withdrawals newer than it are invisible."],
  [/^vault-|^sepolia-/, "A vault or Sepolia feed check failed; see the detail and docs/cre-alert-runbook.md."],
];
export const explain = (name) => EXPLAIN.find(([re]) => re.test(name))?.[1] ?? "See docs/cre-alert-runbook.md.";

function mainnetLines(r) {
  const L = [];
  const chains = (r.chains ?? []).map((c) => `${c.label} ${c.passed}/${c.total}`).join(", ");
  if (chains) L.push(`  Chains: ${chains}`);
  const usdc = check(r, "cross:usdc-usd:spread");
  const spread = num(/spread ([\d.]+) bps/, usdc?.detail);
  const lo = /low (\S+) ([\d.]+)/.exec(usdc?.detail ?? "");
  const hi = /high (\S+) ([\d.]+)/.exec(usdc?.detail ?? "");
  if (spread != null && lo && hi) L.push(`  USDC: ${Number(lo[2]).toFixed(4)} (${lo[1]}) to ${Number(hi[2]).toFixed(4)} (${hi[1]}); chains differ by ${spread} bps`);
  const eth = check(r, "cross:eth-usd:spread");
  const es = num(/spread ([\d.]+) bps/, eth?.detail);
  if (es != null) L.push(`  ETH: chains differ by ${es} bps (warning above 200)`);
  const seq = (r.checks ?? []).filter((c) => c.name.endsWith(":sequencer"));
  if (seq.length) L.push(`  L2 sequencers: ${seq.map((c) => `${c.name.split(":")[0]} ${c.status === "pass" ? "up" : "PROBLEM"}`).join(", ")}`);
  const apys = (r.checks ?? []).filter((c) => c.name.endsWith(":aave-usdc-apy")).map((c) => num(/APY ([\d.]+)%/, c.detail)).filter((x) => x != null);
  if (apys.length) L.push(`  Aave USDC supply APY: ${Math.min(...apys).toFixed(2)}% to ${Math.max(...apys).toFixed(2)}% across ${apys.length} chains`);
  return L;
}

function sepoliaLines(r) {
  const L = [];
  const peg = check(r, "sepolia-usdc-peg");
  const price = num(/USD ([\d.]+) \(/, peg?.detail);
  if (price != null) L.push(`  Sepolia USDC price: ${price}`);
  const sp = check(r, "vault-totals-share-price");
  const share = num(/share price ([\d.]+)/, sp?.detail);
  if (share != null) L.push(`  Vault share price: ${share.toFixed(6)}`);
  const bk = check(r, "vault-backing");
  const gap = num(/gap (-?[\d.]+) bps/, bk?.detail);
  if (gap != null) L.push(`  Backing vs booked assets: ${gap >= 0 ? "+" : ""}${gap} bps (${gap >= 0 ? "fully backed" : "SHORT"})`);
  const wl = check(r, "withdraw-liquidity");
  if (wl) L.push(`  Withdraw liquidity: ${wl.status === "pass" ? "covered" : "NOT COVERED"} (${wl.detail.replace(/^a /, "a ").split(": ").slice(1).join(": ") || wl.detail})`);
  const ic = check(r, "vault-idle-cash-shortfall");
  if (ic) L.push(`  Booked idle vs real cash: ${ic.status === "pass" ? "reconciled" : "MISMATCH"}`);
  const rl = check(r, "read-lag");
  const blk = /read at (\w+) block (\d+), (-?\d+)s old/.exec(rl?.detail ?? "");
  if (blk) L.push(`  Read ${blk[1]} block ${blk[2]}, ${dur(Number(blk[3]))} old`);
  const dep = check(r, "deposits-paused");
  if (dep) L.push(`  Deposits: ${dep.status === "pass" ? "open" : "BLOCKED"}`);
  const cap = check(r, "deposit-capacity");
  const util = num(/utilization ([\d.]+) bps/, cap?.detail);
  if (util != null) L.push(`  Deposit cap used: ${(util / 100).toFixed(4)}%`);
  const caps = check(r, "allocator-caps");
  const share2 = num(/is ([\d.]+) bps of totalAssets/, caps?.detail);
  if (share2 != null) L.push(`  Strategy holds ${(share2 / 100).toFixed(1)}% of assets (cap ${(num(/capBps (\d+)/, caps?.detail) ?? 0) / 100}%)`);
  const rep = check(r, "reporter-freshness");
  const age = num(/reported (\d+)s ago/, rep?.detail);
  if (age != null) L.push(`  Last strategy report: ${dur(age)} ago`);
  const sd = check(r, "shutdown-flags");
  if (sd) L.push(`  Shutdown: ${sd.status === "pass" ? "none recorded" : "RECORDED"}`);
  return L;
}

/** Compare to the previous saved run: what newly broke, what cleared. */
export function compareRuns(prev, cur) {
  if (!prev) return null;
  const failing = (x) => new Set((x?.failedChecks ?? []));
  const p = failing(prev);
  const c = failing(cur);
  return {
    newlyFailing: [...c].filter((n) => !p.has(n)),
    cleared: [...p].filter((n) => !c.has(n)),
    stillFailing: [...c].filter((n) => p.has(n)),
  };
}

/**
 * @param {{ monitor?: object|null, sepolia?: object|null }} reports   parsed workflow results
 * @param {{ monitor?: object|null, sepolia?: object|null, at?: string }} [previous]   previous saved run
 * @param {{ now?: Date, errors?: Record<string,string> }} [opts]
 */
export function summarize(reports, previous = null, opts = {}) {
  const now = opts.now ?? new Date();
  const errors = opts.errors ?? {};
  const L = [];
  const parts = [
    ["Mainnet monitor (6 chains)", "monitor", mainnetLines],
    ["Base Sepolia vault (testnet)", "sepolia", sepoliaLines],
  ];
  let worst = "ok";
  let passed = 0;
  let total = 0;
  const problems = [];
  const body = [];
  for (const [title, key, lines] of parts) {
    const r = reports[key];
    if (!r) {
      worst = "critical";
      body.push(`${title}: COULD NOT RUN${errors[key] ? ` (${errors[key]})` : ""}`);
      body.push("  The simulation did not return a report. Re-run; if it repeats see docs/cre-alert-runbook.md (Read failures).");
      continue;
    }
    if (rank[r.severity] > rank[worst]) worst = r.severity;
    const checks = r.checks ?? [];
    passed += checks.filter((c) => c.status === "pass").length;
    total += checks.length;
    body.push(`${title}: ${SEV_WORD[r.severity] ?? r.severity} - ${r.summary}`);
    body.push(...lines(r));
    for (const c of checks.filter((x) => x.status === "fail")) problems.push({ ...c, profile: key });
  }
  L.push(`VeriYield CRE health, ${now.toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })} ET`);
  L.push(`OVERALL: ${SEV_WORD[worst]}${total ? ` (${passed}/${total} checks passing)` : ""}`);
  L.push("");
  L.push(...body);
  if (problems.length) {
    L.push("");
    L.push("What needs a look (critical first):");
    problems.sort((a, b) => rank[b.severity] - rank[a.severity]);
    for (const c of problems.slice(0, 8)) {
      L.push(`  [${c.severity.toUpperCase()}] ${c.name}`);
      L.push(`      ${explain(c.name)}`);
      L.push(`      detail: ${c.detail.length > 160 ? `${c.detail.slice(0, 157)}...` : c.detail}`);
    }
    if (problems.length > 8) L.push(`  ... and ${problems.length - 8} more (full list in the simulation output)`);
    L.push("  What to do: docs/cre-alert-runbook.md");
  }
  const prev = previous ? { failedChecks: [...(previous.monitor?.failedChecks ?? []).map((n) => n), ...(previous.sepolia?.failedChecks ?? [])] } : null;
  const cur = { failedChecks: [...(reports.monitor?.failedChecks ?? []), ...(reports.sepolia?.failedChecks ?? [])] };
  const cmp = compareRuns(prev, cur);
  L.push("");
  if (!cmp) {
    L.push("Since last run: no previous run saved yet (this one is now the baseline).");
  } else {
    const t = previous.at ? new Date(previous.at) : null;
    const when = t && !Number.isNaN(t.getTime()) ? ` (${t.toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })} ET)` : "";
    if (!cmp.newlyFailing.length && !cmp.cleared.length) L.push(`Since last run${when}: no change in failing checks${cmp.stillFailing.length ? ` (${cmp.stillFailing.length} still failing)` : ""}.`);
    else {
      L.push(`Since last run${when}:`);
      if (cmp.newlyFailing.length) L.push(`  NEW problems: ${cmp.newlyFailing.join(", ")}`);
      if (cmp.cleared.length) L.push(`  Cleared: ${cmp.cleared.join(", ")}`);
      if (cmp.stillFailing.length) L.push(`  Still failing: ${cmp.stillFailing.join(", ")}`);
    }
  }
  L.push("Read-only: nothing was deployed, sent or changed. (CRE keeps no state between runs, so this comparison is made here, on your machine.)");
  return { text: L.join("\n"), worst, passed, total, problems };
}
