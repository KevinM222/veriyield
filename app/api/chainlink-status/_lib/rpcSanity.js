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
export function factsReadLag(facts, nowSeconds) {
  if (!facts || facts.readBlockTimestampSource !== 'block' || typeof facts.readBlockTimestamp !== 'number') return [];
  const lag = nowSeconds - facts.readBlockTimestamp;
  return lag > READ_MAX_LAG_SECONDS ? [`the read block${facts.blockNumber ? ` ${facts.blockNumber}` : ''} is ${lag}s old (max ${READ_MAX_LAG_SECONDS}s)`] : [];
}

/**
 * Mark a profile view as degraded: severity is capped at warning, failing checks become severity "unknown" and
 * unverified, rounds are flagged unverified, and one `rpc-data-sanity` check (warning) says why.
 */
export function degradeView(view, reasons) {
  if (!reasons.length) return view;
  const checks = view.checks.map((c) =>
    c.status !== 'pass' && !c.informational ? { ...c, severity: 'unknown', unverified: true, detail: `[unverified: stale RPC data] ${c.detail}` } : c,
  );
  const sanity = {
    name: 'rpc-data-sanity',
    status: 'fail',
    severity: 'warning',
    detail: `${reasons.join('; ')}. This read is unverified, so its failures are not reported as critical.`,
  };
  return {
    ...view,
    severity: 'warning',
    status: 'degraded',
    degraded: { reasons },
    summary: `DEGRADED: ${reasons[0]}`,
    passed: view.passed,
    total: view.total + 1,
    failedChecks: ['rpc-data-sanity', ...view.failedChecks],
    checks: [sanity, ...checks],
    rounds: view.rounds.map((r) => ({ ...r, unverified: true })),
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
