import { describe, expect, it } from 'vitest';
import { PREVIEW_NOTE, RUNNER_NOTE, STATUS_STALE_MS, ageLabel, normalizeStatus, qualityOf, statusView } from './chainlinkStatus';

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

// Shapes below follow /api/chainlink-status after #131 (dataQuality, profiles[*].degraded, rpc-data-sanity checks).
const sanity = (profile) => ({ profile, name: 'rpc-data-sanity', severity: 'warning' });
const degraded = (over = {}) => ok({
  severity: 'warning',
  passed: 63,
  total: 66,
  summary: 'DEGRADED: 63/66 checks passed (stale RPC data on base, sepolia, sepoliaV2: unverified, not critical)',
  failedChecks: [sanity('base'), sanity('sepolia'), sanity('sepoliaV2')],
  dataQuality: { status: 'degraded', readBlock: 'latest', degradedProfiles: ['base', 'sepolia', 'sepoliaV2'], sanityFlaggedProfiles: ['base', 'sepolia', 'sepoliaV2'], laggingEndpoints: [], chains: [] },
  profiles: { base: { degraded: { reasons: ['ethereum-mainnet-base-1: RPC head is 900s behind'], lagSeconds: 900, unverifiedChecks: 1 } } },
  ...over,
});

describe('statusView data quality', () => {
  it('healthy: a dataQuality ok answer reads exactly as before', () => {
    const plain = statusView({ state: 'ready', data: ok(), nowMs: NOW });
    const withQuality = statusView({ state: 'ready', data: ok({ dataQuality: { status: 'ok', readBlock: 'latest', degradedProfiles: [], sanityFlaggedProfiles: [], chains: [{ chainName: 'x', status: 'ok' }] } }), nowMs: NOW });
    expect(withQuality.headline).toBe('Chainlink checks: 31/32 pass');
    expect(withQuality.detail).toBe(plain.detail);
    expect(withQuality.tone).toBe('normal');
    const clear = statusView({ state: 'ready', data: ok({ severity: 'ok', passed: 32, failedChecks: [], dataQuality: { status: 'ok', degradedProfiles: [] } }), nowMs: NOW });
    expect(clear.headline).toBe('Chainlink checks: 32/32 pass');
    expect(clear.detail.startsWith('all checks pass · checked 2 min ago')).toBe(true);
  });

  it('degraded: says Degraded with the counts and the rpc-data-sanity count, and explains it is unverified', () => {
    const v = statusView({ state: 'ready', data: degraded(), nowMs: NOW });
    expect(v.state).toBe('ready');
    expect(v.tone).toBe('warning');
    expect(v.headline).toBe('Degraded: 63/66 pass · rpc-data-sanity ×3');
    expect(v.headline).not.toMatch(/^Chainlink checks/);
    expect(v.detail).toContain('stale or lagging RPC data on base, sepolia, sepoliaV2');
    expect(v.detail).toContain('unverified, not a confirmed failure');
    expect(v.detail).toContain('RPC head is 900s behind');
    expect(v.detail).toContain('1 freshness check unverified');
    expect(v.detail).toContain(RUNNER_NOTE);
    expect(v.detail).toContain(PREVIEW_NOTE);
    expect(v.detail).not.toContain('see details');
  });

  it('degraded: real failures that are not rpc-data-sanity are still listed', () => {
    const v = statusView({ state: 'ready', data: degraded({ failedChecks: [sanity('base'), { profile: 'sepolia', name: 'reporter-freshness', severity: 'warning' }] }), nowMs: NOW });
    expect(v.headline).toBe('Degraded: 63/66 pass · rpc-data-sanity ×1');
    expect(v.detail).toContain('warning: reporter-freshness');
  });

  it('degraded is recognised from the summary alone', () => {
    const v = statusView({ state: 'ready', data: ok({ summary: 'DEGRADED: 30/32 checks passed', passed: 30, total: 32, failedChecks: [] }), nowMs: NOW });
    expect(v.headline).toBe('Degraded: 30/32 pass');
  });

  it('unverified: a dataQuality that is neither ok nor degraded is called Unverified', () => {
    const v = statusView({ state: 'ready', data: ok({ dataQuality: { status: 'unknown', chains: [] } }), nowMs: NOW });
    expect(v.headline).toBe('Unverified: 31/32 pass');
    expect(v.tone).toBe('warning');
    expect(v.detail).toContain('RPC data was not confirmed');
    expect(v.detail).toContain('warning: reporter-freshness');
  });

  it('unverified: no chain could confirm the RPC head', () => {
    const v = statusView({ state: 'ready', data: ok({ severity: 'ok', passed: 32, failedChecks: [], dataQuality: { status: 'ok', chains: [{ chainName: 'a', status: 'skipped' }, { chainName: 'b', status: 'skipped' }] } }), nowMs: NOW });
    expect(v.headline).toBe('Unverified: 32/32 pass');
  });

  it('a degraded answer that is also stale says so', () => {
    const v = statusView({ state: 'ready', data: degraded({ stale: true }), nowMs: NOW });
    expect(v.headline).toContain('Degraded');
    expect(v.detail).toContain('(stale)');
  });

  it('never claims CRE Verified, even when degraded', () => {
    const v = statusView({ state: 'ready', data: degraded(), nowMs: NOW });
    expect(`${v.headline} ${v.detail}`).not.toMatch(/CRE Verified/);
  });
});

