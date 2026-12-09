import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSimulationRecord, targetEntry, SIM_TARGETS } from '../../../../cre/scripts/lib/simRecord.mjs';
import { SIM_MAX_BYTES, SIM_STALE_SECONDS, SIM_TTL_MS, SIM_URL, getCreSimulation, resetCreSimulationCache } from './simulation';
import { collectStatus } from './status';
import { fakeChain } from '../../../../cre/peg-rate-verification/fakeChain';
import { FIXTURE_NOW } from '../../../../cre/peg-rate-verification/fixtures.sepolia';
import { readFileSync } from 'node:fs';

const logs = new URL('../../../../cre/peg-rate-verification/fixtures/sim-logs/', import.meta.url);
const sepoliaLog = readFileSync(new URL('sepolia-settings.txt', logs), 'utf8');
const mainnetLog = readFileSync(new URL('simulation-settings.txt', logs), 'utf8');
const AT = Date.parse('2026-12-09T06:00:00Z');

const record = (over = {}) => ({
  ...buildSimulationRecord({
    entries: [targetEntry(SIM_TARGETS[0], sepoliaLog), targetEntry(SIM_TARGETS[1], mainnetLog)],
    cliVersion: 'v1.42.0',
    now: new Date(AT),
    source: { runner: 'github-actions', runUrl: 'https://github.com/KevinM222/veriyield/actions/runs/42' },
  }),
  ...over,
});
const ok = (body) => ({ ok: true, status: 200, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const clock = (ms) => ({ now: () => ms });

beforeEach(() => resetCreSimulationCache());
afterEach(() => resetCreSimulationCache());

describe('getCreSimulation', () => {
  it('reads the published record from the public data branch and labels it as a CRE simulation, not a DON run', async () => {
    const fetchImpl = vi.fn(async () => ok(record()));
    const sim = await getCreSimulation({ fetchImpl, ...clock(AT + 60_000) });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(SIM_URL);
    expect(SIM_URL).toBe('https://raw.githubusercontent.com/KevinM222/veriyield/cre-sim-data/latest.json');
    expect(sim).toMatchObject({
      label: 'CRE simulation',
      mode: 'cre-workflow-simulate',
      creDonRun: false,
      broadcast: false,
      at: new Date(AT).toISOString(),
      ageSeconds: 60,
      stale: false,
      cliVersion: 'v1.42.0',
      runUrl: 'https://github.com/KevinM222/veriyield/actions/runs/42',
      severity: 'warning',
      passed: 64,
      total: 65,
      targetsRan: 2,
      targetsTotal: 2,
    });
    expect(sim.notice).toContain('not a CRE DON run');
    expect(sim.targets.map((t) => [t.target, t.passed, t.total, t.reads])).toEqual([
      ['sepolia-settings', 25, 26, 3],
      ['simulation-settings', 39, 39, 6],
    ]);
    expect(sim.targets[0].failedChecks).toEqual(['reporter-freshness']);
    expect(() => JSON.stringify(sim)).not.toThrow();
  });

  it('does not pass through anything beyond the validated fields', async () => {
    const fetchImpl = async () => ok(record({ secret: 'x', extra: { a: 1 } }));
    const sim = await getCreSimulation({ fetchImpl, ...clock(AT) });
    expect(JSON.stringify(sim)).not.toContain('secret');
    expect(sim.extra).toBeUndefined();
    expect(sim.targets[0].checks).toBeUndefined();
  });

  it('marks a result stale after the schedule has clearly been missed, but still shows it', async () => {
    const sim = await getCreSimulation({ fetchImpl: async () => ok(record()), ...clock(AT + (SIM_STALE_SECONDS + 5) * 1000) });
    expect(sim.stale).toBe(true);
    expect(sim.ageSeconds).toBe(SIM_STALE_SECONDS + 5);
  });

  it.each([
    ['claims a DON run', { creDonRun: true }],
    ['claims a broadcast', { broadcast: true }],
    ['has another mode', { mode: 'cre-don-run' }],
    ['has no targets', { targets: [] }],
  ])('returns null for a record that %s', async (_n, over) => {
    expect(await getCreSimulation({ fetchImpl: async () => ok(record(over)), ...clock(AT) })).toBeNull();
  });

  it('returns null when nothing is published yet, the host errors, or the body is not usable', async () => {
    for (const fetchImpl of [
      async () => ({ ok: false, status: 404, text: async () => '404: Not Found' }),
      async () => ok('{not json'),
      async () => ok('x'.repeat(SIM_MAX_BYTES + 1)),
      async () => {
        throw new Error('network down');
      },
    ]) {
      resetCreSimulationCache();
      expect(await getCreSimulation({ fetchImpl, ...clock(AT) })).toBeNull();
    }
  });

  it('gives up after its own timeout instead of holding the status route', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = (_url, { signal }) => new Promise((_res, rej) => signal.addEventListener('abort', () => rej(new Error('aborted'))));
      const p = getCreSimulation({ fetchImpl, ...clock(AT) });
      await vi.advanceTimersByTimeAsync(4500);
      expect(await p).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('caches for a few minutes (one fetch), shares an in-flight fetch, and retries sooner after a miss', async () => {
    let t = AT;
    const fetchImpl = vi.fn(async () => ok(record()));
    const opts = { fetchImpl, now: () => t };
    await Promise.all([getCreSimulation(opts), getCreSimulation(opts)]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t += SIM_TTL_MS - 1000;
    const again = await getCreSimulation(opts);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(again.ageSeconds).toBe(SIM_TTL_MS / 1000 - 1); // age keeps counting while cached
    t += 2000;
    await getCreSimulation(opts);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    resetCreSimulationCache();
    const miss = vi.fn(async () => ({ ok: false, status: 404, text: async () => '' }));
    t = AT;
    await getCreSimulation({ fetchImpl: miss, now: () => t });
    t += 30_000;
    await getCreSimulation({ fetchImpl: miss, now: () => t });
    expect(miss).toHaveBeenCalledTimes(1);
    t += 40_000;
    await getCreSimulation({ fetchImpl: miss, now: () => t });
    expect(miss).toHaveBeenCalledTimes(2);
  });
});

describe('GET /api/chainlink-status (additive creSimulation key)', () => {
  const NOW = FIXTURE_NOW;

  it('keeps every existing key unchanged and adds creSimulation beside them', async () => {
    const base = await collectStatus({ transport: fakeChain({ now: NOW }).transport, nowSeconds: NOW });
    vi.resetModules();
    vi.doMock('./status', async (orig) => ({ ...(await orig()), collectStatus: async () => base }));
    globalThis.__veriyieldChainlinkStatus = undefined;
    const fetchMock = vi.fn(async () => ok(record({ at: new Date(Date.now() - 600_000).toISOString() })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { GET } = await import('../route');
      const res = await GET(new Request('https://veriyield.test/api/chainlink-status'));
      expect(res.status).toBe(200);
      const body = await res.json();
      const { creSimulation, ...rest } = body;
      expect(rest).toEqual(JSON.parse(JSON.stringify(base)));
      expect(body.runner.creDonRun).toBe(false);
      expect(creSimulation).toMatchObject({ label: 'CRE simulation', creDonRun: false, broadcast: false, passed: 64, total: 65 });
    } finally {
      vi.unstubAllGlobals();
      vi.doUnmock('./status');
      vi.resetModules();
    }
  });

  it('answers with creSimulation: null, and the live status intact, when no simulation is published', async () => {
    const base = await collectStatus({ transport: fakeChain({ now: NOW }).transport, nowSeconds: NOW });
    vi.resetModules();
    vi.doMock('./status', async (orig) => ({ ...(await orig()), collectStatus: async () => base }));
    globalThis.__veriyieldChainlinkStatus = undefined;
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, text: async () => 'Not Found' }));
    try {
      const { GET } = await import('../route');
      const res = await GET(new Request('https://veriyield.test/api/chainlink-status'));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.creSimulation).toBeNull();
      expect(body.ok).toBe(true);
      expect(body.passed).toBe(base.passed);
    } finally {
      vi.unstubAllGlobals();
      vi.doUnmock('./status');
      vi.resetModules();
    }
  });
});

describe('creSimulation.records (Base Sepolia v2 vault, additive)', () => {
  const v2Log = readFileSync(new URL('sepolia-v2-settings.txt', logs), 'utf8');
  const v2Record = async () => {
    const { v2TargetEntry, SIM_V2_TARGETS } = await import('../../../../cre/scripts/lib/simRecord.mjs');
    return record({ records: { 'sepolia-v2-settings': v2TargetEntry(SIM_V2_TARGETS[0], v2Log) } });
  };

  it('exposes the v2 record under creSimulation.records and leaves every v1 field as before', async () => {
    const plain = await getCreSimulation({ fetchImpl: async () => ok(record()), ...clock(AT + 60_000) });
    resetCreSimulationCache();
    const withV2 = await getCreSimulation({ fetchImpl: async () => ok(await v2Record()), ...clock(AT + 60_000) });
    expect(plain.records).toEqual({});
    const { records, ...rest } = withV2;
    const { records: _plainRecords, ...plainRest } = plain;
    expect(rest).toEqual(plainRest);
    expect(records['sepolia-v2-settings']).toMatchObject({
      target: 'sepolia-v2-settings',
      label: 'Base Sepolia v2 vault',
      ran: true,
      severity: 'ok',
      passed: 31,
      total: 31,
      reads: 1,
      failedChecks: [],
      informational: [
        { name: 'v2-timelock-min-delay', status: 'fail' },
        { name: 'v2-temp-signers', status: 'fail' },
      ],
    });
    expect(withV2.mode).toBe('cre-workflow-simulate');
    expect(withV2.creDonRun).toBe(false);
    expect(withV2.broadcast).toBe(false);
  });

  it('drops a tampered or malformed v2 record without losing the v1 simulation', async () => {
    const sim = await getCreSimulation({ fetchImpl: async () => ok(record({ records: { 'sepolia-v2-settings': { target: 'x', ran: true } }, secret: 'y' })), ...clock(AT) });
    expect(sim.records).toEqual({});
    expect(sim.passed).toBe(64);
    expect(JSON.stringify(sim)).not.toContain('secret');
  });

  it('keeps the labels when the v2 record says it could not run', async () => {
    const sim = await getCreSimulation({
      fetchImpl: async () => ok(record({ records: { 'sepolia-v2-settings': { target: 'sepolia-v2-settings', label: 'Base Sepolia v2 vault', ran: false, severity: 'critical', passed: 0, total: 0, error: 'Authentication required' } } })),
      ...clock(AT),
    });
    expect(sim.records['sepolia-v2-settings']).toMatchObject({ ran: false, error: 'Authentication required' });
    expect(sim.targetsRan).toBe(2);
  });
});
