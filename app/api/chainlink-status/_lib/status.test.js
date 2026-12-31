import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeChain } from '../../../../cre/peg-rate-verification/fakeChain';
import { shutV2State } from '../../../../cre/peg-rate-verification/fixtures.v2';
import { FIXTURE_NOW } from '../../../../cre/peg-rate-verification/fixtures.sepolia';
import rpcs from '../../../../cre/peg-rate-verification/live.rpcs.json';
import liveV2Manifest from '../../../../contracts/deployments/base-sepolia.v2.json';
import { RUNNER, SCHEMA, collectStatus } from './status';

const withLiveCandidate = (opts) => collectStatus({ candidateManifest: liveV2Manifest, ...opts });
import { GET_BLOCK_NUMBER } from './rpcSanity';

const HEAD_HEX = '0x4400000';

const NOW = FIXTURE_NOW;

describe('collectStatus (mocked chain, shared CRE check code)', () => {
  it('runs the Base mainnet, Base Sepolia v1 and Base Sepolia v2 profiles and reports a clean pass', async () => {
    const fake = fakeChain({ now: NOW });
    const body = await withLiveCandidate({ transport: fake.transport, nowSeconds: NOW });
    expect(body.ok).toBe(true);
    expect(body.schema).toBe(SCHEMA);
    expect(body.severity).toBe('ok');
    expect(body.summary).toBe('PASS: 63/63 checks passed');
    expect(body.profiles.base).toMatchObject({ network: 'base', chainId: 8453, readBlock: 'latest', passed: 6, total: 6, severity: 'ok' });
    expect(body.profiles.sepolia).toMatchObject({ network: 'base-sepolia', chainId: 84532, passed: 26, total: 26, severity: 'ok' });
    expect(body.profiles.sepoliaV2).toMatchObject({ network: 'base-sepolia', chainId: 84532, readBlock: 'latest', passed: 31, total: 31, severity: 'ok' });
    expect(body.failedChecks).toEqual([]);
    expect(body.checkedAt).toBe(new Date(NOW * 1000).toISOString());
    expect(body.checkedAtUnix).toBe(NOW);
    expect(body.cacheTtlSeconds).toBe(120);
    expect(() => JSON.stringify(body)).not.toThrow();
  });

  it('lists the v2 testnet findings as informational: visible, but not counted and not a failure', async () => {
    const body = await withLiveCandidate({ transport: fakeChain({ now: NOW }).transport, nowSeconds: NOW });
    const v2 = body.profiles.sepoliaV2;
    expect(v2.checks).toHaveLength(34);
    expect(v2.informational.map((c) => c.name)).toEqual(['v2-timelock-min-delay', 'v2-temp-signers', 'v2-3b-execute-pending']);
    expect(v2.informational.filter((c) => c.name !== 'v2-3b-execute-pending').every((c) => c.status === 'fail')).toBe(true);
    expect(v2.checks.filter((c) => c.informational).map((c) => c.name)).toEqual(['v2-timelock-min-delay', 'v2-temp-signers', 'v2-3b-execute-pending']);
    expect(body.informational.map((c) => `${c.profile}:${c.name}`)).toEqual(['sepoliaV2:v2-timelock-min-delay', 'sepoliaV2:v2-temp-signers', 'sepoliaV2:v2-3b-execute-pending']);
    expect(body.informational[0].detail).toContain('60s');
    expect(body.failedChecks).toEqual([]);
    expect(body.severity).toBe('ok');
    // the other profiles are unchanged: nothing informational there
    expect(body.profiles.base.informational).toEqual([]);
    expect(body.profiles.sepolia.informational).toEqual([]);
  });

  it('returns the v2 feed round and facts as the hook sees them, and the contracts watched', async () => {
    const body = await withLiveCandidate({ transport: fakeChain({ now: NOW }).transport, nowSeconds: NOW });
    const v2 = body.profiles.sepoliaV2;
    expect(v2.rounds).toHaveLength(1);
    expect(v2.rounds[0]).toMatchObject({ id: 'sepolia-v2:usdc-usd', price: 0.99989, hookAccepts: true });
    expect(v2.rounds[0].ageSeconds).toBeGreaterThanOrEqual(0);
    expect(v2.rounds[0].secondsToHookCutoff).toBeLessThanOrEqual(90_000);
    expect(v2.facts.feed).toMatchObject({ hookAccepts: true, cutoffSeconds: 90_000 });
    expect(v2.facts.timelocks.tl48.minDelay).toBe(60);
    expect(v2.contracts).toMatchObject({ vault: '0xf12bbafe6c26c402af2c056080bf2bd682e040d0', hook: '0x8e9ee4fb5df8896cab08fef0052babdc9f3c18b7' });
    // v1 rounds still come from the v1 multicall even though both profiles share one chain
    expect(body.profiles.sepolia.rounds[0]).toMatchObject({ id: 'sepolia:usdc-usd', updatedAt: NOW - 600 });
  });

  it('a stale v2 feed is critical and named, while v1 stays ok; v2 uses one extra read', async () => {
    const { withV2, liveV2State } = await import('../../../../cre/peg-rate-verification/fixtures.v2');
    const fake = fakeChain({ now: NOW, v2: withV2({ feed: { ageSeconds: 90_001 } }, liveV2State(NOW)) });
    const body = await withLiveCandidate({ transport: fake.transport, nowSeconds: NOW });
    expect(body.severity).toBe('critical');
    expect(body.failedChecks).toContainEqual({ profile: 'sepoliaV2', name: 'v2-hook-price-ok', severity: 'critical' });
    expect(body.profiles.sepolia.severity).toBe('ok');
    expect(body.profiles.sepoliaV2.rounds[0].hookAccepts).toBe(false);
    expect(fake.seen.filter((s) => s.chain === 'ethereum-testnet-sepolia-base-1')).toHaveLength(5); // v1: 3, v2 check: 1, v2 rebalancer: 1
  });

  it('says plainly that this is an off-chain runner and not a CRE DON run', async () => {
    const body = await withLiveCandidate({ transport: fakeChain({ now: NOW }).transport, nowSeconds: NOW });
    expect(body.runner).toEqual(RUNNER);
    expect(body.runner.creDonRun).toBe(false);
    expect(body.runner.type).toBe('off-chain-runner');
    expect(body.runner.notice).toContain('not a Chainlink CRE DON run');
  });

  it('reads only Base mainnet and Base Sepolia, never the other chains or Solana', async () => {
    const fake = fakeChain({ now: NOW });
    await withLiveCandidate({ transport: fake.transport, nowSeconds: NOW });
    const chains = new Set(fake.seen.map((s) => s.chain));
    expect([...chains].sort()).toEqual(['ethereum-mainnet-base-1', 'ethereum-testnet-sepolia-base-1']);
  });

  it('includes the Base check names the CRE workflow uses (USDC/USD peg, ETH/USD, sequencer)', async () => {
    const body = await withLiveCandidate({ transport: fakeChain({ now: NOW }).transport, nowSeconds: NOW });
    const names = body.profiles.base.checks.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['base:usdc-usd:price', 'base:usdc-usd:freshness', 'base:eth-usd:price', 'base:eth-usd:freshness', 'base:sequencer']));
    expect(body.profiles.sepolia.checks.map((c) => c.name)).toEqual(expect.arrayContaining(['sepolia-usdc-peg', 'vault-asset', 'reporter-freshness']));
  });

  it('returns the round timestamps decoded from the same reads', async () => {
    const body = await withLiveCandidate({ transport: fakeChain({ now: NOW }).transport, nowSeconds: NOW });
    const usdc = body.profiles.base.rounds.find((r) => r.id === 'base:usdc-usd');
    expect(usdc).toMatchObject({ pair: 'USDC/USD', price: 1, updatedAt: NOW - 30, ageSeconds: 30 });
    expect(body.profiles.base.rounds.find((r) => r.id === 'base:eth-usd').price).toBe(3000);
    const seq = body.profiles.base.rounds.find((r) => r.id === 'base:sequencer');
    expect(seq.status).toBe('up');
    expect(seq.startedAt).toBe(NOW - 100_000);
    const sep = body.profiles.sepolia.rounds[0];
    expect(sep).toMatchObject({ id: 'sepolia:usdc-usd', pair: 'USDC/USD', updatedAt: NOW - 600, ageSeconds: 600 });
  });

  it('turns a de-pegged USDC feed into a critical status with the failed check named', async () => {
    const fake = fakeChain({ now: NOW, prices: { base: { 'USDC/USD': 0.9 } } });
    const body = await withLiveCandidate({ transport: fake.transport, nowSeconds: NOW });
    expect(body.severity).toBe('critical');
    expect(body.failedChecks).toContainEqual({ profile: 'base', name: 'base:usdc-usd:price', severity: 'critical' });
    expect(body.passed).toBe(body.total - body.failedChecks.length);
    expect(body.cacheTtlSeconds).toBe(30);
  });

  it('an RPC failure is a failed check, not a thrown error, and the other profile still reports', async () => {
    const fake = fakeChain({ now: NOW, down: { 'ethereum-mainnet-base-1': 'connection refused' } });
    const body = await withLiveCandidate({ transport: fake.transport, nowSeconds: NOW });
    expect(body.profiles.base.severity).toBe('critical');
    expect(body.profiles.base.checks.some((c) => /connection refused/.test(c.detail))).toBe(true);
    expect(body.profiles.base.rounds).toEqual([]);
    expect(body.profiles.sepolia.severity).toBe('ok');
  });

  it('surfaces the real reporter-freshness warning when the strategy has not reported for over 48h', async () => {
    const stale = fakeChain({ now: NOW + 3 * 86_400 });
    const body = await withLiveCandidate({ transport: stale.transport, nowSeconds: NOW + 3 * 86_400 });
    const names = body.failedChecks.map((c) => c.name);
    expect(names).toContain('reporter-freshness');
  });
});

