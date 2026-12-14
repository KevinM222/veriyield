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
