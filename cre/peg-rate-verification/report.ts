/**
 * Pure verification logic for the CRE peg/rate workflow.
 * No I/O, no CRE SDK — unit-tested independently of simulation.
 */

export const RAY = 10n ** 27n;
export const SECONDS_PER_YEAR = 31_536_000n;
export const DEFAULT_PEG = 1;

export type Bounds = { min: number; max: number };

export function asBigInt(value: unknown): bigint | null {
  if (value == null || value === "") return null;
  try {
    return BigInt(value as string | number | bigint);
  } catch {
    return null;
  }
}

/** Convert a signed Chainlink answer into a finite number, or null. */
export function scaleAnswer(answer: unknown, decimals: unknown): number | null {
  const ans = asBigInt(answer);
  const dec = Number(decimals);
  if (ans == null || !Number.isInteger(dec) || dec < 0 || dec > 36) return null;
  const negative = ans < 0n;
  const raw = negative ? -ans : ans;
  const str = raw.toString().padStart(dec + 1, "0");
  const whole = dec === 0 ? str : str.slice(0, str.length - dec);
  const frac = dec === 0 ? "" : str.slice(str.length - dec);
  const num = Number(dec === 0 ? `${negative ? "-" : ""}${whole}` : `${negative ? "-" : ""}${whole}.${frac}`);
  return Number.isFinite(num) ? num : null;
}

/** (price - peg) / peg. 0 means exactly on peg. */
export function pegDeviation(price: number, peg = DEFAULT_PEG): number | null {
  if (!Number.isFinite(price) || !Number.isFinite(peg) || peg === 0) return null;
  return (price - peg) / peg;
}

export function checkPeg(price: number | null, bounds: Bounds, peg = DEFAULT_PEG) {
  if (price == null || !Number.isFinite(price) || price <= 0) {
    return { status: "fail" as const, inBand: false, price, deviation: null as number | null, deviationBps: null as number | null };
  }
  const deviation = pegDeviation(price, peg);
  if (deviation == null) {
    return { status: "fail" as const, inBand: false, price, deviation: null, deviationBps: null };
  }
  const inBand = price >= bounds.min && price <= bounds.max;
  return {
    status: inBand ? ("pass" as const) : ("fail" as const),
    inBand,
    price,
    deviation,
    deviationBps: deviation * 10_000,
  };
}

/** Aave liquidityRate (ray) -> compounded supply APY as a decimal (0.0513 = 5.13%). */
export function rayToSupplyApy(liquidityRate: unknown): number | null {
  const rate = asBigInt(liquidityRate);
  if (rate == null || rate < 0n) return null;
  if (rate === 0n) return 0;
  const apr = Number(rate) / Number(RAY);
  if (!Number.isFinite(apr)) return null;
  const seconds = Number(SECONDS_PER_YEAR);
  const apy = (1 + apr / seconds) ** seconds - 1;
  return Number.isFinite(apy) ? apy : null;
}

export function checkSupplyApy(apy: number | null, bounds: Bounds) {
  if (apy == null || !Number.isFinite(apy)) {
    return { status: "fail" as const, inBounds: false, apy, apyPercent: null as number | null };
  }
  const inBounds = apy >= bounds.min && apy <= bounds.max;
  return {
    status: inBounds ? ("pass" as const) : ("fail" as const),
    inBounds,
    apy,
    apyPercent: apy * 100,
  };
}

export function checkFreshness(updatedAt: unknown, nowSeconds: unknown, maxAgeSeconds: unknown) {
  const updated = asBigInt(updatedAt);
  const now = asBigInt(nowSeconds);
  const maxAge = asBigInt(maxAgeSeconds);
  if (updated == null || now == null || maxAge == null || updated === 0n || maxAge < 0n) {
    return { status: "fail" as const, stale: true, ageSeconds: null as number | null };
  }
  // Allow 60s of clock skew so a slightly-future updatedAt is not treated as invalid.
  if (updated > now + 60n) {
    return { status: "fail" as const, stale: true, ageSeconds: null };
  }
  const age = updated > now ? 0n : now - updated;
  const stale = age > maxAge;
  return {
    status: stale ? ("fail" as const) : ("pass" as const),
    stale,
    ageSeconds: Number(age),
  };
}

/** Sequencer uptime feed: answer 0 = up, 1 = down; wait out a grace period after it comes back. */
export const SEQUENCER_UP = 0n;

