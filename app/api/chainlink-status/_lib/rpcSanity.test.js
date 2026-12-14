import { describe, expect, it } from 'vitest';
import { ENDPOINT_MAX_LAG_SECONDS, GET_BLOCK_NUMBER, classifyEndpoints, endpointReasons, probeEndpoints, HEAD_MAX_LAG_SECONDS, READ_MAX_BEHIND_BLOCKS, READ_MAX_LAG_SECONDS, degradeView, factsReadLag, probeChain } from './rpcSanity';

const NOW = 1_797_283_614;
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const t = ({ head = 71_800_000n, headTs = NOW, read = head, fail } = {}) => {
  const seen = [];
  return {
    seen,
    async blockHeader(chain, tag) { seen.push({ m: 'head', chain, tag }); if (fail) throw new Error(fail); return { number: head, timestamp: headTs }; },
    async evmCall(chain, to, data, block) { seen.push({ m: 'call', chain, to, data, block }); return word(read); },
  };
};

describe('probeChain', () => {
  it('reads the head and Multicall3.getBlockNumber() at latest, and passes when both are current', async () => {
    const tr = t();
    const p = await probeChain(tr, 'base', '0xca11bde05977b3631167028862be2a173976ca11', NOW);
    expect(p).toMatchObject({ status: 'ok', headLagSeconds: 0, readBlocksBehind: 0, reasons: [] });
    expect(tr.seen).toEqual([
      { m: 'head', chain: 'base', tag: 'latest' },
      { m: 'call', chain: 'base', to: '0xca11bde05977b3631167028862be2a173976ca11', data: GET_BLOCK_NUMBER, block: 'latest' },
    ]);
  });
  it('degrades when the RPC head lags the wall clock', async () => {
    const p = await probeChain(t({ headTs: NOW - HEAD_MAX_LAG_SECONDS - 1 }), 'base', '0x0', NOW);
    expect(p.status).toBe('degraded');
    expect(p.reasons[0]).toContain('behind the wall clock');
    expect((await probeChain(t({ headTs: NOW - HEAD_MAX_LAG_SECONDS }), 'base', '0x0', NOW)).status).toBe('ok');
  });
  it('degrades when the eth_call read is far behind the head (the 8-9 day cached answer)', async () => {
    const p = await probeChain(t({ head: 71_800_000n, read: 68_198_174n }), 'sep', '0x0', NOW);
    expect(p).toMatchObject({ status: 'degraded', readBlock: '68198174', readBlocksBehind: 3_601_826 });
    expect((await probeChain(t({ head: 1000n, read: 1000n - BigInt(READ_MAX_BEHIND_BLOCKS) }), 'sep', '0x0', NOW)).status).toBe('ok');
  });
  it('degrades when the probe cannot run, and skips a transport that has no head read', async () => {
    expect((await probeChain(t({ fail: 'HTTP 503' }), 'base', '0x0', NOW)).status).toBe('degraded');
    expect(await probeChain({ evmCall: async () => '0x' }, 'base', '0x0', NOW)).toEqual({ chainName: 'base', status: 'skipped', reasons: [] });
  });
});

describe('factsReadLag', () => {
  it('flags a read block older than the limit only when the block time came from the block itself', () => {
    expect(factsReadLag({ readBlockTimestampSource: 'block', readBlockTimestamp: NOW - READ_MAX_LAG_SECONDS - 1, blockNumber: '5' }, NOW)[0]).toContain('block 5');
    expect(factsReadLag({ readBlockTimestampSource: 'block', readBlockTimestamp: NOW - 10 }, NOW)).toEqual([]);
    expect(factsReadLag({ readBlockTimestampSource: 'wall-clock', readBlockTimestamp: 0 }, NOW)).toEqual([]);
    expect(factsReadLag(null, NOW)).toEqual([]);
  });
});

