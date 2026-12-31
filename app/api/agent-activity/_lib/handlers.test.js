import { describe, expect, it } from 'vitest';
import { encodeFunctionResult } from 'viem';
import { activityGet, RUNNER, STALE_GRACE_MS, TTL_MS, v1AgentsConfig, v2Config } from './handlers';
import { loadCandidateManifestFromDisk } from '../../../../cre/peg-rate-verification/loadV2Config';
import { collectStatus } from '../../chainlink-status/_lib/status';
import { fakeChain } from '../../../../cre/peg-rate-verification/fakeChain';
import { V2_NOW } from '../../../../cre/peg-rate-verification/fixtures.v2';
import { policyGet } from '../../agent-policy/_lib/handlers';
import { mkdirSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import liveV2Manifest from '../../../../contracts/deployments/base-sepolia.v2.json';
import * as route from '../route';
import { vaultAbi, strategyAbi, guardAbi, keeperAbi, feedAbi, hookAbi, guardianAbi, seqAbi } from '../../../../scripts/agents/lib/abis.js';

const NOW = 1_798_555_200_000;
const NOW_SEC = Math.floor(NOW / 1000);
const URL_BASE = 'https://veriyield.vercel.app/api/agent-activity';
const fresh = () => ({ cache: null, flight: null });
const cfg = v1AgentsConfig();
const body = async (res) => JSON.parse(await res.text());

function encode(abi, functionName, result) {
  return encodeFunctionResult({ abi, functionName, result });
}

function mockTransport(over = {}) {
  const seen = [];
  const state = {
    totalAssets: 3_009_928_491n,
    totalIdle: 601_985_699n,
    shutdown: false,
    ...over,
  };
  const answer = (to, data) => {
    const t = to.toLowerCase();
    const sel = data.slice(0, 10);
    const map = {
      ['0x01e1d114']: () => encode(vaultAbi, 'totalAssets', state.totalAssets),
      ['0xdc5926dd']: () => encode(vaultAbi, 'totalIdle', state.totalIdle),
    };
    return map;
  };
  const transport = {
    seen,
    async evmCall(chain, to, data) {
      seen.push({ chain, to, data });
      if (state.down) throw new Error('rpc down');
      const t = to.toLowerCase();
      const { decodeFunctionData } = await import('viem');
      const tryDecode = (abi) => {
        try { return decodeFunctionData({ abi, data }); } catch { return null; }
      };
      if (t === cfg.vault.toLowerCase()) {
        const d = tryDecode(vaultAbi);
        if (d?.functionName === 'totalAssets') return encode(vaultAbi, 'totalAssets', state.totalAssets);
        if (d?.functionName === 'totalIdle') return encode(vaultAbi, 'totalIdle', state.totalIdle);
        if (d?.functionName === 'isShutdown') return encode(vaultAbi, 'isShutdown', state.shutdown);
        if (d?.functionName === 'strategies') return encode(vaultAbi, 'strategies', [1n, BigInt(NOW_SEC - 1000), 2_400_000_000n, 40_000_000_000n]);
      }
      if (t === cfg.aaveStrategy.toLowerCase()) {
        const d = tryDecode(strategyAbi);
        if (d?.functionName === 'totalAssets' || d?.functionName === 'estimatedAssets') return encode(strategyAbi, d.functionName, 2_400_000_000n);
        if (d?.functionName === 'isShutdown') return encode(strategyAbi, 'isShutdown', false);
        if (d?.functionName === 'emergencyAdmin') return encode(strategyAbi, 'emergencyAdmin', cfg.guardianModule);
      }
      if (t === cfg.guard.toLowerCase()) {
        const d = tryDecode(guardAbi);
        if (d?.functionName === 'configs') return encode(guardAbi, 'configs', [true, 40_000_000_000n, 8000n, 10n]);
        if (d?.functionName === 'minIdleBps') return encode(guardAbi, 'minIdleBps', 2000n);
        if (d?.functionName === 'epochMoveBps') return encode(guardAbi, 'epochMoveBps', 2500n);
        if (d?.functionName === 'cooldown') return encode(guardAbi, 'cooldown', 3600n);
        if (d?.functionName === 'allocators') {
          const who = String(d.args[0]).toLowerCase();
          if (who === cfg.keeper.toLowerCase()) return encode(guardAbi, 'allocators', state.keeperAllocator ?? true);
          if (cfg.activity?.rebalancerSigner && who === cfg.activity.rebalancerSigner.toLowerCase()) {
            return encode(guardAbi, 'allocators', state.rebalancerAllocator ?? false);
          }
          return encode(guardAbi, 'allocators', false);
        }
      }
      if (t === cfg.keeper.toLowerCase()) {
        return encode(keeperAbi, 'preview', [false, false, 2_400_000_000n, 2_400_000_000n, '0x' + '00'.repeat(32), '0x' + '00'.repeat(32)]);
      }
      if (t === cfg.usdcUsdFeed.toLowerCase() || t === cfg.ethUsdFeed.toLowerCase() || t === cfg.sequencerFeed.toLowerCase()) {
        const d = tryDecode(feedAbi);
        if (d?.functionName === 'decimals') return encode(feedAbi, 'decimals', 8);
        if (d?.functionName === 'latestRoundData') {
          const answer = t === cfg.ethUsdFeed.toLowerCase() ? 2000n * 10n ** 8n : t === cfg.sequencerFeed.toLowerCase() ? 0n : 100_000_000n;
          return encode(feedAbi, 'latestRoundData', [1n, answer, BigInt(NOW_SEC - 30), BigInt(NOW_SEC - 30), 1n]);
        }
      }
      if (t === cfg.hook.toLowerCase()) {
        const d = tryDecode(hookAbi);
        if (d?.functionName === 'cap') return encode(hookAbi, 'cap', 1_000_000_000_000n);
        if (d?.functionName === 'launchUnpaused') return encode(hookAbi, 'launchUnpaused', true);
        if (d?.functionName === 'pausedUntil') return encode(hookAbi, 'pausedUntil', 0n);
        if (d?.functionName === 'pauseUsed') return encode(hookAbi, 'pauseUsed', 0n);
      }
      if (t === cfg.guardianModule.toLowerCase()) return encode(guardianAbi, 'guardian', '0xb1d573af3cd813530858e675a977dc9d29e51d89');
      if (t === cfg.sequencerFeed.toLowerCase()) return encode(seqAbi, 'isTestnetSequencerBypass', true);
      throw new Error('unexpected call ' + to + ' ' + data.slice(0, 10));
    },
    async getBlock({ blockNumber } = {}) {
      const n = blockNumber ?? 20_000_000n;
      return { timestamp: BigInt(NOW_SEC) - (20_000_000n - n) * 2n, number: n };
    },
    async getBlockNumber() { return 20_000_000n; },
    async getLogs({ address, event } = {}) {
      const a = String(address ?? '').toLowerCase();
      const poke = '0xe79792f50dcbe7b720b68de654fd7f0a12a63147efc83a99b20ee476d5432c09';
      let logs = [];
      if (a === cfg.keeper.toLowerCase()) {
        logs = [
          { address: cfg.keeper, transactionHash: poke, blockNumber: 19_999_000n, eventName: 'Reported', args: {} },
          { address: cfg.keeper, transactionHash: poke, blockNumber: 19_999_000n, eventName: 'Allocated', args: { oldDebt: 2_400_000_000n, newDebt: 2_407_942_792n } },
        ];
      } else if (a === cfg.guard.toLowerCase()) {
        logs = [
          { address: cfg.guard, transactionHash: poke, blockNumber: 19_999_000n, eventName: 'AllocationRequested', args: { caller: cfg.keeper, strategy: cfg.aaveStrategy, target: 2_407_942_792n, maxLossBps: 10n } },
          { address: cfg.guard, transactionHash: poke, blockNumber: 19_999_000n, eventName: 'AllocationExecuted', args: { strategy: cfg.aaveStrategy, oldDebt: 2_400_000_000n, newDebt: 2_407_942_792n } },
        ];
      }
      const name = event?.name;
      return name ? logs.filter((l) => l.eventName === name) : logs;
    },
    async getTransactionReceipt({ hash } = {}) {
      return {
        gasUsed: 364_862n,
        effectiveGasPrice: 1_000_000n,
        from: cfg.activity.rebalancerSigner,
        to: cfg.keeper,
        transactionHash: hash,
      };
    },
    async getTransaction({ hash } = {}) {
      return { hash, from: cfg.activity.rebalancerSigner, to: cfg.keeper };
    },
  };
  return transport;
}

describe('GET /api/agent-activity handler (mocked v1 chain)', () => {
  it('returns veriyield.agent-activity/v1 with no-store headers and live v1 agents', async () => {
    const transport = mockTransport();
    const res = await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(res.headers.get('cdn-cache-control')).toBe('no-store');
    expect(res.headers.get('vercel-cdn-cache-control')).toBe('no-store');
    const j = await body(res);
    expect(j).toMatchObject({ ok: true, schema: 'veriyield.agent-activity/v1', stale: false, persisted: false, enforcement: { mode: 'none', runtimeSeenAt: null } });
    expect(j.runner).toEqual(RUNNER);
    expect(j.read.vault).toBe(cfg.vault.toLowerCase());
    expect(j.read.label).toContain('v1');
    expect(j.read.totalAssets).toBe('3009.928491');
    expect(j.agents.sentinel.chainId).toBe(84532);
    expect(j.agents.keeper.status).toBe('live');
    expect(j.agents.keeper.lastActions.some((a) => a.type === 'poke.allocate')).toBe(true);
    expect(j.agents.rebalancer3b.limits.capBps).toBe(8000);
    expect(j.agents.rebalancer3b.status).toBe('off');
    expect(j.agents.rebalancer3b.lastActions).toEqual([]);
    expect(j.agents.rebalancer3b.isAllocator).toBe(false);
    expect(j.agents.trading4.status).toBe('off');
    expect(j.agents.trading4.pnl?.sinceStartPnlUsdc ?? null).toBeNull();
    expect(j.agents.trading4.pnl?.sinceStartReason).toBe('NO_INCEPTION_SNAPSHOT');
    expect(j.agents.trading4.strategy).toBeNull();
    expect(j.updatedAt).toBe(new Date(NOW).toISOString());
    for (const e of j.entries) {
      expect(typeof e.timestamp).toBe('number');
      expect(e.source).toBe('chainlink');
    }
  });

  it('serves repeat requests from the 60 s in-memory copy, then refreshes', async () => {
    expect(TTL_MS).toBe(60_000);
    const transport = mockTransport();
    const state = fresh();
    let t = NOW;
    const opts = { transport, now: () => t, state, cfg };
    await activityGet(URL_BASE, opts);
    const n = transport.seen.length;
    t = NOW + 59_000;
    await activityGet(URL_BASE + '?source=chainlink', opts);
    expect(transport.seen.length).toBe(n);
    t = NOW + 61_000;
    await activityGet(URL_BASE, opts);
    expect(transport.seen.length).toBeGreaterThan(n);
  });

  it('rejects unknown or malformed parameters with 400 and reads nothing', async () => {
    const transport = mockTransport();
    for (const q of ['?foo=1', '?limit=0', '?limit=500', '?source=nope', '?wallet=0xabc', '?cursor=zzz', '?since=abc']) {
      const res = await activityGet(URL_BASE + q, { transport, now: () => NOW, state: fresh(), cfg });
      expect(res.status, q).toBe(400);
    }
    expect(transport.seen.length).toBe(0);
  });

  it('serves the last good answer marked stale when a refresh fails, then 503', async () => {
    const transport = mockTransport();
    const state = fresh();
    await activityGet(URL_BASE, { transport, now: () => NOW, state, cfg });
    const down = mockTransport({ down: true });
    const stale = await activityGet(URL_BASE, { transport: down, now: () => NOW + TTL_MS + 1_000, state, cfg });
    expect(stale.status).toBe(200);
    expect((await body(stale)).stale).toBe(true);
    const gone = await activityGet(URL_BASE, { transport: down, now: () => NOW + TTL_MS + STALE_GRACE_MS + 1, state, cfg });
    expect(gone.status).toBe(503);
  });

  it('does not attribute a keeper poke setTargetDebt to rebalancer3b', async () => {
    const transport = mockTransport();
    const j = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg }));
    const poke = '0xe79792f50dcbe7b720b68de654fd7f0a12a63147efc83a99b20ee476d5432c09';
    expect(j.agents.keeper.lastActions.map((a) => a.txHash)).toContain(poke);
    expect(j.agents.rebalancer3b.lastActions.map((a) => a.txHash)).not.toContain(poke);
    expect(j.agents.rebalancer3b.lastActions).toEqual([]);
  });

  it('marks rebalancer3b off while its signer is not an allocator', async () => {
    const transport = mockTransport({ rebalancerAllocator: false });
    const j = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg }));
    expect(j.agents.rebalancer3b.status).toBe('off');
    expect(j.agents.rebalancer3b.isAllocator).toBe(false);
  });

  it('marks trading4 off while the trading strategy is null', async () => {
    const transport = mockTransport();
    const j = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg: { ...cfg, tradingStrategy: null } }));
    expect(j.agents.trading4.status).toBe('off');
    expect(j.agents.trading4.strategy).toBeNull();
    expect(j.agents.trading4.lastActions).toEqual([]);
  });

  it('includes keeper actions in top-level entries and stays fresh when logs succeed', async () => {
    const transport = mockTransport();
    const j = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg }));
    expect(j.partial).toBe(false);
    expect(j.stale).toBe(false);
    expect(j.entries.some((e) => e.agentId === 'agent-2-keeper')).toBe(true);
    expect(j.agents.keeper.partial).toBe(false);
    expect(j.agents.rebalancer3b.errors).toEqual([]);
  });

  it('marks the response partial when a log read fails', async () => {
    const transport = mockTransport();
    const orig = transport.getLogs;
    transport.getLogs = async (args) => {
      if (String(args.address).toLowerCase() === cfg.guard.toLowerCase()) throw new Error('logs down');
      return orig(args);
    };
    const j = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg }));
    expect(j.partial).toBe(true);
    expect(j.stale).toBe(true);
    expect(j.agents.rebalancer3b.partial).toBe(true);
    expect(j.agents.rebalancer3b.errors.length).toBeGreaterThan(0);
  });

  it('marks the response partial when a receipt read fails', async () => {
    const transport = mockTransport();
    transport.getTransactionReceipt = async () => { throw new Error('receipt down'); };
    const j = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg }));
    expect(j.partial).toBe(true);
    expect(j.agents.keeper.partial).toBe(true);
    expect(j.agents.keeper.errors.some((e) => String(e).includes('receipt'))).toBe(true);
  });

  it('marks daily PnL null with a reason while trading is off', async () => {
    const transport = mockTransport();
    const j = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg }));
    expect(j.agents.trading4.pnl?.sinceStartPnlUsdc ?? null).toBeNull();
    expect(j.agents.trading4.pnl?.sinceStartReason).toBe('NO_INCEPTION_SNAPSHOT');
  });

  it('applies source filters: guardrail and agent_firm are valid and empty', async () => {
    const transport = mockTransport();
    const opts = { transport, now: () => NOW, state: fresh(), cfg };
    for (const s of ['guardrail', 'agent_firm', 'agent']) {
      const j = await body(await activityGet(URL_BASE + '?source=' + s, opts));
      expect(j.entries).toEqual([]);
    }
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
  it('refuses PUT, POST, PATCH and DELETE with 405', async () => {
    for (const m of ['PUT', 'POST', 'PATCH', 'DELETE']) {
      const res = await route[m](new Request(URL_BASE, { method: m, body: '{}' }));
      expect(res.status, m).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
    }
  });
});

