// Head-block sanity check for /api/chainlink-status (VeriYield Security finding, 14 Dec 2026).
// The route once served 8-9 day old eth_call answers (Next.js Data Cache on POST fetches) and turned them into a
// false CRITICAL. This check reads, per chain and at `latest`:
//   1. the RPC head block header (eth_getBlockByNumber), and
//   2. Multicall3.getBlockNumber() through eth_call, the same path the checks use.
// If the head lags the wall clock, or the eth_call read is far behind the head, the chain's data is stale: the profiles
// on it are reported as "degraded" (unverified), never CRITICAL. Read-only; nothing is signed or sent.

export const HEAD_MAX_LAG_SECONDS = 120; // Base and Base Sepolia make a block every 2 s
export const READ_MAX_BEHIND_BLOCKS = 150; // about 5 minutes of Base blocks
export const READ_MAX_LAG_SECONDS = 300; // same limit as the existing read-lag checks
export const GET_BLOCK_NUMBER = '0x42cbb15c'; // Multicall3 getBlockNumber()

const errText = (e) => String((e && e.message) || e).slice(0, 160);

/**
 * Probe one chain. `transport` is the raw (unrecorded) transport. Test transports without `blockHeader` are skipped,
 * so the check never changes results it cannot measure.
 */
export async function probeChain(transport, chainName, multicall3, nowSeconds) {
  if (!transport || typeof transport.blockHeader !== 'function') return { chainName, status: 'skipped', reasons: [] };
  try {
    const [head, readHex] = await Promise.all([transport.blockHeader(chainName, 'latest'), transport.evmCall(chainName, multicall3, GET_BLOCK_NUMBER, 'latest')]);
    const readBlock = BigInt(readHex);
    const headLagSeconds = nowSeconds - head.timestamp;
    const readBlocksBehind = Number(head.number - readBlock);
    const reasons = [];
    if (headLagSeconds > HEAD_MAX_LAG_SECONDS) reasons.push(`RPC head block ${head.number} on ${chainName} is ${headLagSeconds}s behind the wall clock (max ${HEAD_MAX_LAG_SECONDS}s)`);
    if (readBlocksBehind > READ_MAX_BEHIND_BLOCKS) reasons.push(`eth_call on ${chainName} read block ${readBlock}, ${readBlocksBehind} blocks behind head ${head.number} (max ${READ_MAX_BEHIND_BLOCKS})`);
    return { chainName, status: reasons.length ? 'degraded' : 'ok', headBlock: String(head.number), headLagSeconds, readBlock: String(readBlock), readBlocksBehind, reasons };
  } catch (e) {
    return { chainName, status: 'degraded', reasons: [`could not confirm the RPC head on ${chainName}: ${errText(e)}`] };
  }
}

/** A profile whose own read reports its block time (v2: Multicall3 getCurrentBlockTimestamp in the same call). */
export function factsReadLagSeconds(facts, nowSeconds) {
  if (!facts || facts.readBlockTimestampSource !== 'block' || typeof facts.readBlockTimestamp !== 'number') return null;
  return nowSeconds - facts.readBlockTimestamp;
}

export function factsReadLag(facts, nowSeconds) {
  if (!facts || facts.readBlockTimestampSource !== 'block' || typeof facts.readBlockTimestamp !== 'number') return [];
  const lag = nowSeconds - facts.readBlockTimestamp;
  return lag > READ_MAX_LAG_SECONDS ? [`the read block${facts.blockNumber ? ` ${facts.blockNumber}` : ''} is ${lag}s old (max ${READ_MAX_LAG_SECONDS}s)`] : [];
}