describe('degradeView', () => {
  const view = { severity: 'critical', summary: 'FAIL', passed: 1, total: 2, failedChecks: ['feed'], rounds: [{ id: 'r' }], checks: [
    { name: 'ok', status: 'pass', severity: 'critical', detail: 'fine' },
    { name: 'feed', status: 'fail', severity: 'critical', detail: 'feed 806787s old' },
    { name: 'info', status: 'fail', severity: 'warning', detail: 'x', informational: true },
  ] };
  it('caps severity at warning, marks failures unverified/unknown, and adds one rpc-data-sanity warning', () => {
    const d = degradeView(view, ['head is old']);
    expect(d).toMatchObject({ severity: 'warning', status: 'degraded', total: 3, passed: 1, degraded: { reasons: ['head is old'] } });
    expect(d.checks[0]).toMatchObject({ name: 'rpc-data-sanity', status: 'fail', severity: 'warning' });
    expect(d.checks.find((c) => c.name === 'feed')).toMatchObject({ severity: 'unknown', unverified: true });
    expect(d.checks.find((c) => c.name === 'ok').severity).toBe('critical');
    expect(d.checks.find((c) => c.name === 'info').unverified).toBeUndefined();
    expect(d.checks.some((c) => c.status === 'fail' && c.severity === 'critical')).toBe(false);
    expect(d.rounds[0].unverified).toBe(true);
  });
  it('returns the view unchanged when there is no reason', () => {
    expect(degradeView(view, [])).toBe(view);
  });
});

describe('cross-RPC endpoint check', () => {
  const h = (endpoint, number, timestamp) => ({ endpoint, number: BigInt(number), timestamp });
  it('marks an endpoint that lags the freshest one by more than the limit, and names it', () => {
    const c = classifyEndpoints([h('a.example', 1000, NOW), h('b.example', 900, NOW - 200), h('c.example', 999, NOW - 2)], 'b.example');
    expect(c).toMatchObject({ status: 'degraded', compared: true, referenceEndpoint: 'a.example', laggingEndpoints: ['b.example'], usedEndpointLagging: true });
    expect(c.endpoints.find((e) => e.endpoint === 'b.example')).toMatchObject({ status: 'lagging', lagSeconds: 200, blocksBehind: 100, used: true });
    expect(c.endpoints.find((e) => e.endpoint === 'c.example')).toMatchObject({ status: 'ok', lagSeconds: 2, blocksBehind: 1 });
    expect(endpointReasons('base', c)[0]).toMatch(/b\.example\) is 200s \/ 100 blocks behind a\.example/);
  });
  it('normal skew is fine, and the limit is exclusive', () => {
    expect(classifyEndpoints([h('a', 1000, NOW), h('b', 989, NOW - 22)]).status).toBe('ok');
    expect(classifyEndpoints([h('a', 1000, NOW), h('b', 970, NOW - ENDPOINT_MAX_LAG_SECONDS)]).status).toBe('ok');
    expect(classifyEndpoints([h('a', 1000, NOW), h('b', 969, NOW - ENDPOINT_MAX_LAG_SECONDS - 1)]).status).toBe('degraded');
  });
  it('a lagging endpoint that did not serve the reads is reported in dataQuality but does not degrade the profile', () => {
    const c = classifyEndpoints([h('a', 1000, NOW), h('b', 100, NOW - 1800)], 'a');
    expect(c.laggingEndpoints).toEqual(['b']);
    expect(c.usedEndpointLagging).toBe(false);
    expect(endpointReasons('base', c)).toEqual([]);
  });
  it('an unreachable endpoint is not a lag, and one answering endpoint has nothing to compare against', () => {
    const c = classifyEndpoints([h('a', 1000, NOW), { endpoint: 'b', error: 'HTTP 503' }]);
    expect(c).toMatchObject({ status: 'ok', compared: false, laggingEndpoints: [] });
    expect(c.endpoints[1]).toMatchObject({ status: 'unreachable', detail: 'HTTP 503' });
  });
  it('probeEndpoints skips a transport without endpointHeads and survives one that throws', async () => {
    expect((await probeEndpoints({}, 'base', null)).status).toBe('skipped');
    const p = await probeEndpoints({ endpointHeads: async () => { throw new Error('boom'); } }, 'base', null);
    expect(p).toMatchObject({ status: 'skipped', usedEndpointLagging: false, error: 'boom' });
  });
});