describe('candidate manifest loading shared by status and agent-policy', () => {
  const candidatePath = join(process.cwd(), 'contracts/deployments/base-sepolia.v2.redeploy.json');

  it('falls back safely when the redeploy candidate file is missing', () => {
    expect(existsSync(candidatePath)).toBe(false);
    expect(loadCandidateManifestFromDisk(process.cwd())).toBeNull();
    const c = v2Config();
    expect(c.candidateLive).toBe(false);
    expect(c.vault.vault.toLowerCase()).toBe('0xf12bbafe6c26c402af2c056080bf2bd682e040d0');
  });

  it('picks up a present live candidate in status and policy', async () => {
    const nextVault = '0x1111111111111111111111111111111111111111';
    const candidate = { ...liveV2Manifest, broadcast: true, vault: nextVault };
    mkdirSync(join(process.cwd(), 'contracts/deployments'), { recursive: true });
    writeFileSync(candidatePath, JSON.stringify(candidate));
    try {
      const c = v2Config();
      expect(c.candidateLive).toBe(true);
      const status = await collectStatus({
        transport: fakeChain({ now: V2_NOW }).transport,
        nowSeconds: V2_NOW,
        candidateManifest: loadCandidateManifestFromDisk(process.cwd()),
      });
      expect(status.profiles.sepoliaV2.contracts.vault.toLowerCase()).toBe(nextVault);
      const policy = await policyGet('https://veriyield.vercel.app/api/agent-policy', { cfg: c });
      expect(policy.status).toBe(200);
    } finally {
      if (existsSync(candidatePath)) unlinkSync(candidatePath);
    }
  });
});

