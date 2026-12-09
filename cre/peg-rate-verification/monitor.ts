/**
 * Multi-chain monitor (pure). Turns per-chain readings into named checks, the severity roll-up,
 * a markdown summary, and the legacy top-level fields for the primary chain.
 */
import type { ChainConfig, CrossCheckConfig, FeedConfig, MonitorConfig } from "./config";
import {
  checkFreshness,
  checkPeg,
  checkSequencer,
  checkSupplyApy,
  checkUsdFeed,
  rayToSupplyApy,
  rollup,
  scaleAnswer,
  toMarkdown,
  type CheckEntry,
  type Rollup,
  type VerificationReport,
} from "./report";
import {
  decimalsCall,
  decodeAave,
  decodeFeed,
  decodeSequencer,
  failure,
  latestRoundDataCall,
  reserveDataCall,
  type AaveReading,
  type Call,
  type CallResult,
  type FeedReading,
  type SequencerReading,
} from "./multicall";

export type ChainReadings = {
  feeds: FeedReading[];
  sequencer?: SequencerReading;
  aave?: AaveReading;
};

/** Slug for check names: "USDC/USD" -> "usdc-usd". */
export const pairSlug = (pair: string) => pair.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Calls for one chain, in a fixed order that decodeChain() mirrors. */
export function chainCalls(chain: ChainConfig): Call[] {
  const calls: Call[] = [];
  for (const f of chain.feeds) {
    calls.push(latestRoundDataCall(f.address as `0x${string}`), decimalsCall(f.address as `0x${string}`));
  }
  if (chain.sequencerUptimeFeed) calls.push(latestRoundDataCall(chain.sequencerUptimeFeed as `0x${string}`));
  if (chain.aave) calls.push(reserveDataCall(chain.aave.dataProvider as `0x${string}`, chain.aave.usdc as `0x${string}`));
  return calls;
}

/** Map multicall results back to readings. `results` = null means the whole chain read failed. */
export function decodeChain(chain: ChainConfig, results: CallResult[] | null, error?: string): ChainReadings {
  if (!results) {
    const f = failure(error ?? "chain read failed");
    return {
      feeds: chain.feeds.map(() => f),
      sequencer: chain.sequencerUptimeFeed ? f : undefined,
      aave: chain.aave ? f : undefined,
    };
  }
  let i = 0;
  const feeds = chain.feeds.map(() => {
    const r = decodeFeed(results[i], results[i + 1]);
    i += 2;
    return r;
  });
  const sequencer = chain.sequencerUptimeFeed ? decodeSequencer(results[i++]) : undefined;
  const aave = chain.aave ? decodeAave(results[i++]) : undefined;
  return { feeds, sequencer, aave };
}

const fmtPrice = (p: number | null) =>
  p == null ? "n/a" : p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toFixed(6);

/** Price check: read ok, decimals as documented, positive, inside the sanity band. */
export function feedPriceCheck(chain: ChainConfig, feed: FeedConfig, reading: FeedReading): CheckEntry {
  const name = `${chain.id}:${pairSlug(feed.pair)}:price`;
  const severity = feed.kind === "stablecoin" ? "critical" : "warning";
  const label = `${chain.label} ${feed.pair}`;
  if (!reading.ok) return { name, status: "fail", severity, detail: `${label} read failed: ${reading.error}` };
  if (reading.decimals !== feed.decimals) {
    return { name, status: "fail", severity, detail: `${label} decimals() is ${reading.decimals}, docs say ${feed.decimals}` };
  }
  const price = scaleAnswer(reading.answer, reading.decimals);
  if (price == null || !(price > 0)) {
    return { name, status: "fail", severity, detail: `${label} answer ${reading.answer.toString()} is not a positive price` };
  }
  const inBand = price >= feed.minPrice && price <= feed.maxPrice;
  const bps = feed.kind === "stablecoin" ? `, ${(((price - 1) / 1) * 10_000).toFixed(2)} bps from $1` : "";
  return {
    name,
    status: inBand ? "pass" : "fail",
    severity,
    detail: `${label} ${fmtPrice(price)} (band ${feed.minPrice}-${feed.maxPrice}${bps})${inBand ? "" : " OUT OF BAND"}`,
  };
}

/** Freshness check: updatedAt within heartbeat + margin, not in the future. */
export function feedFreshnessCheck(
  chain: ChainConfig,
  feed: FeedConfig,
  reading: FeedReading,
  nowSeconds: number,
  marginSeconds: number,
): CheckEntry {
  const name = `${chain.id}:${pairSlug(feed.pair)}:freshness`;
  const label = `${chain.label} ${feed.pair}`;
  const maxAge = feed.heartbeatSeconds + marginSeconds;
  if (!reading.ok) return { name, status: "fail", severity: "warning", detail: `${label} read failed: ${reading.error}` };
  const f = checkFreshness(reading.updatedAt, nowSeconds, maxAge);
  const detail =
    f.ageSeconds == null
      ? `${label} updatedAt ${reading.updatedAt.toString()} is invalid or in the future`
      : `${label} updated ${f.ageSeconds}s ago (max ${maxAge}s = heartbeat ${feed.heartbeatSeconds}s + ${marginSeconds}s)`;
  return { name, status: f.status, severity: "warning", detail };
}