// ------------------------------------------------------------------------------------ route

function mapUrlsToChains() {
  const m = new Map();
  for (const [chain, urls] of Object.entries(rpcs)) {
    if (chain.startsWith('_')) continue;
    for (const u of urls) m.set(u, chain);
  }
  return m;
}

describe('GET /api/chainlink-status', () => {
  let GET;
  let calls;
  beforeEach(async () => {
    vi.resetModules();
    delete globalThis.__veriyieldChainlinkStatus;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW * 1000));
    const fake = fakeChain({ now: NOW, v2: shutV2State(NOW) });
    const byUrl = mapUrlsToChains();
    calls = [];
    // Public-RPC mock: answers the harness's own JSON-RPC eth_call over fetch with the fake chain.
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      const method = body.method;
      calls.push({ url: String(url), method, block: method === 'eth_getBlockByNumber' ? body.params?.[0] : body.params?.[1], cache: init.cache });
      const chain = byUrl.get(String(url));
      if (!chain) return new Response('no such rpc', { status: 404 });
      // Head-block sanity probe: a current head, and Multicall3.getBlockNumber() at the same block.
      let result;
      if (method === 'eth_getBlockByNumber') result = { number: HEAD_HEX, timestamp: '0x' + NOW.toString(16) };
      else if (body.params[0].data === GET_BLOCK_NUMBER) result = '0x' + BigInt(HEAD_HEX).toString(16).padStart(64, '0');
      else result = fake.evm(chain, body.params[0].to, body.params[0].data, body.params[1]);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    ({ GET } = await import('../route.js'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const req = (qs = '') => new Request(`http://localhost/api/chainlink-status${qs}`);

  it('answers 200 JSON through the real public-RPC transport, no-store at every layer, and no secrets', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(res.headers.get('cdn-cache-control')).toBe('no-store');
    expect(res.headers.get('vercel-cdn-cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, severity: 'ok', passed: 63, total: 63, runner: { creDonRun: false }, dataQuality: { status: 'ok', readBlock: 'latest', degradedProfiles: [] } });
    expect(body.profiles.sepoliaV2.checks.some((c) => c.name === 'v2-vault-not-shutdown' && c.status === 'pass')).toBe(true);
    const { existsSync } = await import('node:fs');
    if (!existsSync('contracts/deployments/base-sepolia.v2.redeploy.json')) {
      expect(body.profiles.sepoliaV2.informational.some((c) => c.name === 'v2-candidate-pending')).toBe(true);
    }
    expect(body.dataQuality.chains.map((c) => c.status)).toEqual(['ok', 'ok']);
    // only keyless public endpoints from live.rpcs.json were called: eth_call reads plus the head-block probe
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((c) => c.method))).toEqual(new Set(['eth_call', 'eth_getBlockByNumber']));
    // every read is at latest (never finalized, never a pinned block) and every fetch is no-store (no Next.js Data Cache)
    expect(new Set(calls.map((c) => c.block))).toEqual(new Set(['latest']));
    expect(calls.every((c) => c.cache === 'no-store')).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/api[-_]?key|secret|private/i);
  });

  it('serves the second request from the in-memory cache without touching an RPC', async () => {
    await GET(req());
    const first = calls.length;
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(calls.length).toBe(first);
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
  });

  it('refreshes after the cache expires', async () => {
    await GET(req());
    const first = calls.length;
    vi.setSystemTime(new Date((NOW + 121) * 1000));
    await GET(req());
    expect(calls.length).toBeGreaterThan(first);
  });

  it('shares one run between concurrent requests', async () => {
    const [a, b, c] = await Promise.all([GET(req()), GET(req()), GET(req())]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    const perRun = calls.length;
    delete globalThis.__veriyieldChainlinkStatus;
    calls.length = 0;
    await GET(req());
    expect(perRun).toBe(calls.length);
  });

  it('rejects query strings (400) without reading any chain', async () => {
    const res = await GET(req('?profile=all'));
    expect(res.status).toBe(400);
    expect(calls.length).toBe(0);
    expect((await res.json()).runner.creDonRun).toBe(false);
  });

  it('keeps answering when every public RPC is down: still critical (nothing read is not "verified stale"), not a 500', async () => {
    globalThis.fetch.mockImplementation(async () => new Response('down', { status: 503 }));
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    // The sanity call failed, so the lag is unknown; read failures are not freshness failures, so they are not hidden.
    expect(body.severity).toBe('critical');
    expect(body.dataQuality.status).toBe('degraded');
    expect(body.failedChecks.some((c) => c.name === 'rpc-data-sanity')).toBe(true);
    expect(body.failedChecks.some((c) => c.severity === 'unknown')).toBe(false);
    expect(body.cacheTtlSeconds).toBe(30);
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
  });
});

describe('route caching config (VeriYield Security, 14 Dec 2026: stale reads from the Next.js Data Cache)', () => {
  it('is force-dynamic, never caches upstream fetches, and never revalidates from a cache', async () => {
    vi.resetModules();
    const route = await import('../route.js');
    expect(route.dynamic).toBe('force-dynamic');
    expect(route.fetchCache).toBe('force-no-store');
    expect(route.revalidate).toBe(0);
    expect(route.runtime).toBe('nodejs');
  });
});

describe('collectStatus head-block sanity (stale RPC data is degraded, never critical)', () => {
  const withHead = (fake, { headTs = NOW, headNumber = 0x4400000n, readNumber = headNumber, headError = null } = {}) => ({
    ...fake.transport,
    async evmCall(chain, to, data, block) {
      if (data === GET_BLOCK_NUMBER) return '0x' + readNumber.toString(16).padStart(64, '0');
      return fake.transport.evmCall(chain, to, data, block);
    },
    async blockHeader() {
      if (headError) throw new Error(headError);
      return { number: headNumber, timestamp: headTs };
    },
  });

  it('a current head and a current read leave a clean pass unchanged', async () => {
    const body = await withLiveCandidate({ transport: withHead(fakeChain({ now: NOW })), nowSeconds: NOW });
    expect(body.severity).toBe('ok');
    expect(body.summary).toBe('PASS: 63/63 checks passed');
    expect(body.dataQuality).toMatchObject({ status: 'ok', degradedProfiles: [] });
    expect(body.dataQuality.chains.every((c) => c.status === 'ok' && c.readBlocksBehind === 0 && c.headLagSeconds === 0)).toBe(true);
  });

  it('Security repro: a stale v2 feed (90,001 s) stays CRITICAL even when the head lags the wall clock', async () => {
    const { withV2, liveV2State } = await import('../../../../cre/peg-rate-verification/fixtures.v2');
    const fake = fakeChain({ now: NOW, v2: withV2({ feed: { ageSeconds: 90_001 } }, liveV2State(NOW)) });
    const body = await withLiveCandidate({ transport: withHead(fake, { headTs: NOW - 722_111 }), nowSeconds: NOW });
    expect(body.severity).toBe('critical');
    expect(body.failedChecks).toContainEqual({ profile: 'sepoliaV2', name: 'v2-hook-price-ok', severity: 'critical' });
    const v2 = body.profiles.sepoliaV2;
    expect(v2.severity).toBe('critical');
    expect(v2.status).toBeUndefined();
    expect(v2.degraded.unverifiedChecks).toBe(0);
    expect(v2.checks.find((c) => c.name === 'v2-hook-price-ok').unverified).toBeUndefined();
    expect(v2.checks[0]).toMatchObject({ name: 'rpc-data-sanity', severity: 'warning' });
  });

  it('an eth_call read far behind the head (cached answer) degrades only the chain it came from', async () => {
    const body = await withLiveCandidate({ transport: { ...withHead(fakeChain({ now: NOW })), async evmCall(chain, to, data, block) {
      if (data === GET_BLOCK_NUMBER) return '0x' + (chain === 'ethereum-mainnet-base-1' ? 0x4400000n - 400_000n : 0x4400000n).toString(16).padStart(64, '0');
      return fakeChain({ now: NOW }).transport.evmCall(chain, to, data, block);
    } }, nowSeconds: NOW });
    expect(body.dataQuality.degradedProfiles).toEqual(['base']);
    expect(body.profiles.base.checks[0].detail).toMatch(/400000 blocks behind head/);
    expect(body.profiles.sepolia.status).toBeUndefined();
    expect(body.severity).toBe('warning');
  });

  it('a head probe that cannot run makes the chain degraded instead of trusting it', async () => {
    const body = await withLiveCandidate({ transport: withHead(fakeChain({ now: NOW }), { headError: 'HTTP 503' }), nowSeconds: NOW });
    expect(body.dataQuality.status).toBe('degraded');
    expect(body.profiles.base.degraded.reasons[0]).toContain('could not confirm the RPC head');
  });
});

describe('collectStatus cross-RPC check', () => {
  const NB = 0x4400000n;
  const eps = (list, used) => ({
    ...fakeChain({ now: NOW }).transport,
    async evmCall(chain, to, data, block) {
      if (data === GET_BLOCK_NUMBER) return '0x' + NB.toString(16).padStart(64, '0');
      return fakeChain({ now: NOW }).transport.evmCall(chain, to, data, block);
    },
    async blockHeader() { return { number: NB, timestamp: NOW }; },
    async endpointHeads() { return list; },
    usedEndpoint() { return used; },
  });
  const cur = (endpoint) => ({ endpoint, number: NB, timestamp: NOW });
  const lag = (endpoint) => ({ endpoint, number: NB - 5000n, timestamp: NOW - 10_000 });

  it('names a lagging endpoint in dataQuality; profiles stay ok when the reads came from a current endpoint', async () => {
    const body = await withLiveCandidate({ transport: eps([cur('rpc-a.example'), lag('rpc-b.example')], 'rpc-a.example'), nowSeconds: NOW });
    expect(body.severity).toBe('ok');
    expect(body.dataQuality.status).toBe('ok');
    expect(body.dataQuality.laggingEndpoints).toEqual(['ethereum-mainnet-base-1: rpc-b.example', 'ethereum-testnet-sepolia-base-1: rpc-b.example']);
    expect(body.dataQuality.chains[0].rpcEndpoints.endpoints.find((e) => e.endpoint === 'rpc-b.example')).toMatchObject({ status: 'lagging', lagSeconds: 10_000, blocksBehind: 5000, used: false });
  });

  it('degrades the profiles (warning, never critical) when the reads came from the lagging endpoint, and says which', async () => {
    const body = await withLiveCandidate({ transport: eps([cur('rpc-a.example'), lag('rpc-b.example')], 'rpc-b.example'), nowSeconds: NOW });
    expect(body.severity).toBe('warning');
    expect(body.dataQuality.degradedProfiles).toEqual(['base', 'sepolia', 'sepoliaV2']);
    expect(body.profiles.base.degraded.reasons[0]).toMatch(/rpc-b\.example\) is 10000s \/ 5000 blocks behind rpc-a\.example/);
    expect(body.dataQuality.chains[0].rpcEndpoints.endpoints.find((e) => e.endpoint === 'rpc-b.example').used).toBe(true);
    expect(body.failedChecks.some((c) => c.severity === 'critical')).toBe(false);
  });

  it('through the real httpTransport: asks only the configured endpoints, no-store, and flags the lagging host', async () => {
    const { httpTransport } = await import('../../../../cre/peg-rate-verification/live');
    const urls = { 'ethereum-mainnet-base-1': ['https://one.example/', 'https://two.example/'], 'ethereum-testnet-sepolia-base-1': ['https://one.example/', 'https://two.example/'] };
    const asked = [];
    const fetchImpl = async (url, init) => {
      asked.push({ url: String(url), cache: init.cache, method: JSON.parse(init.body).method });
      const body = JSON.parse(init.body);
      const old = String(url).startsWith('https://two.example');
      const result = body.method === 'eth_getBlockByNumber' ? { number: '0x' + (old ? 100n : NB).toString(16), timestamp: '0x' + (old ? NOW - 900 : NOW).toString(16) } : '0x' + NB.toString(16).padStart(64, '0');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });
    };
    const t = httpTransport({ rpcs: urls, fetchImpl });
    const heads = await t.endpointHeads('ethereum-mainnet-base-1');
    expect(heads.map((h) => h.endpoint)).toEqual(['one.example', 'two.example']);
    expect(asked.map((a) => a.url)).toEqual(['https://one.example/', 'https://two.example/']);
    expect(asked.every((a) => a.cache === 'no-store' && a.method === 'eth_getBlockByNumber')).toBe(true);
    expect(t.usedEndpoint('ethereum-mainnet-base-1')).toBeNull();
    await t.evmCall('ethereum-mainnet-base-1', '0x0000000000000000000000000000000000000001', '0x', 'latest');
    expect(t.usedEndpoint('ethereum-mainnet-base-1')).toBe('one.example');
  });

  it('only configured endpoints are ever asked: every host is in live.rpcs.json', async () => {
    const allowed = new Set(Object.values(rpcs).flat().filter((u) => typeof u === 'string' && u.startsWith('http')).map((u) => new URL(u).host));
    const { httpTransport } = await import('../../../../cre/peg-rate-verification/live');
    const seenHosts = new Set();
    const t = httpTransport({ fetchImpl: async (url, init) => { seenHosts.add(new URL(String(url)).host); return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { number: '0x1', timestamp: '0x1' } }), { status: 200 }); } });
    await t.endpointHeads('ethereum-mainnet-base-1');
    await t.endpointHeads('ethereum-testnet-sepolia-base-1');
    expect(seenHosts.size).toBeGreaterThan(1);
    for (const h of seenHosts) expect(allowed.has(h)).toBe(true);
  });
});

