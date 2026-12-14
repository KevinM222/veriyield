import { describe, expect, it } from 'vitest';
import { MAX_TRUSTED_LAG_SECONDS, FRESHNESS_LAG_MARGIN_SECONDS, UNKNOWN_LAG_PLAUSIBLE_SECONDS, ENDPOINT_MAX_LAG_SECONDS, GET_BLOCK_NUMBER, classifyEndpoints, endpointReasons, probeEndpoints, HEAD_MAX_LAG_SECONDS, READ_MAX_BEHIND_BLOCKS, READ_MAX_LAG_SECONDS, degradeView, factsReadLag, probeChain } from './rpcSanity';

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

describe('degradeView (Security review: never hide a real critical)', () => {
  const base = (checks) => ({ severity: 'critical', summary: 'FAIL', passed: 1, total: checks.length, failedChecks: checks.filter((c) => c.status !== 'pass').map((c) => c.name), rounds: [{ id: 'r' }], checks });
  const fresh = (age, limit = 90_000, name = 'base:usdc-usd:freshness') => ({ name, status: 'fail', severity: 'warning', detail: `Base USDC/USD updated ${age}s ago (max ${limit}s = heartbeat ...)` });
  const price = { name: 'base:usdc-usd:price', status: 'fail', severity: 'critical', detail: 'Base USDC/USD 0.9500 (band 0.98-1.02) OUT OF BAND' };
  const v2stale = { name: 'v2-hook-price-ok', status: 'fail', severity: 'critical', detail: "the hook would return a ZERO deposit limit: stale: 90001s old, the hook's cutoff is 90000s" };
  const v2depeg = { name: 'v2-hook-price-ok', status: 'fail', severity: 'critical', detail: "the hook would return a ZERO deposit limit: answer 95000000 is outside the depeg band 98000000-102000000" };
  const ok = { name: 'ok', status: 'pass', severity: 'critical', detail: 'fine' };

  it('a wall-clock freshness failure the lag could explain is unverified, and the profile is degraded', () => {
    const d = degradeView(base([ok, fresh(90_100)]), ['head is old'], 80);
    expect(d).toMatchObject({ severity: 'warning', status: 'degraded', degraded: { lagSeconds: 80, unverifiedChecks: 1 } });
    expect(d.checks.find((c) => c.name === 'base:usdc-usd:freshness')).toMatchObject({ severity: 'unknown', unverified: true });
    expect(d.summary).toMatch(/^DEGRADED: /);
  });
  it('boundary: excess == lag + margin is unverified; one second more stays as reported', () => {
    const lag = 80;
    const at = degradeView(base([ok, fresh(90_000 + lag + FRESHNESS_LAG_MARGIN_SECONDS)]), ['r'], lag);
    expect(at.checks.find((c) => c.name === 'base:usdc-usd:freshness').unverified).toBe(true);
    const over = degradeView(base([ok, fresh(90_000 + lag + FRESHNESS_LAG_MARGIN_SECONDS + 1)]), ['r'], lag);
    expect(over.checks.find((c) => c.name === 'base:usdc-usd:freshness').unverified).toBeUndefined();
  });
  it('a freshness failure far beyond a small lag stays as reported', () => {
    const d = degradeView(base([ok, fresh(806_787)]), ['r'], 80);
    expect(d.checks.find((c) => c.name === 'base:usdc-usd:freshness').severity).toBe('warning');
    expect(d.degraded.unverifiedChecks).toBe(0);
  });
  it('Security: age 200,000 s, limit 90,000 s, reported lag 760,000 s stays CRITICAL (a lying RPC cannot inflate the lag)', () => {
    const d = degradeView(base([ok, fresh(200_000, 90_000)]), ['head 760000s behind'], 760_000);
    expect(d.severity).toBe('warning'); // the check's own severity, not "unknown"
    const c = d.checks.find((x) => x.name === 'base:usdc-usd:freshness');
    expect(c.severity).toBe('warning');
    expect(c.unverified).toBeUndefined();
    expect(d.degraded.unverifiedChecks).toBe(0);
    expect(d.status).toBeUndefined();
    // the same with a critical-severity freshness check (Sepolia v1 hook-cutoff check)
    const crit = degradeView(base([ok, { name: 'sepolia-usdc-feed-freshness', status: 'fail', severity: 'critical', detail: 'Sepolia USDC/USD feed updated 200000s ago (max 90000s); heartbeat 86400s' }]), ['x'], 760_000);
    expect(crit.severity).toBe('critical');
    expect(crit.checks.find((x) => x.name === 'sepolia-usdc-feed-freshness').unverified).toBeUndefined();
  });
  it('the lag is capped at MAX_TRUSTED_LAG_SECONDS: excess 960 is unverified for any larger lag, 961 is not', () => {
    expect(MAX_TRUSTED_LAG_SECONDS + FRESHNESS_LAG_MARGIN_SECONDS).toBe(960);
    for (const lag of [900, 901, 5000, 760_000]) {
      const at = degradeView(base([ok, fresh(90_000 + 960)]), ['r'], lag);
      expect(at.checks.find((c) => c.name === 'base:usdc-usd:freshness').unverified).toBe(true);
      const over = degradeView(base([ok, fresh(90_000 + 961)]), ['r'], lag);
      expect(over.checks.find((c) => c.name === 'base:usdc-usd:freshness').unverified).toBeUndefined();
    }
    // below the cap the measured lag still decides
    expect(degradeView(base([ok, fresh(90_000 + 500 + 60)]), ['r'], 500).checks.find((c) => c.name === 'base:usdc-usd:freshness').unverified).toBe(true);
    expect(degradeView(base([ok, fresh(90_000 + 500 + 61)]), ['r'], 500).checks.find((c) => c.name === 'base:usdc-usd:freshness').unverified).toBeUndefined();
  });
  it('price and depeg failures stay critical whatever the lag', () => {
    for (const lag of [0, 80, 722_111, null]) {
      for (const c of [price, v2depeg]) {
        const d = degradeView(base([ok, c]), ['r'], lag);
        expect(d.severity).toBe('critical');
        expect(d.checks.find((x) => x.name === c.name).severity).toBe('critical');
        expect(d.checks.find((x) => x.name === c.name).unverified).toBeUndefined();
      }
    }
  });
  it('a v2 stale-feed failure is measured at the read block, so lag never explains it', () => {
    const d = degradeView(base([ok, v2stale]), ['r'], 722_111);
    expect(d.severity).toBe('critical');
    expect(d.checks.find((c) => c.name === 'v2-hook-price-ok').unverified).toBeUndefined();
  });
  it('unknown lag: a small wall-clock excess may be degraded, a large one is kept', () => {
    const small = degradeView(base([ok, fresh(90_000 + UNKNOWN_LAG_PLAUSIBLE_SECONDS + FRESHNESS_LAG_MARGIN_SECONDS)]), ['probe failed'], null);
    expect(small.checks.find((c) => c.name === 'base:usdc-usd:freshness').unverified).toBe(true);
    const large = degradeView(base([ok, fresh(90_000 + UNKNOWN_LAG_PLAUSIBLE_SECONDS + FRESHNESS_LAG_MARGIN_SECONDS + 1)]), ['probe failed'], null);
    expect(large.checks.find((c) => c.name === 'base:usdc-usd:freshness').unverified).toBeUndefined();
  });
  it('a freshness detail that cannot be parsed is never degraded', () => {
    const d = degradeView(base([ok, { name: 'sepolia-usdc-feed-freshness', status: 'fail', severity: 'critical', detail: 'feed read failed' }]), ['r'], 722_111);
    expect(d.severity).toBe('critical');
    expect(d.degraded.unverifiedChecks).toBe(0);
  });
  it('a kept critical beside an unverified freshness failure keeps the profile critical', () => {
    const d = degradeView(base([ok, price, fresh(90_050)]), ['r'], 80);
    expect(d.severity).toBe('critical');
    expect(d.status).toBeUndefined();
    expect(d.degraded.unverifiedChecks).toBe(1);
  });
  it('returns the view unchanged when there is no reason', () => {
    const v = base([ok, price]);
    expect(degradeView(v, [], 5)).toBe(v);
  });
});
