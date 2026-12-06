import { describe, expect, it } from 'vitest';
import { PREVIEW_NOTE, RUNNER_NOTE, STATUS_STALE_MS, ageLabel, normalizeStatus, statusView } from './chainlinkStatus';

const NOW = Date.UTC(2026, 11, 5, 23, 0, 0);
const ok = (over = {}) => ({
  ok: true,
  severity: 'warning',
  passed: 31,
  total: 32,
  failedChecks: [{ profile: 'sepolia', name: 'reporter-freshness', severity: 'warning' }],
  checkedAt: new Date(NOW - 2 * 60 * 1000).toISOString(),
  ...over,
});

describe('ageLabel', () => {
  it('reads just now, minutes, then hours', () => {
    expect(ageLabel(NOW - 20_000, NOW)).toBe('just now');
    expect(ageLabel(NOW - 2 * 60_000, NOW)).toBe('2 min ago');
    expect(ageLabel(NOW - 61 * 60_000, NOW)).toBe('1h 01m ago');
    expect(ageLabel(NOW + 5_000, NOW)).toBe('just now');
  });
});

describe('normalizeStatus', () => {
  it('accepts a good answer and rejects malformed ones', () => {
    expect(normalizeStatus(ok())).toMatchObject({ severity: 'warning', passed: 31, total: 32 });
    for (const bad of [null, undefined, 'x', {}, { ...ok(), ok: false }, ok({ severity: 'meh' }), ok({ passed: 40 }), ok({ total: 0 }), ok({ passed: 1.5 }), ok({ checkedAt: 'never' })]) {
      expect(normalizeStatus(bad)).toBeNull();
    }
  });
});

describe('statusView', () => {
  it('loading', () => {
    const v = statusView({ state: 'loading', nowMs: NOW });
    expect(v.headline).toBe('Chainlink checks: loading…');
    expect(v.detail).toContain(RUNNER_NOTE);
    expect(v.detail).toContain(PREVIEW_NOTE);
  });

  it('error, including a malformed ready payload, never claims monitoring', () => {
    for (const v of [statusView({ state: 'error', nowMs: NOW }), statusView({ state: 'ready', data: { ok: false }, nowMs: NOW })]) {
      expect(v.state).toBe('error');
      expect(v.headline).toBe('Chainlink checks unavailable');
      expect(v.detail).toContain('nothing is being reported');
    }
  });

  it('warning: counts, failed check, age, runner note and the preview note', () => {
    const v = statusView({ state: 'ready', data: ok(), nowMs: NOW });
    expect(v.state).toBe('ready');
    expect(v.headline).toBe('Chainlink checks: 31/32 pass');
    expect(v.detail).toBe(`warning: reporter-freshness · checked 2 min ago · ${RUNNER_NOTE} · ${PREVIEW_NOTE}`);
  });

  it('all clear', () => {
    const v = statusView({ state: 'ready', data: ok({ severity: 'ok', passed: 32, failedChecks: [] }), nowMs: NOW });
    expect(v.headline).toBe('Chainlink checks: 32/32 pass');
    expect(v.detail.startsWith('all checks pass · checked 2 min ago')).toBe(true);
  });

  it('lists at most three failures and counts the rest', () => {
    const failed = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ profile: 'base', name, severity: 'critical' }));
    const v = statusView({ state: 'ready', data: ok({ severity: 'critical', passed: 27, failedChecks: failed }), nowMs: NOW });
    expect(v.detail.startsWith('critical: a, b, c +2 more · ')).toBe(true);
  });

  it('marks an old or server-flagged-stale answer as stale', () => {
    const old = statusView({ state: 'ready', data: ok({ checkedAt: new Date(NOW - STATUS_STALE_MS - 60_000).toISOString() }), nowMs: NOW });
    expect(old.detail).toContain('last checked 11 min ago (stale)');
    const flagged = statusView({ state: 'ready', data: ok({ stale: true }), nowMs: NOW });
    expect(flagged.detail).toContain('(stale)');
  });

  it('never calls itself CRE verified or a DON run', () => {
    const all = [statusView({ state: 'ready', data: ok(), nowMs: NOW }), statusView({ state: 'loading', nowMs: NOW }), statusView({ state: 'error', nowMs: NOW })]
      .map((v) => `${v.headline} ${v.detail}`)
      .join(' ');
    expect(all).not.toMatch(/CRE Verified|DON run(?!\W)/);
    expect(all).toContain('not a CRE DON run');
  });
});
