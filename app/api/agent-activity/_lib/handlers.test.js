import { describe, expect, it } from 'vitest';
import { fakeChain } from '../../../../cre/peg-rate-verification/fakeChain';
import { shutV2State, V2_NOW } from '../../../../cre/peg-rate-verification/fixtures.v2';
import { loadCandidateManifestFromDisk } from '../../../../cre/peg-rate-verification/loadV2Config';
import { activityGet, RUNNER, STALE_GRACE_MS, TTL_MS, v2Config } from './handlers';
import { collectStatus } from '../../chainlink-status/_lib/status';
import { policyGet } from '../../agent-policy/_lib/handlers';
import { mkdirSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import liveV2Manifest from '../../../../contracts/deployments/base-sepolia.v2.json';
import * as route from '../route';

const NOW = V2_NOW * 1000;
const URL_BASE = 'https://veriyield.vercel.app/api/agent-activity';
const fresh = () => ({ cache: null, flight: null });

function counting(now = V2_NOW) {
  const fake = fakeChain({ now, v2: shutV2State(now) });
  let calls = 0;
  const transport = { ...fake.transport, evmCall: async (...a) => { calls += 1; return fake.transport.evmCall(...a); } };
  return { transport, reads: () => calls, seen: fake.seen };
}
const body = async (res) => JSON.parse(await res.text());

describe('GET /api/agent-activity handler (mocked chain, the same decision code as the CLIs)', () => {
  it('returns veriyield.agent-activity/v1 with no-store headers and current decisions from Base Sepolia v2', async () => {
    const c = counting();
    const res = await activityGet(URL_BASE, { transport: c.transport, now: () => NOW, state: fresh() });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(res.headers.get('cdn-cache-control')).toBe('no-store');
    expect(res.headers.get('vercel-cdn-cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    const j = await body(res);
    expect(j).toMatchObject({ ok: true, schema: 'veriyield.agent-activity/v1', stale: false, persisted: false, enforcement: { mode: 'none', runtimeSeenAt: null } });
    expect(j.notice).toContain('not a persisted audit history');
    expect(j.runner).toEqual(RUNNER);
    expect(j.runner.notice).toContain('Agent 1, 2, 3A and 3B');
    expect(j.runner.notice).toContain('Agent 3B rebalancer executes in simulation only');
    expect(j.runner.notice).toContain('adapter is not deployed yet');
    expect(j.runner.creDonRun).toBe(false);
    expect(j.updatedAt).toBe(new Date(NOW).toISOString());
    expect(j.entries.length).toBeGreaterThan(0);
    for (const e of j.entries) {
      expect(typeof e.timestamp).toBe('number');
      expect(e.source).toBe('chainlink');
      expect(e.decision.sent).toBe(false);
    }
    expect(new Set(j.entries.map((e) => e.agentId))).toEqual(new Set(['agent-1-sentinel', 'agent-2-keeper', 'agent-3a-rebalancer', 'agent-3b-rebalancer']));
  });

  it('is eth_call only: three Multicall3 reads to the Base Sepolia chain, nothing else', async () => {
    const c = counting();
    await activityGet(URL_BASE, { transport: c.transport, now: () => NOW, state: fresh() });
    expect(c.reads()).toBe(3);
    expect(c.seen.map((s) => s.chain)).toEqual(Array(3).fill(v2Config().chainName));
  });

  it('serves repeat requests from the 60 s in-memory copy, then refreshes', async () => {
    expect(TTL_MS).toBe(60_000);
    const c = counting();
    const state = fresh();
    let t = NOW;
    const opts = { transport: c.transport, now: () => t, state };
    await activityGet(URL_BASE, opts);
    t = NOW + 59_000;
    await activityGet(URL_BASE + '?source=chainlink', opts);
    expect(c.reads()).toBe(3);
    t = NOW + 61_000;
    const again = await body(await activityGet(URL_BASE, opts));
    expect(c.reads()).toBe(6);
    expect(again.updatedAt).toBe(new Date(NOW + 61_000).toISOString());
  });

  it('collapses concurrent requests into one run (single flight)', async () => {
    const c = counting();
    const opts = { transport: c.transport, now: () => NOW, state: fresh() };
    const rs = await Promise.all([activityGet(URL_BASE, opts), activityGet(URL_BASE, opts), activityGet(URL_BASE, opts)]);
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(c.reads()).toBe(3);
  });

  it('applies the query: source filters (guardrail and agent_firm are valid and empty), wallet, limit and cursor', async () => {
    const c = counting();
    const opts = { transport: c.transport, now: () => NOW, state: fresh() };
    const all = await body(await activityGet(URL_BASE + '?limit=200', opts));
    for (const s of ['guardrail', 'agent_firm', 'agent']) {
      const j = await body(await activityGet(URL_BASE + '?source=' + s, opts));
      expect(j).toMatchObject({ ok: true, entries: [] });
    }
    expect((await body(await activityGet(URL_BASE + '?wallet=0x' + '2'.repeat(40), opts))).entries).toEqual([]);
    expect((await body(await activityGet(URL_BASE + '?wallet=' + all.read.vault, opts))).entries).toHaveLength(all.entries.length);
    const p1 = await body(await activityGet(URL_BASE + '?limit=2', opts));
    expect(p1.entries).toHaveLength(2);
    expect(typeof p1.nextCursor).toBe('string');
    const p2 = await body(await activityGet(URL_BASE + '?limit=2&cursor=' + p1.nextCursor, opts));
    expect(p2.entries.map((e) => e.id)).toEqual(all.entries.slice(2, 4).map((e) => e.id));
    expect(c.reads()).toBe(3);
  });

  it('rejects unknown or malformed parameters with 400 and reads nothing', async () => {
    const c = counting();
    for (const q of ['?foo=1', '?limit=0', '?limit=500', '?source=nope', '?wallet=0xabc', '?cursor=zzz', '?since=abc']) {
      const res = await activityGet(URL_BASE + q, { transport: c.transport, now: () => NOW, state: fresh() });
      expect(res.status, q).toBe(400);
      expect(await body(res)).toMatchObject({ ok: false, schema: 'veriyield.agent-activity/v1', error: 'bad_request' });
    }
    expect(c.reads()).toBe(0);
  });

  it('serves the last good answer marked stale for a few minutes when a refresh fails, then 503', async () => {
    const c = counting();
    const state = fresh();
    await activityGet(URL_BASE, { transport: c.transport, now: () => NOW, state });
    const down = { evmCall: async () => { throw new Error('rpc down'); } };
    const stale = await activityGet(URL_BASE, { transport: down, now: () => NOW + TTL_MS + 1_000, state });
    expect(stale.status).toBe(200);
    const sj = await body(stale);
    expect(sj.stale).toBe(true);
    expect(sj.updatedAt).toBe(new Date(NOW).toISOString());
    const gone = await activityGet(URL_BASE, { transport: down, now: () => NOW + TTL_MS + STALE_GRACE_MS + 1, state });
    expect(gone.status).toBe(503);
    expect(await body(gone)).toMatchObject({ ok: false, error: 'unavailable' });
    expect(gone.headers.get('cache-control')).toBe('no-store, max-age=0');
  });

  it('with no cache and every read failing it is a 503, and a hung RPC times out', async () => {
    const down = { evmCall: async () => { throw new Error('rpc down'); } };
    expect((await activityGet(URL_BASE, { transport: down, now: () => NOW, state: fresh() })).status).toBe(503);
    const hung = { evmCall: () => new Promise(() => {}) };
    const res = await activityGet(URL_BASE, { transport: hung, now: () => NOW, state: fresh(), timeoutMs: 25 });
    expect(res.status).toBe(503);
  });

  it('shows a failed read as an error decision, not a failed request, when only some reads fail', async () => {
    const fake = fakeChain({ now: V2_NOW, v2: shutV2State(V2_NOW) });
    let n = 0;
    const transport = { ...fake.transport, evmCall: async (...a) => { n += 1; if (n === 3) throw new Error('flaky'); return fake.transport.evmCall(...a); } };
    const j = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh() }));
    expect(j.ok).toBe(true);
    expect(j.entries.some((e) => e.outcome === 'error')).toBe(true);
    expect(Object.values(j.read.reads).includes(false)).toBe(true);
  });
});

