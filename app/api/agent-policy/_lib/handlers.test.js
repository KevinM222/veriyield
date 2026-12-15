import { describe, expect, it } from 'vitest';
import { policyGet } from './handlers';
import * as route from '../route';

const URL_BASE = 'https://veriyield.vercel.app/api/agent-policy';
const NOW = 1_796_822_914_000;
const body = async (res) => JSON.parse(await res.text());

describe('GET /api/agent-policy handler', () => {
  it('is a read-only veriyield.agent-policy/v1 snapshot labeled "Enforced by agent runner"', async () => {
    const res = policyGet(URL_BASE, { now: () => NOW });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
    const j = await body(res);
    expect(j).toMatchObject({ ok: true, schema: 'veriyield.agent-policy/v1', label: 'Enforced by agent runner', stale: false });
    expect(j.updatedAt).toBe(new Date(NOW).toISOString());
    expect(j.policy).toMatchObject({ enabled: false, mode: 'off', maxAllowedTier: 'WATCH', maxSpendUsdcPerPeriod: null, maxPerCallUsdc: null, source: 'repo-config' });
    expect('requiredRiskThreshold' in j.policy).toBe(false);
    expect(j.usage).toEqual({ spentUsdc: null, callsUsed: null, periodStart: null, periodResetAt: null, lastCallAt: null });
    expect(j.availableSkills).toEqual([]);
    expect(j.enforcement).toMatchObject({ mode: 'runner-config', runtimeSeenAt: null });
    expect(j.notice).toContain('no PUT');
  });
  it('rejects any query parameter with 400', async () => {
    const res = policyGet(URL_BASE + '?x=1');
    expect(res.status).toBe(400);
    expect(await body(res)).toMatchObject({ ok: false, schema: 'veriyield.agent-policy/v1', error: 'bad_request' });
  });
});

describe('/api/agent-policy route module', () => {
  it('GET works through the route', async () => {
    const res = await route.GET(new Request(URL_BASE));
    expect(res.status).toBe(200);
    expect((await body(res)).schema).toBe('veriyield.agent-policy/v1');
  });
  it('PUT returns 405, as do POST, PATCH and DELETE', async () => {
    for (const m of ['PUT', 'POST', 'PATCH', 'DELETE']) {
      const res = await route[m](new Request(URL_BASE, { method: m, body: JSON.stringify({ enabled: true }) }));
      expect(res.status, m).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
      expect(await body(res)).toMatchObject({ ok: false, error: 'method_not_allowed', schema: 'veriyield.agent-policy/v1' });
    }
  });
});