// ---- Which failures may be marked unverified (Security review of PR #131, 14 Dec 2026) --------------------
// A lagging or unconfirmed RPC read must never hide a real CRITICAL. Rules:
//  - Price, depeg and every other non-freshness check keep their own severity, whatever the lag.
//  - A freshness check measured against the wall clock (Base / Sepolia v1 "updated Ns ago") can be inflated by a read
//    that is L seconds old (age_reported <= true age + L). It is unverified only if the excess over its limit could be
//    explained by that lag: (age - limit) <= L + margin. Otherwise it stays as reported.
//  - A freshness check measured against the read block's own time (v2 hook) cannot be inflated by lag: a stale verdict
//    there was stale at that block and is still stale now. Never degraded.
//  - Lag unknown (the sanity call failed): a wall-clock freshness failure is degraded only if its excess is within
//    UNKNOWN_LAG_PLAUSIBLE_SECONDS + margin. Anything older is kept as reported.
//  - Lag known: it is capped at MAX_TRUSTED_LAG_SECONDS (900 s), because it is reported by the RPC being judged.
// Margin 60 s = the cross-RPC endpoint lag limit: it covers block-time granularity (2 s), the time between the head
// probe and the checks within one run, and small clock skew, and it is far below every freshness limit (>= 4800 s).
export const FRESHNESS_LAG_MARGIN_SECONDS = 60;
// Unknown lag: 900 s (15 min) is 3x the 300 s read-lag limit and 7.5x the 120 s head-lag limit, so any lag those checks
// would have caught is covered; a freshness excess beyond it is kept as reported.
export const UNKNOWN_LAG_PLAUSIBLE_SECONDS = 900;
// The measured lag comes from the very RPC that may be broken: a lying endpoint can report an old head timestamp and
// inflate it. So the lag used in the degrade decision is capped at the same 900 s as the unknown-lag case, which makes
// the largest explainable freshness excess 900 + 60 = 960 s whatever the RPC claims. A real lag beyond 15 minutes is
// still reported in dataQuality / the rpc-data-sanity warning, but it can no longer turn a stale feed into "unverified".
export const MAX_TRUSTED_LAG_SECONDS = UNKNOWN_LAG_PLAUSIBLE_SECONDS;

const RANK = { ok: 0, unknown: 1, warning: 1, critical: 2 };

/** 'block' = age measured against the read block time; 'wall' = against the wall clock; null = not a freshness check. */
export function freshnessBasis(check) {
  const n = String(check.name ?? '');
  const d = String(check.detail ?? '');
  if (n === 'v2-hook-price-ok') return /: stale: \d+s old/.test(d) ? 'block' : null; // otherwise a price/depeg/format failure
  if (n === 'v2-hook-feed-late') return 'block';
  if (/freshness$/.test(n) || /(^|-)read-lag$/.test(n)) return 'wall';
  return null;
}