describe('Security review of PR #131: a lagging read never hides a real critical', () => {
  const NB = 0x4400000n;
  const lagging = (fake, lagSec) => ({
    ...fake.transport,
    async evmCall(chain, to, data, block) {
      if (data === GET_BLOCK_NUMBER) return '0x' + NB.toString(16).padStart(64, '0');
      return fake.transport.evmCall(chain, to, data, block);
    },
    async blockHeader() { return { number: NB, timestamp: NOW }; },
    async endpointHeads() { return [{ endpoint: 'rpc-a.example', number: NB, timestamp: NOW }, { endpoint: 'rpc-b.example', number: NB - BigInt(lagSec / 2), timestamp: NOW - lagSec }]; },
    usedEndpoint() { return 'rpc-b.example'; },
  });
  const v2 = async (over) => {
    const { withV2, liveV2State } = await import('../../../../cre/peg-rate-verification/fixtures.v2');
    return fakeChain({ now: NOW, v2: withV2(over, liveV2State(NOW)) });
  };

  it('stale v2 feed (90,001 s) with the used endpoint 80 s behind the freshest one stays CRITICAL', async () => {
    const body = await withLiveCandidate({ transport: lagging(await v2({ feed: { ageSeconds: 90_001 } }), 80), nowSeconds: NOW });
    expect(body.severity).toBe('critical');
    expect(body.failedChecks).toContainEqual({ profile: 'sepoliaV2', name: 'v2-hook-price-ok', severity: 'critical' });
    expect(body.profiles.sepoliaV2.status).toBeUndefined();
    expect(body.dataQuality.laggingEndpoints.length).toBe(2);
    expect(body.profiles.sepoliaV2.degraded.lagSeconds).toBe(80);
  });

  it('a depeg on Base with the used endpoint lagging stays CRITICAL', async () => {
    const body = await withLiveCandidate({ transport: lagging(fakeChain({ now: NOW, prices: { base: { 'USDC/USD': 0.9 } } }), 100), nowSeconds: NOW });
    expect(body.severity).toBe('critical');
    expect(body.failedChecks).toContainEqual({ profile: 'base', name: 'base:usdc-usd:price', severity: 'critical' });
    expect(body.failedChecks.some((c) => c.severity === 'unknown')).toBe(false);
  });

  it('a depeg on the v2 hook with the used endpoint lagging stays CRITICAL', async () => {
    const body = await withLiveCandidate({ transport: lagging(await v2({ feed: { answer: 90_000_000n } }), 100), nowSeconds: NOW });
    expect(body.severity).toBe('critical');
    const c = body.profiles.sepoliaV2.checks.find((x) => x.name === 'v2-hook-price-ok');
    expect(c.detail).toContain('outside the depeg band');
    expect(c.severity).toBe('critical');
    expect(c.unverified).toBeUndefined();
  });

  it('a truly unverifiable read: a wall-clock freshness failure whose excess is within the measured lag is degraded', async () => {
    const { degradeView } = await import('./rpcSanity');
    const view = { severity: 'warning', summary: 'FAIL', passed: 0, total: 1, failedChecks: ['sepolia-usdc-feed-freshness'], rounds: [], checks: [{ name: 'sepolia-usdc-feed-freshness', status: 'fail', severity: 'critical', detail: 'Sepolia USDC/USD feed updated 90500s ago (max 90000s); heartbeat 86400s' }] };
    const d = degradeView(view, ['read behind head'], 700);
    expect(d).toMatchObject({ severity: 'warning', status: 'degraded' });
    expect(d.checks.find((c) => c.name === 'sepolia-usdc-feed-freshness')).toMatchObject({ severity: 'unknown', unverified: true });
    const real = degradeView(view, ['read behind head'], 80);
    expect(real.severity).toBe('critical');
    expect(real.checks.find((c) => c.name === 'sepolia-usdc-feed-freshness').severity).toBe('critical');
  });

  it('a missing candidate still checks the current v2 vault and notes that the candidate is pending', async () => {
    const body = await collectStatus({ transport: fakeChain({ now: NOW, v2: shutV2State(NOW) }).transport, nowSeconds: NOW, candidateManifest: null });
    expect(body.profiles.sepoliaV2.total).toBe(31);
    expect(body.profiles.sepoliaV2.checks.some((c) => c.name === 'v2-vault-not-shutdown' && c.status === 'pass')).toBe(true);
    expect(body.profiles.sepoliaV2.informational.some((c) => c.name === 'v2-candidate-pending')).toBe(true);
    expect(body.profiles.sepoliaV2.contracts.vault.toLowerCase()).toBe('0xf12bbafe6c26c402af2c056080bf2bd682e040d0');
    expect(body.failedChecks.filter((c) => c.profile === 'sepoliaV2')).toEqual([]);
  });

  it('expected shutdown fails when the current vault is unexpectedly open', async () => {
    const body = await collectStatus({ transport: fakeChain({ now: NOW }).transport, nowSeconds: NOW, candidateManifest: null });
    expect(body.profiles.sepoliaV2.failedChecks).toEqual(expect.arrayContaining(['v2-vault-not-shutdown', 'v2-shutdown-flags']));
  });
});