describe('backward live-window scan', () => {
  const head = 20_000_000n;
  const keeperTx = '0x9298f26a00000000000000000000000000000000000000000000000000000001';
  const keeperBlock = head - 209_000n;

  function rangedTransport({ failLogs = false, keeperAt = keeperBlock, rebalancerAllocator = false } = {}) {
    const transport = mockTransport({ rebalancerAllocator });
    transport.getBlock = async ({ blockNumber } = {}) => {
      const n = blockNumber ?? head;
      // Base Sepolia is about 0.2 s per block, so 209k blocks is inside the 24 h keeper window.
      const ageBlocks = head - n;
      return { timestamp: BigInt(NOW_SEC) - (ageBlocks / 5n), number: n };
    };
    transport.getLogs = async ({ address, event, fromBlock, toBlock } = {}) => {
      if (failLogs) throw new Error('log scan failed');
      const a = String(address ?? '').toLowerCase();
      const inRange = (block) => (fromBlock == null || block >= fromBlock) && (toBlock == null || block <= toBlock);
      if (a === cfg.keeper.toLowerCase() && keeperAt != null && inRange(keeperAt)) {
        const logs = [
          { address: cfg.keeper, transactionHash: keeperTx, blockNumber: keeperAt, eventName: 'Reported', args: {} },
          { address: cfg.keeper, transactionHash: keeperTx, blockNumber: keeperAt, eventName: 'Allocated', args: { oldDebt: 1n, newDebt: 1n } },
        ];
        return event?.name ? logs.filter((l) => l.eventName === event.name) : logs;
      }
      return [];
    };
    transport.getTransactionReceipt = async ({ hash } = {}) => ({
      gasUsed: 100_000n,
      effectiveGasPrice: 1_000_000n,
      from: cfg.activity.rebalancerSigner,
      to: cfg.keeper,
      transactionHash: hash,
    });
    transport.getTransaction = async ({ hash } = {}) => ({ hash, from: cfg.activity.rebalancerSigner, to: cfg.keeper });
    return transport;
  }

  it('finds a keeper action 209k blocks back and reports live', async () => {
    globalThis.__veriyieldAgentActionScan = {};
    const res = await activityGet(URL_BASE, { transport: rangedTransport(), now: () => NOW, state: fresh(), cfg });
    const j = await body(res);
    expect(j.agents.keeper.status).toBe('live');
    expect(j.agents.keeper.lastActions.some((a) => a.txHash === keeperTx)).toBe(true);
    expect(j.agents.keeper.lastActions[0].blockNumber).toBe(keeperBlock.toString());
  });

  it('returns unknown with partial when the scan fails before covering the live window', async () => {
    globalThis.__veriyieldAgentActionScan = {};
    const res = await activityGet(URL_BASE, { transport: rangedTransport({ failLogs: true }), now: () => NOW, state: fresh(), cfg });
    const j = await body(res);
    expect(j.agents.keeper.status).toBe('unknown');
    expect(j.agents.keeper.status).not.toBe('off');
    expect(j.agents.keeper.partial).toBe(true);
    expect(j.agents.keeper.statusReason).toBeTruthy();
  });

  it('reports idle for an enabled rebalancer with no actions in the window', async () => {
    globalThis.__veriyieldAgentActionScan = {};
    const res = await activityGet(URL_BASE, {
      transport: rangedTransport({ keeperAt: null, rebalancerAllocator: true }),
      now: () => NOW,
      state: fresh(),
      cfg,
    });
    const j = await body(res);
    expect(j.agents.rebalancer3b.status).toBe('idle');
    expect(j.agents.rebalancer3b.lastActions).toEqual([]);
  });
});