/** { age, limit } parsed from a freshness detail, or null when it cannot be read (then the check is never degraded). */
export function parseFreshness(check) {
  const d = String(check.detail ?? '');
  const m = /updated (\d+)s ago \(max (\d+)s/.exec(d) ?? /last reported (\d+)s ago \(max (\d+)s/.exec(d) ?? /(\d+)s old \(max (\d+)s\)/.exec(d);
  if (m) return { age: Number(m[1]), limit: Number(m[2]) };
  return null;
}

/** True when this failing check is a wall-clock freshness failure that the measured (or unknown) lag could explain. */
export function lagCanExplain(check, lagSeconds) {
  if (freshnessBasis(check) !== 'wall') return false;
  const f = parseFreshness(check);
  if (!f) return false;
  const excess = f.age - f.limit;
  const lag = lagSeconds == null ? UNKNOWN_LAG_PLAUSIBLE_SECONDS : Math.min(Math.max(0, lagSeconds), MAX_TRUSTED_LAG_SECONDS);
  return excess <= lag + FRESHNESS_LAG_MARGIN_SECONDS;
}

/**
 * Apply the sanity result to a profile view.
 * reasons: why the read may be stale. lagSeconds: measured lag in seconds, or null when unknown.
 * Adds one rpc-data-sanity warning when there are reasons. Only freshness failures the lag could explain become
 * severity "unknown" / unverified; everything else keeps its severity. The profile is "degraded" only when no
 * failure keeps a critical or warning severity of its own.
 */
export function degradeView(view, reasons, lagSeconds = null) {
  if (!reasons.length) return view;
  let unverifiedCount = 0;
  const checks = view.checks.map((c) => {
    if (c.status === 'pass' || c.informational || !lagCanExplain(c, lagSeconds)) return c;
    unverifiedCount++;
    return { ...c, severity: 'unknown', unverified: true, detail: `[unverified: RPC read may be stale] ${c.detail}` };
  });
  const kept = checks.filter((c) => c.status !== 'pass' && !c.informational && !c.unverified);
  const keptSeverity = kept.reduce((w, c) => (RANK[c.severity] > RANK[w] ? c.severity : w), 'ok');
  const sanity = {
    name: 'rpc-data-sanity',
    status: 'fail',
    severity: 'warning',
    detail: `${reasons.join('; ')}. Measured lag: ${lagSeconds == null ? 'unknown' : `${lagSeconds}s`}. Only freshness failures this lag could explain are marked unverified; price, depeg and other failures keep their severity.`,
  };
  const failed = checks.filter((c) => c.status !== 'pass' && !c.informational);
  const severity = RANK[keptSeverity] >= RANK.warning ? keptSeverity : 'warning';
  const degraded = keptSeverity === 'ok';
  const counted = checks.filter((c) => !c.informational);
  return {
    ...view,
    severity,
    ...(degraded ? { status: 'degraded' } : {}),
    degraded: { reasons, lagSeconds, unverifiedChecks: unverifiedCount },
    summary: degraded ? `DEGRADED: ${reasons[0]}` : view.summary,
    passed: counted.filter((c) => c.status === 'pass').length,
    total: counted.length + 1,
    failedChecks: ['rpc-data-sanity', ...failed.map((c) => c.name)],
    checks: [sanity, ...checks],
    rounds: view.rounds,
  };
}

// ---- Cross-RPC check (VeriYield Security ask, 14 Dec 2026) ----------------------------------------------------------
// Only the endpoints already listed for the chain in live.rpcs.json are asked (no new endpoints). If one endpoint's latest
// block is older than the freshest endpoint's by more than ENDPOINT_MAX_LAG_SECONDS, it is "lagging". Threshold: Base and
// Base Sepolia make a block every 2 s and, measured 14 Dec 2026 across the configured endpoints, the latest heads differed
// by 0-2 s (up to ~11 blocks). 60 s (30 blocks) is 15x that normal skew, so it does not flap, and 5x below the 300 s limit
// of the read-lag checks, so a stale endpoint is caught before it can produce a stale read. Timestamps are used so the same
// rule works on any chain. It needs at least two endpoints answering, otherwise there is nothing to compare against.
export const ENDPOINT_MAX_LAG_SECONDS = 60;

/** Classify the per-endpoint heads. Pure. `used` is the host that served the checks' reads, if known. */
export function classifyEndpoints(heads, used = null) {
  const ok = heads.filter((h) => h.error == null && h.timestamp != null);
  const best = ok.reduce((b, h) => (b == null || h.timestamp > b.timestamp ? h : b), null);
  const endpoints = heads.map((h) => {
    if (h.error != null || h.timestamp == null) return { endpoint: h.endpoint, status: 'unreachable', detail: h.error ?? 'no block', used: h.endpoint === used };
    const lagSeconds = best.timestamp - h.timestamp;
    const lagging = ok.length >= 2 && lagSeconds > ENDPOINT_MAX_LAG_SECONDS;
    return {
      endpoint: h.endpoint,
      status: lagging ? 'lagging' : 'ok',
      headBlock: String(h.number),
      lagSeconds,
      blocksBehind: Number(best.number - h.number),
      used: h.endpoint === used,
    };
  });
  const lagging = endpoints.filter((e) => e.status === 'lagging');
  return {
    status: lagging.length ? 'degraded' : 'ok',
    compared: ok.length >= 2,
    maxLagSeconds: ENDPOINT_MAX_LAG_SECONDS,
    referenceEndpoint: best ? best.endpoint : null,
    endpoints,
    laggingEndpoints: lagging.map((e) => e.endpoint),
    // A profile is only degraded when the lagging endpoint is the one its reads actually used.
    usedEndpointLagging: lagging.some((e) => e.used),
  };
}

export async function probeEndpoints(transport, chainName, used) {
  if (!transport || typeof transport.endpointHeads !== 'function') return { status: 'skipped', compared: false, endpoints: [], laggingEndpoints: [], usedEndpointLagging: false };
  try {
    return classifyEndpoints(await transport.endpointHeads(chainName), used);
  } catch (e) {
    return { status: 'skipped', compared: false, endpoints: [], laggingEndpoints: [], usedEndpointLagging: false, error: errText(e) };
  }
}

export function endpointReasons(chainName, p) {
  if (!p.usedEndpointLagging) return [];
  const e = p.endpoints.find((x) => x.status === 'lagging' && x.used);
  return [`the RPC endpoint that served the reads on ${chainName} (${e.endpoint}) is ${e.lagSeconds}s / ${e.blocksBehind} blocks behind ${p.referenceEndpoint} (max ${p.maxLagSeconds}s)`];
}