export function checkSequencer(answer: unknown, startedAt: unknown, nowSeconds: unknown, graceSeconds: unknown) {
  const ans = asBigInt(answer);
  const started = asBigInt(startedAt);
  const now = asBigInt(nowSeconds);
  const grace = asBigInt(graceSeconds);
  if (ans == null || started == null || now == null || grace == null || grace < 0n) {
    return { status: "fail" as const, up: false, reason: "invalid-round" as const, secondsSinceUp: null as number | null };
  }
  // The feed only ever reports 0 (up) or 1 (down); anything else is a broken read.
  if (ans !== SEQUENCER_UP && ans !== 1n) {
    return { status: "fail" as const, up: false, reason: "invalid-round" as const, secondsSinceUp: null };
  }
  if (ans !== SEQUENCER_UP) {
    return { status: "fail" as const, up: false, reason: "sequencer-down" as const, secondsSinceUp: null };
  }
  // Chainlink L2 docs: answer 0 is up and startedAt must be > 0. Grace uses now - startedAt.
  // Allow 120s of skew so a wall-clock `now` slightly behind the chain does not fail a live check.
  if (started === 0n || started > now + 120n) {
    return { status: "fail" as const, up: true, reason: "invalid-round" as const, secondsSinceUp: null };
  }
  const since = started > now ? 0n : now - started;
  if (since <= grace) {
    return { status: "fail" as const, up: true, reason: "grace-period" as const, secondsSinceUp: Number(since) };
  }
  return { status: "pass" as const, up: true, reason: "ok" as const, secondsSinceUp: Number(since) };
}

/** A plain USD price feed (e.g. ETH/USD): must be positive and fresh. */
export function checkUsdFeed(answer: unknown, decimals: unknown, updatedAt: unknown, nowSeconds: unknown, maxAgeSeconds: unknown) {
  const price = scaleAnswer(answer, decimals);
  const freshness = checkFreshness(updatedAt, nowSeconds, maxAgeSeconds);
  const priceOk = price != null && price > 0;
  const ok = priceOk && freshness.status === "pass";
  return {
    status: ok ? ("pass" as const) : ("fail" as const),
    price,
    positive: priceOk,
    freshness,
  };
}

/** What a failure of this check means: "critical" = act now, "warning" = look soon. */
export type Severity = "critical" | "warning";

export type CheckEntry = {
  name: string;
  status: "pass" | "fail";
  /** Impact if this check fails. */
  severity: Severity;
  detail: string;
  /**
   * Reported but never counted: a failing informational check does not change the verdict, severity, alert or
   * issue state (v2.ts uses it for testnet-only settings such as short timelock delays and temporary keys).
   */
  informational?: boolean;
};

export type Rollup = {
  ok: boolean;
  verdict: "pass" | "fail";
  /** "ok" when everything passes, otherwise the worst severity among failed checks. */
  severity: "ok" | Severity;
  failedChecks: string[];
  /** One-line alert naming the failed checks, or null when everything passes. */
  alert: string | null;
  /** Plain one-line summary, e.g. "PASS: 5/5 checks passed". */
  summary: string;
};

/** Turn a list of checks into the overall verdict, severity, alert line and summary. */
export function rollup(checks: CheckEntry[]): Rollup {
  const passed = checks.filter((c) => c.status === "pass").length;
  const failed = checks.filter((c) => c.status === "fail");
  const ok = failed.length === 0;
  const failedChecks = failed.map((c) => c.name);
  const severity: Rollup["severity"] = ok ? "ok" : failed.some((c) => c.severity === "critical") ? "critical" : "warning";
  const summary = ok
    ? `PASS: ${passed}/${checks.length} checks passed`
    : `FAIL: ${passed}/${checks.length} checks passed (failed: ${failedChecks.join(", ")})`;
  // Alert names the worst failures first (critical before warning), with details for up to five.
  const ordered = [...failed.filter((c) => c.severity === "critical"), ...failed.filter((c) => c.severity !== "critical")];
  const shown = ordered.slice(0, 5).map((c) => `${c.name}: ${c.detail}`);
  const more = ordered.length > 5 ? `; +${ordered.length - 5} more (${ordered.slice(5).map((c) => c.name).join(", ")})` : "";
  const alert = ok
    ? null
    : `[${severity.toUpperCase()}] ${failed.length} of ${checks.length} checks failed: ${shown.join("; ")}${more}`;
  return { ok, verdict: ok ? "pass" : "fail", severity, failedChecks, alert, summary };
}

export type VerificationInputs = {
  answer: unknown;
  decimals: unknown;
  updatedAt: unknown;
  nowSeconds: unknown;
  liquidityRate: unknown;
  pegMin: number;
  pegMax: number;
  apyMin: number;
  apyMax: number;
  maxAgeSeconds: number;
  /** Optional extra checks; omitted ones are not reported. */
  ethUsd?: { answer: unknown; decimals: unknown; updatedAt: unknown; maxAgeSeconds: number };
  sequencer?: { answer: unknown; startedAt: unknown; graceSeconds: number };
};