describe('scan budget and reporter hint', () => {
  const head = 20_000_000n;
  const keeperBlock = head - 209_000n;
  const keeperTx = '0x9298f26a00000000000000000000000000000000000000000000000000000001';

  function hintedTransport() {
    const transport = mockTransport({ rebalancerAllocator: true });
    const keeperCalls = [];
    const hintCalls = [];
    const originalCall = transport.evmCall;
    transport.evmCall = async (chain, to, data) => {
      if (String(to).toLowerCase() === cfg.reporter.toLowerCase()) {
        const { decodeFunctionData, parseAbi } = await import('viem');
        const abi = parseAbi(['function lastReport(address) view returns (uint256)']);
        const decoded = decodeFunctionData({ abi, data });
        hintCalls.push({ to, args: decoded.args });
        return encode(abi, 'lastReport', BigInt(NOW_SEC) - 209_000n / 5n);
      }
      return originalCall(chain, to, data);
    };
    transport.getBlock = async ({ blockNumber } = {}) => {
      const n = blockNumber ?? head;
      return { timestamp: BigInt(NOW_SEC) - (head - n) / 5n, number: n };
    };
    transport.getLogs = async ({ address, event, fromBlock, toBlock } = {}) => {
      if (String(address).toLowerCase() !== cfg.keeper.toLowerCase()) return [];
      keeperCalls.push({ fromBlock, toBlock });
      if (keeperBlock < fromBlock || keeperBlock > toBlock) return [];
      return [
        { address: cfg.keeper, transactionHash: keeperTx, blockNumber: keeperBlock, eventName: 'Reported', args: {} },
        { address: cfg.keeper, transactionHash: keeperTx, blockNumber: keeperBlock, eventName: 'Allocated', args: { oldDebt: 1n, newDebt: 1n } },
      ].filter((l) => l.eventName === event?.name);
    };
    return { transport, keeperCalls, hintCalls };
  }

  it('jumps to the reporter hint and finds a keeper transaction 209k blocks back in few calls', async () => {
    globalThis.__veriyieldAgentActionScan = {};
    const { transport, keeperCalls, hintCalls } = hintedTransport();
    const res = await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg });
    const j = await body(res);
    expect(res.status).toBe(200);
    expect(j.agents.keeper.status).toBe('live');
    expect(j.agents.keeper.lastActions[0].txHash).toBe(keeperTx);
    expect(j.agents.keeper.lastActions[0].blockNumber).toBe(String(keeperBlock));
    expect(String(hintCalls[0].args[0]).toLowerCase()).toBe(cfg.aaveStrategy.toLowerCase());
    const chunks = new Set(keeperCalls.map((c) => String(c.fromBlock) + ':' + String(c.toBlock)));
    expect(chunks.size).toBeLessThanOrEqual(2);
    expect(keeperCalls.length).toBeLessThanOrEqual(4);
    for (const c of keeperCalls) expect(c.toBlock - c.fromBlock + 1n).toBeLessThanOrEqual(9000n);
  });

  it('does not attribute a transaction solely because the reporter hint found it', async () => {
    globalThis.__veriyieldAgentActionScan = {};
    const { transport } = hintedTransport();
    transport.getTransactionReceipt = async ({ hash }) => ({ gasUsed: 1n, from: cfg.activity.rebalancerSigner, to: cfg.guard, transactionHash: hash });
    const res = await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg });
    const j = await body(res);
    expect(res.status).toBe(200);
    expect(j.agents.keeper.lastActions).toEqual([]);
  });

  it('returns unknown and partial when the scan budget expires, without failing the response', async () => {
    globalThis.__veriyieldAgentActionScan = {};
    const { transport } = hintedTransport();
    const originalLogs = transport.getLogs;
    transport.getLogs = async (args) => {
      if (String(args.address).toLowerCase() === cfg.guard.toLowerCase()) {
        // The newest rebalancer chunk completes; older chunks hang past the budget.
        if (args.toBlock === head) {
          if (args.event?.name === 'AllocationRequested') {
            return [{ address: cfg.guard, transactionHash: '0x' + '33'.repeat(32), blockNumber: head - 10n, eventName: 'AllocationRequested', args: { caller: cfg.activity.rebalancerSigner } }];
          }
          // Let the older concurrent chunk finish before this newer chunk completes.
          await new Promise((resolve) => setTimeout(resolve, 20));
          return [];
        }
        return new Promise(() => {});
      }
      return originalLogs(args);
    };
    // Use a separate transaction for the rebalancer action.
    const originalReceipt = transport.getTransactionReceipt;
    transport.getTransactionReceipt = async (args) => {
      if (args.hash === '0x' + '33'.repeat(32)) {
        return { gasUsed: 1n, from: cfg.activity.rebalancerSigner, to: cfg.guard, transactionHash: args.hash };
      }
      return originalReceipt(args);
    };
    const limited = { ...cfg, activity: { ...cfg.activity, scanBudgetMs: 100 } };
    const started = Date.now();
    const res = await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg: limited });
    const j = await body(res);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(res.status).toBe(200);
    expect(j.ok).toBe(true);
    expect(j.partial).toBe(true);
    expect(j.agents.rebalancer3b.status).toBe('unknown');
    expect(j.agents.rebalancer3b.partial).toBe(true);
    expect(j.agents.rebalancer3b.statusReason).toBe('SCAN_BUDGET');
    expect(j.agents.rebalancer3b.lastActions.map((a) => a.txHash)).toContain('0x' + '33'.repeat(32));
    expect(j.agents.keeper.status).toBe('live');
    expect(j.agents.sentinel.status).toBe('live');
  });

  it('returns unknown and partial when the keeper scan itself hangs', async () => {
    globalThis.__veriyieldAgentActionScan = {};
    const { transport } = hintedTransport();
    transport.getLogs = async () => new Promise(() => {});
    const limited = { ...cfg, activity: { ...cfg.activity, scanBudgetMs: 30 } };
    const res = await activityGet(URL_BASE, { transport, now: () => NOW, state: fresh(), cfg: limited });
    const j = await body(res);
    expect(res.status).toBe(200);
    for (const key of ['keeper', 'rebalancer3b']) {
      expect(j.agents[key]).toMatchObject({ status: 'unknown', partial: true, statusReason: 'SCAN_BUDGET', lastActions: [] });
    }
  });
});