export function sequencerCheck(chain: ChainConfig, reading: SequencerReading, nowSeconds: number, graceSeconds: number): CheckEntry {
  const name = `${chain.id}:sequencer`;
  if (!reading.ok) return { name, status: "fail", severity: "critical", detail: `${chain.label} sequencer feed read failed: ${reading.error}` };
  const s = checkSequencer(reading.answer, reading.startedAt, nowSeconds, graceSeconds);
  const state =
    s.reason === "ok"
      ? `up for ${s.secondsSinceUp}s (grace ${graceSeconds}s)`
      : s.reason === "grace-period"
        ? `back up only ${s.secondsSinceUp}s ago, inside the ${graceSeconds}s grace period`
        : s.reason === "sequencer-down"
          ? "reported DOWN"
          : `returned an invalid round (answer ${reading.answer.toString()}, startedAt ${reading.startedAt.toString()})`;
  return { name, status: s.status, severity: "critical", detail: `${chain.label} sequencer ${state}` };
}

export function aaveCheck(chain: ChainConfig, reading: AaveReading, apyMin: number, apyMax: number): CheckEntry {
  const name = `${chain.id}:aave-usdc-apy`;
  if (!reading.ok) return { name, status: "fail", severity: "warning", detail: `${chain.label} Aave V3 USDC read failed: ${reading.error}` };
  const apy = rayToSupplyApy(reading.liquidityRate);
  const r = checkSupplyApy(apy, { min: apyMin, max: apyMax });
  const pct = r.apyPercent == null ? "n/a" : `${r.apyPercent.toFixed(3)}%`;
  return {
    name,
    status: r.status,
    severity: "warning",
    detail: `${chain.label} Aave V3 USDC supply APY ${pct} (sanity ${apyMin * 100}-${apyMax * 100}%)`,
  };
}

export function chainChecks(chain: ChainConfig, readings: ChainReadings, cfg: MonitorConfig, nowSeconds: number): CheckEntry[] {
  const checks: CheckEntry[] = [];
  chain.feeds.forEach((feed, i) => {
    const r = readings.feeds[i] ?? failure("missing reading");
    checks.push(feedPriceCheck(chain, feed, r), feedFreshnessCheck(chain, feed, r, nowSeconds, cfg.stalenessMarginSeconds));
  });
  if (chain.sequencerUptimeFeed) {
    checks.push(sequencerCheck(chain, readings.sequencer ?? failure("missing reading"), nowSeconds, cfg.sequencerGracePeriodSeconds));
  }
  if (chain.aave) checks.push(aaveCheck(chain, readings.aave ?? failure("missing reading"), cfg.apyMin, cfg.apyMax));
  return checks;
}

export type PricePoint = { chain: string; price: number };

/**
 * Cross-chain divergence: the same pair read on several chains should agree. Spread is
 * (max - min) / median in bps. Only prices whose own price AND freshness checks passed are compared,
 * so a broken or stale feed shows up in its own check and does not double-count here.
 */
export function crossChainSpreadCheck(cc: CrossCheckConfig, points: PricePoint[]): CheckEntry {
  const name = `cross:${pairSlug(cc.pair)}:spread`;
  const minChains = cc.minChains ?? 2;
  const valid = points.filter((p) => Number.isFinite(p.price) && p.price > 0);
  if (valid.length < minChains) {
    return {
      name,
      status: "fail",
      severity: "warning",
      detail: `${cc.pair} cross-chain check needs ${minChains} healthy readings, got ${valid.length}`,
    };
  }
  const sorted = [...valid].sort((a, b) => a.price - b.price);
  const lo = sorted[0]!;
  const hi = sorted[sorted.length - 1]!;
  const mid = sorted.length % 2 === 1
    ? sorted[(sorted.length - 1) / 2]!.price
    : (sorted[sorted.length / 2 - 1]!.price + sorted[sorted.length / 2]!.price) / 2;
  const spreadBps = ((hi.price - lo.price) / mid) * 10_000;
  const critical = cc.criticalSpreadBps !== undefined && spreadBps > cc.criticalSpreadBps;
  const failed = spreadBps > cc.warnSpreadBps;
  const limits = `warn > ${cc.warnSpreadBps} bps${cc.criticalSpreadBps !== undefined ? `, critical > ${cc.criticalSpreadBps} bps` : ""}`;
  return {
    name,
    status: failed ? "fail" : "pass",
    severity: critical ? "critical" : "warning",
    detail: `${cc.pair} spread ${spreadBps.toFixed(2)} bps across ${valid.length} chains (low ${lo.chain} ${lo.price}, high ${hi.chain} ${hi.price}; ${limits})`,
  };
}