export type VerificationReport = {
  ok: boolean;
  verdict: "pass" | "fail";
  peg: ReturnType<typeof checkPeg>;
  rate: ReturnType<typeof checkSupplyApy>;
  freshness: ReturnType<typeof checkFreshness>;
  ethUsd?: ReturnType<typeof checkUsdFeed>;
  sequencer?: ReturnType<typeof checkSequencer>;
  /** One entry per check, in a fixed order, for easy reading and logging. */
  checks: CheckEntry[];
  /** Plain one-line summary, e.g. "PASS: 5/5 checks passed". */
  summary: string;
  /** "ok", or the worst severity among failed checks. */
  severity: Rollup["severity"];
  failedChecks: string[];
  /** Alert-style line naming what failed, or null when everything passes. */
  alert: string | null;
};

const fmt = (n: number | null | undefined, digits: number) => (n == null ? "n/a" : n.toFixed(digits));

export function buildReport(input: VerificationInputs): VerificationReport {
  const price = scaleAnswer(input.answer, input.decimals);
  const peg = checkPeg(price, { min: input.pegMin, max: input.pegMax });
  const apy = rayToSupplyApy(input.liquidityRate);
  const rate = checkSupplyApy(apy, { min: input.apyMin, max: input.apyMax });
  const freshness = checkFreshness(input.updatedAt, input.nowSeconds, input.maxAgeSeconds);

  const checks: CheckEntry[] = [
    {
      name: "usdc-peg",
      status: peg.status,
      severity: "critical",
      detail: `USDC/USD ${fmt(peg.price, 6)} (deviation ${fmt(peg.deviationBps, 2)} bps, band ${input.pegMin}-${input.pegMax})`,
    },
    {
      name: "usdc-feed-freshness",
      status: freshness.status,
      severity: "warning",
      detail: `USDC/USD feed updated ${freshness.ageSeconds ?? "n/a"}s ago (max ${input.maxAgeSeconds}s)`,
    },
    {
      name: "aave-usdc-supply-apy",
      status: rate.status,
      severity: "warning",
      detail: `Aave V3 USDC supply APY ${fmt(rate.apyPercent, 3)}% (sanity ${input.apyMin * 100}-${input.apyMax * 100}%)`,
    },
  ];

  let ethUsd: VerificationReport["ethUsd"];
  if (input.ethUsd) {
    ethUsd = checkUsdFeed(
      input.ethUsd.answer,
      input.ethUsd.decimals,
      input.ethUsd.updatedAt,
      input.nowSeconds,
      input.ethUsd.maxAgeSeconds,
    );
    checks.push({
      name: "eth-usd-feed",
      status: ethUsd.status,
      severity: "warning",
      detail: `ETH/USD ${fmt(ethUsd.price, 2)}, updated ${ethUsd.freshness.ageSeconds ?? "n/a"}s ago (max ${input.ethUsd.maxAgeSeconds}s)`,
    });
  }

  let sequencer: VerificationReport["sequencer"];
  if (input.sequencer) {
    sequencer = checkSequencer(
      input.sequencer.answer,
      input.sequencer.startedAt,
      input.nowSeconds,
      input.sequencer.graceSeconds,
    );
    const state =
      sequencer.reason === "ok"
        ? `up for ${sequencer.secondsSinceUp}s (grace ${input.sequencer.graceSeconds}s)`
        : sequencer.reason === "grace-period"
          ? `back up only ${sequencer.secondsSinceUp}s ago, still inside the ${input.sequencer.graceSeconds}s grace period`
          : sequencer.reason === "sequencer-down"
            ? "reported DOWN"
            : "returned an invalid round";
    checks.push({ name: "base-sequencer-uptime", status: sequencer.status, severity: "critical", detail: `Base sequencer ${state}` });
  }

  const { ok, verdict, severity, failedChecks, alert, summary } = rollup(checks);
  return { ok, verdict, peg, rate, freshness, ethUsd, sequencer, checks, summary, severity, failedChecks, alert };
}

/** Compact markdown summary: a headline plus one table row per check. */
export function toMarkdown(title: string, checks: CheckEntry[], r: Rollup): string {
  const esc = (t: string) => t.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const head = `**${title}: ${r.verdict.toUpperCase()}** (${r.summary}; severity ${r.severity})`;
  const rows = checks.map((c) => `| ${esc(c.name)} | ${c.status.toUpperCase()} | ${c.severity} | ${esc(c.detail)} |`);
  return [head, "", "| Check | Status | Severity if failed | Detail |", "| --- | --- | --- | --- |", ...rows].join("\n");
}