describe('qualityOf', () => {
  it('is ok for old answers without dataQuality and ignores junk', () => {
    expect(qualityOf(ok()).status).toBe('ok');
    expect(qualityOf(null).status).toBe('ok');
    expect(qualityOf({ dataQuality: 'bad', profiles: 5 }).status).toBe('ok');
  });
  it('collects profiles, the first reason and the unverified count', () => {
    const q = qualityOf(degraded());
    expect(q).toMatchObject({ status: 'degraded', profiles: ['base', 'sepolia', 'sepoliaV2'], unverifiedChecks: 1 });
    expect(q.reason).toContain('900s behind');
  });
});

describe('statusView critical severity with degraded or unverified data (Security Q-1)', () => {
  const sanityOnly = [sanity('base'), sanity('sepolia'), sanity('sepoliaV2')];

  it('critical + degraded + empty failedChecks still says critical and never "not a confirmed failure"', () => {
    const v = statusView({ state: 'ready', data: degraded({ severity: 'critical', failedChecks: [] }), nowMs: NOW });
    expect(v.headline).toBe('Critical · Degraded: 63/66 pass');
    expect(v.tone).toBe('critical');
    expect(v.detail).toContain('the status is critical');
    expect(v.detail).toContain('critical: see details');
    expect(v.detail).not.toContain('not a confirmed failure');
  });

  it('critical + degraded + only rpc-data-sanity still says critical', () => {
    const v = statusView({ state: 'ready', data: degraded({ severity: 'critical', failedChecks: sanityOnly }), nowMs: NOW });
    expect(v.headline).toBe('Critical · Degraded: 63/66 pass · rpc-data-sanity ×3');
    expect(v.tone).toBe('critical');
    expect(v.detail).toContain('critical: see details');
    expect(v.detail).not.toContain('not a confirmed failure');
  });

  it('critical + unverified says critical in the headline and detail', () => {
    const v = statusView({ state: 'ready', data: ok({ severity: 'critical', failedChecks: [], dataQuality: { status: 'unknown', chains: [] } }), nowMs: NOW });
    expect(v.headline).toBe('Critical · Unverified: 31/32 pass');
    expect(v.tone).toBe('critical');
    expect(v.detail).toContain('the status is critical');
  });

  it('mixed severities: each listed failure carries its own severity', () => {
    const v = statusView({ state: 'ready', data: degraded({
      severity: 'critical',
      failedChecks: [
        sanity('base'),
        { profile: 'sepoliaV2', name: 'v2-deposit-capacity', severity: 'warning' },
        { profile: 'sepoliaV2', name: 'v2-hook-price-ok', severity: 'critical' },
        { profile: 'sepoliaV2', name: 'v2-hook-feed-late', severity: 'warning' },
      ],
    }), nowMs: NOW });
    expect(v.headline).toBe('Critical · Degraded: 63/66 pass · rpc-data-sanity ×1');
    expect(v.detail).toContain('warning: v2-deposit-capacity, v2-hook-feed-late · critical: v2-hook-price-ok');
    expect(v.detail).not.toContain('critical: v2-deposit-capacity');
    expect(v.detail).not.toContain('see details');
  });

  it('an unverified check keeps its own "unverified" label', () => {
    const v = statusView({ state: 'ready', data: degraded({
      severity: 'warning',
      failedChecks: [sanity('base'), { profile: 'sepolia', name: 'reporter-freshness', severity: 'unknown', unverified: true }],
    }), nowMs: NOW });
    expect(v.detail).toContain('unverified: reporter-freshness');
  });

  it('warning + degraded keeps the existing wording and tone', () => {
    const v = statusView({ state: 'ready', data: degraded(), nowMs: NOW });
    expect(v.headline).toBe('Degraded: 63/66 pass · rpc-data-sanity ×3');
    expect(v.tone).toBe('warning');
    expect(v.detail).toContain('results are unverified, not a confirmed failure');
  });

  it('healthy text is unchanged even when critical', () => {
    const v = statusView({ state: 'ready', data: ok({ severity: 'critical', dataQuality: { status: 'ok', degradedProfiles: [] } }), nowMs: NOW });
    expect(v.headline).toBe('Chainlink checks: 31/32 pass');
    expect(v.tone).toBe('normal');
    expect(v.detail.startsWith('critical: reporter-freshness · checked 2 min ago')).toBe(true);
  });
});