/** Prices for one pair from every chain whose price and freshness checks passed. */
export function pricePointsFor(cfg: MonitorConfig, readingsByChain: ChainReadings[], pair: string, passed: Set<string>): PricePoint[] {
  const points: PricePoint[] = [];
  cfg.chains.forEach((chain, i) => {
    const fi = chain.feeds.findIndex((f) => f.pair === pair);
    if (fi < 0) return;
    const slug = pairSlug(pair);
    // Only fresh, in-band readings: a stale or broken feed already fails its own check.
    if (!passed.has(`${chain.id}:${slug}:price`) || !passed.has(`${chain.id}:${slug}:freshness`)) return;
    const r = readingsByChain[i]?.feeds[fi];
    if (!r || !r.ok) return;
    const price = scaleAnswer(r.answer, r.decimals);
    if (price != null) points.push({ chain: chain.id, price });
  });
  return points;
}

export type ChainSummary = { id: string; label: string; chainId: number; passed: number; total: number; severity: Rollup["severity"] };

export type MonitorReport = VerificationReport & {
  /** Per-chain pass counts and worst severity. */
  chains: ChainSummary[];
  /** Compact markdown table of every check. */
  markdown: string;
};

/**
 * Build the whole report. Legacy top-level fields (peg/rate/freshness/ethUsd/sequencer) come
 * from the primary chain so older consumers keep working; when a reading failed they show "fail".
 */
export function buildMonitorReport(
  cfg: MonitorConfig,
  readingsByChain: ChainReadings[],
  nowSeconds: number,
  /** Replaces a computed cross-chain check by name. Used only by the live harness's aligned re-check; the CRE workflow never sets it. */
  crossOverrides?: Record<string, CheckEntry>,
): MonitorReport {
  const checks: CheckEntry[] = [];
  const chains: ChainSummary[] = [];
  cfg.chains.forEach((chain, i) => {
    const cc = chainChecks(chain, readingsByChain[i] ?? decodeChain(chain, null, "missing chain readings"), cfg, nowSeconds);
    const r = rollup(cc);
    chains.push({
      id: chain.id,
      label: chain.label,
      chainId: chain.chainId,
      passed: cc.filter((c) => c.status === "pass").length,
      total: cc.length,
      severity: r.severity,
    });
    checks.push(...cc);
  });

  // Cross-chain checks run after every chain so they can compare the healthy readings.
  const passed = new Set(checks.filter((c) => c.status === "pass").map((c) => c.name));
  for (const cc of cfg.crossChecks ?? []) {
    const computed = crossChainSpreadCheck(cc, pricePointsFor(cfg, readingsByChain, cc.pair, passed));
    checks.push(crossOverrides?.[computed.name] ?? computed);
  }

  const top = rollup(checks);

  // Legacy fields from the primary chain.
  const pi = cfg.chains.findIndex((c) => c.id === cfg.primaryChain);
  const pc = cfg.chains[pi];
  const pr = readingsByChain[pi];
  const usdcIdx = pc ? pc.feeds.findIndex((f) => f.pair === "USDC/USD") : -1;
  const ethIdx = pc ? pc.feeds.findIndex((f) => f.pair === "ETH/USD") : -1;
  const usdc = pr && usdcIdx >= 0 ? pr.feeds[usdcIdx] : undefined;
  const eth = pr && ethIdx >= 0 ? pr.feeds[ethIdx] : undefined;
  const usdcFeed = pc && usdcIdx >= 0 ? pc.feeds[usdcIdx] : undefined;
  const ethFeed = pc && ethIdx >= 0 ? pc.feeds[ethIdx] : undefined;

  const usdcPrice = usdc?.ok ? scaleAnswer(usdc.answer, usdc.decimals) : null;
  const peg = checkPeg(usdcPrice, { min: usdcFeed?.minPrice ?? 0.98, max: usdcFeed?.maxPrice ?? 1.02 });
  const rate = checkSupplyApy(pr?.aave?.ok ? rayToSupplyApy(pr.aave.liquidityRate) : null, { min: cfg.apyMin, max: cfg.apyMax });
  const freshness = checkFreshness(
    usdc?.ok ? usdc.updatedAt : null,
    nowSeconds,
    (usdcFeed?.heartbeatSeconds ?? 0) + cfg.stalenessMarginSeconds,
  );
  const ethUsd =
    eth && ethFeed
      ? checkUsdFeed(
          eth.ok ? eth.answer : null,
          eth.ok ? eth.decimals : null,
          eth.ok ? eth.updatedAt : null,
          nowSeconds,
          ethFeed.heartbeatSeconds + cfg.stalenessMarginSeconds,
        )
      : undefined;
  const sequencer =
    pr?.sequencer !== undefined
      ? pr.sequencer.ok
        ? checkSequencer(pr.sequencer.answer, pr.sequencer.startedAt, nowSeconds, cfg.sequencerGracePeriodSeconds)
        : checkSequencer(null, null, nowSeconds, cfg.sequencerGracePeriodSeconds)
      : undefined;

  return {
    ...top,
    peg,
    rate,
    freshness,
    ethUsd,
    sequencer,
    checks,
    chains,
    markdown: toMarkdown("VeriYield Chainlink monitor", checks, top),
  };
}