describe('/api/agent-activity route module', () => {
  it('declares the chainlink-status runtime posture', () => {
    expect(route.runtime).toBe('nodejs');
    expect(route.dynamic).toBe('force-dynamic');
    expect(route.fetchCache).toBe('force-no-store');
    expect(route.revalidate).toBe(0);
    expect(route.maxDuration).toBe(30);
  });
  it('refuses PUT, POST, PATCH and DELETE with 405 (there is no write path in M1)', async () => {
    for (const m of ['PUT', 'POST', 'PATCH', 'DELETE']) {
      expect(typeof route[m], m).toBe('function');
      const res = await route[m](new Request(URL_BASE, { method: m, body: '{}' }));
      expect(res.status, m).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
      expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
      expect(await body(res)).toMatchObject({ ok: false, error: 'method_not_allowed', schema: 'veriyield.agent-activity/v1' });
    }
  });
  it('exports a GET and nothing that writes', () => {
    expect(typeof route.GET).toBe('function');
    expect(Object.keys(route).filter((k) => /^[A-Z]+$/.test(k)).sort()).toEqual(['DELETE', 'GET', 'PATCH', 'POST', 'PUT']);
  });
});

describe('candidate manifest loading shared by status and agent-activity', () => {
  const candidatePath = join(process.cwd(), 'contracts/deployments/base-sepolia.v2.redeploy.json');

  it('falls back safely when the redeploy candidate file is missing', () => {
    expect(existsSync(candidatePath)).toBe(false);
    expect(loadCandidateManifestFromDisk(process.cwd())).toBeNull();
    const cfg = v2Config();
    expect(cfg.candidateLive).toBe(false);
    expect(cfg.expectShutdown).toBe(true);
    expect(cfg.vault.vault.toLowerCase()).toBe('0xf12bbafe6c26c402af2c056080bf2bd682e040d0');
  });

  it('picks up a present live candidate in status, agent-activity and policy', async () => {
    const nextVault = '0x1111111111111111111111111111111111111111';
    const candidate = { ...liveV2Manifest, broadcast: true, vault: nextVault };
    mkdirSync(join(process.cwd(), 'contracts/deployments'), { recursive: true });
    writeFileSync(candidatePath, JSON.stringify(candidate));
    try {
      expect(loadCandidateManifestFromDisk(process.cwd()).vault.toLowerCase()).toBe(nextVault);
      const cfg = v2Config();
      expect(cfg.candidateLive).toBe(true);
      expect(cfg.expectShutdown).toBe(false);
      expect(cfg.vault.vault.toLowerCase()).toBe(nextVault);
      const status = await collectStatus({
        transport: fakeChain({ now: V2_NOW }).transport,
        nowSeconds: V2_NOW,
        candidateManifest: loadCandidateManifestFromDisk(process.cwd()),
      });
      expect(status.profiles.sepoliaV2.contracts.vault.toLowerCase()).toBe(nextVault);
      const policy = await policyGet('https://veriyield.vercel.app/api/agent-policy', { cfg });
      expect(policy.status).toBe(200);
    } finally {
      if (existsSync(candidatePath)) unlinkSync(candidatePath);
    }
  });
});
