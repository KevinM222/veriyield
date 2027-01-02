import { describe, expect, it } from 'vitest';
import { encodeFunctionResult, parseAbi as parseAbiReview, decodeFunctionData as decodeFunctionDataReview } from 'viem';
import { beforeEach, afterEach, vi } from 'vitest';
import { deriveAgentStatus as deriveReviewStatus } from './attribution';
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
import { vaultAbi, strategyAbi, guardAbi, keeperAbi, feedAbi, hookAbi, guardianAbi, seqAbi, tradingAbi } from '../../../../scripts/agents/lib/abis.js';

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
        if (d?.functionName === 'configs') return encode(guardAbi, 'configs', [true, 40_000_000_000n, 10000n, 10n]);
        if (d?.functionName === 'minIdleBps') return encode(guardAbi, 'minIdleBps', 0n);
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
      if (cfg.tradingStrategy && t === cfg.tradingStrategy.toLowerCase()) {
        const d = tryDecode(tradingAbi);
        if (d?.functionName === 'getPositionState') {
          return encode(tradingAbi, 'getPositionState', { idleUsdc: 0n, heldWeth: 0n, oracleNav: 0n, remainingTurnover: 600_000_000n, nextTradeTime: 0n, highWaterMark: 0n, breakerTripped: false });
        }
        if (d?.functionName === 'limits') return encode(tradingAbi, 'limits', [150_000_000n, 600_000_000n, 10_000n, 900n, 100n, 500n, 3600n, 90_000n]);
        if (d?.functionName === 'isShutdown') return encode(tradingAbi, 'isShutdown', false);
        if (d?.functionName === 'isTrader') return encode(tradingAbi, 'isTrader', true);
      }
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
    expect(j.agents.rebalancer3b.limits.capBps).toBe(10000);
    expect(j.agents.rebalancer3b.limits.minIdleBps).toBe(0);
    expect(j.agents.rebalancer3b.status).toBe('off');
    expect(j.agents.rebalancer3b.lastActions).toEqual([]);
    expect(j.agents.rebalancer3b.isAllocator).toBe(false);
    expect(j.agents.trading4.strategy).toBe(cfg.tradingStrategy);
    expect(j.agents.trading4.pnl?.sinceStartPnlUsdc ?? null).toBeNull();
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
    globalThis.__veriyieldAgentActionScan = {};
    const transport = mockTransport({ rebalancerAllocator: true });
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

  it('scans from head to the reporter hint and finds a keeper transaction 209k blocks back', async () => {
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
    expect(keeperCalls[0].toBlock).toBe(head);
    expect(chunks.size).toBeGreaterThan(2);
    expect(keeperCalls.some((c) => c.fromBlock <= keeperBlock && c.toBlock >= keeperBlock)).toBe(true);
    for (const c of keeperCalls) expect(c.toBlock - c.fromBlock + 1n).toBeLessThanOrEqual(BigInt(cfg.activity.logChunkBlocks));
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

describe('keeper scan coverage and warm cache', () => {
  const head = 20_000_000n;
  const tx = (n) => '0x' + String(n).repeat(64);

  function fixture({ hintAt = head - 209_000n, events = [] } = {}) {
    const transport = mockTransport({ rebalancerAllocator: true });
    const f = { head, hintAt, events, calls: [], active: 0, maxActive: 0, hang: false };
    const originalCall = transport.evmCall;
    transport.evmCall = async (chain, to, data) => {
      if (String(to).toLowerCase() === cfg.reporter.toLowerCase()) {
        const { parseAbi } = await import('viem');
        const abi = parseAbi(['function lastReport(address) view returns (uint256)']);
        return encode(abi, 'lastReport', BigInt(NOW_SEC) + (f.hintAt - head) / 5n);
      }
      return originalCall(chain, to, data);
    };
    transport.getBlock = async ({ blockNumber } = {}) => {
      const n = blockNumber ?? f.head;
      return { timestamp: BigInt(NOW_SEC) + (n - head) / 5n, number: n };
    };
    transport.getLogs = async ({ address, event, fromBlock, toBlock } = {}) => {
      if (String(address).toLowerCase() !== cfg.keeper.toLowerCase()) return [];
      f.calls.push({ fromBlock, toBlock });
      f.active += 1;
      f.maxActive = Math.max(f.maxActive, f.active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (f.hang && toBlock < head - 36_000n) return await new Promise(() => {});
        return f.events
          .filter((e) => e.block >= fromBlock && e.block <= toBlock && e.name === event?.name)
          .map((e) => ({
            address: cfg.keeper,
            transactionHash: e.hash,
            blockNumber: e.block,
            eventName: e.name,
            args: e.name === 'Allocated' ? { oldDebt: 1n, newDebt: 2n } : {},
          }));
      } finally {
        f.active -= 1;
      }
    };
    transport.getTransactionReceipt = async ({ hash } = {}) => ({
      gasUsed: 1n,
      from: cfg.activity.rebalancerSigner,
      to: cfg.keeper,
      transactionHash: hash,
    });
    f.get = async (config = cfg) => {
      const res = await activityGet(URL_BASE, {
        transport,
        now: () => NOW + Number((f.head - head) / 5n) * 1000,
        state: fresh(),
        cfg: config,
      });
      expect(res.status).toBe(200);
      return body(res);
    };
    globalThis.__veriyieldAgentActionScan = {};
    return f;
  }

  const reported = (block, n = 1) => ({ block, hash: tx(n), name: 'Reported' });
  const allocated = (block, n = 2) => ({ block, hash: tx(n), name: 'Allocated' });

  function expectContiguous(calls, from, to) {
    const unique = [...new Map(calls.map((c) => [String(c.fromBlock) + ':' + String(c.toBlock), c])).values()]
      .sort((a, b) => (a.fromBlock < b.fromBlock ? 1 : a.fromBlock > b.fromBlock ? -1 : 0));
    expect(unique[0].toBlock).toBe(to);
    for (let i = 1; i < unique.length; i++) {
      expect(unique[i].toBlock).toBe(unique[i - 1].fromBlock - 1n);
    }
    expect(unique[unique.length - 1].fromBlock).toBeLessThanOrEqual(from);
    for (const c of unique) expect(c.toBlock - c.fromBlock + 1n).toBeLessThanOrEqual(BigInt(cfg.activity.logChunkBlocks));
  }

  it('finds an allocate-only keeper action newer than lastReport', async () => {
    const hintAt = head - 209_000n;
    const allocation = head - 80_000n;
    const f = fixture({ hintAt, events: [reported(hintAt), allocated(allocation)] });
    const j = await f.get();
    expect(j.agents.keeper.status).toBe('live');
    expect(j.agents.keeper.lastActions[0]).toMatchObject({
      txHash: tx(2), type: 'poke.allocate', blockNumber: String(allocation),
    });
    expect(f.calls[0].toBlock).toBe(head);
    expectContiguous(f.calls, allocation, head);
    // Stop after finding the newer action, without scanning down to the older hint.
    expect(Math.min(...f.calls.map((c) => Number(c.fromBlock)))).toBeGreaterThan(Number(hintAt));
    expect(f.maxActive).toBeLessThanOrEqual(6); // two event queries per chunk, at most three chunks
  });

  it('falls back to a backward scan when lastReport moved without a keeper action', async () => {
    const hintAt = head - 20_000n;
    const older = head - 209_000n;
    const f = fixture({ hintAt, events: [reported(older)] });
    const j = await f.get();
    expect(j.agents.keeper.status).toBe('live');
    expect(j.agents.keeper.lastActions[0].txHash).toBe(tx(1));
    expect(j.agents.keeper.lastActions[0].blockNumber).toBe(String(older));
    expectContiguous(f.calls, older, head);
  });

  it('does not attribute a moved lastReport when there is no keeper action in the live window', async () => {
    const outside = head - 432_000n - 20_000n;
    const f = fixture({ hintAt: head - 20_000n, events: [reported(outside)] });
    const j = await f.get();
    expect(j.agents.keeper.lastActions).toEqual([]);
    expect(j.agents.keeper.status).toBe('off');
    expect(j.agents.keeper.partial).toBe(false);
    expectContiguous(f.calls, head - 432_000n, head);
    const lowest = Math.min(...f.calls.map((c) => Number(c.fromBlock)));
    expect(lowest).toBeGreaterThan(Number(outside));
  });

  it('returns unknown and partial when the keeper scan exhausts its budget', async () => {
    const f = fixture({ events: [reported(head - 209_000n)] });
    f.hang = true;
    const j = await f.get({ ...cfg, activity: { ...cfg.activity, scanBudgetMs: 80 } });
    expect(j.ok).toBe(true);
    expect(j.partial).toBe(true);
    expect(j.agents.keeper).toMatchObject({
      status: 'unknown', partial: true, statusReason: 'SCAN_BUDGET', lastActions: [],
    });
    expect(globalThis.__veriyieldAgentActionScan.keeper).toBeUndefined();
  });

  it('caches the last keeper action block and scans only forward on warm requests', async () => {
    const first = head - 209_000n;
    const f = fixture({ events: [reported(first)] });
    await f.get();
    expect(globalThis.__veriyieldAgentActionScan.keeper.block).toBe(first);

    f.calls.length = 0;
    f.head = head + 1_000n;
    const warm = await f.get();
    expect(warm.agents.keeper.status).toBe('live');
    expect(warm.agents.keeper.lastActions[0].txHash).toBe(tx(1));
    expect(f.calls.length).toBeGreaterThan(0);
    for (const c of f.calls) {
      expect(c.fromBlock).toBeGreaterThanOrEqual(first);
      expect(c.toBlock).toBeLessThanOrEqual(f.head);
    }
    expect(f.calls[0].fromBlock).toBeGreaterThanOrEqual(head);

    f.calls.length = 0;
    const next = head + 1_500n;
    f.head = head + 2_000n;
    f.events.push(allocated(next));
    const updated = await f.get();
    expect(updated.agents.keeper.lastActions[0]).toMatchObject({ txHash: tx(2), type: 'poke.allocate' });
    expect(globalThis.__veriyieldAgentActionScan.keeper.block).toBe(next);
    for (const c of f.calls) expect(c.fromBlock).toBeGreaterThanOrEqual(first);
  });
});

describe('request deadline, RPC routing, and review fixes', () => {
  const head = 20_000_000n;
  const hash = (n) => '0x' + String(n).repeat(64);
  let api;

  beforeEach(async () => {
    vi.useRealTimers();
    vi.resetModules();
    globalThis.__veriyieldAgentActionScan = {};
    api = await import('./handlers');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

  function fixture({ events = [], hintAt = head - 209_000n, over = {} } = {}) {
    const transport = mockTransport({ rebalancerAllocator: true, ...over });
    const f = { head, hintAt, events, calls: [], transport };
    const originalCall = transport.evmCall;
    transport.evmCall = async (chain, to, data) => {
      if (same(to, cfg.reporter)) return encode(lastReportAbi, 'lastReport', BigInt(NOW_SEC) + (f.hintAt - head) / 5n);
      return originalCall(chain, to, data);
    };
    transport.getBlock = async ({ blockNumber } = {}) => {
      const n = blockNumber ?? f.head;
      return { number: n, timestamp: BigInt(NOW_SEC) + (n - head) / 5n };
    };
    f.logs = transport.getLogs = async ({ address, event, events: requested, fromBlock, toBlock } = {}) => {
      f.calls.push({ address, event, events: requested, fromBlock, toBlock });
      const names = requested ? requested.map((e) => e.name) : [event?.name];
      return f.events
        .filter((e) => same(address, cfg.keeper) && e.block >= fromBlock && e.block <= toBlock && names.includes(e.name))
        .map((e) => ({ address: cfg.keeper, transactionHash: e.hash, blockNumber: e.block, eventName: e.name, args: {} }));
    };
    f.get = async (activity = {}, options = {}) => {
      const config = { ...cfg, ...(options.cfg ?? {}), activity: { ...cfg.activity, ...activity } };
      const res = await api.activityGet(URL_BASE, {
        transport: options.transport === null ? undefined : transport,
        now: () => NOW,
        state: fresh(),
        cfg: config,
      });
      expect(res.status).toBe(200);
      return body(res);
    };
    return f;
  }

  const lastReportAbi = parseAbiReview(['function lastReport(address) view returns (uint256)']);

  it('returns the newer poke near head when lastReport points to an older poke', async () => {
    const old = head - 209_000n;
    const newer = head - 100n;
    const f = fixture({
      hintAt: old,
      events: [
        { block: old, hash: hash(1), name: 'Reported' },
        { block: newer, hash: hash(2), name: 'Reported' },
      ],
    });
    const j = await f.get();
    expect(j.agents.keeper.status).toBe('live');
    expect(j.agents.keeper.lastActions[0].txHash).toBe(hash(2));
    expect(j.agents.keeper.lastActions[0].blockNumber).toBe(String(newer));
  });

  it('caches a completed empty scan and only reads new blocks on warm requests', async () => {
    const f = fixture();
    const cold = await f.get();
    expect(cold.agents.rebalancer3b.status).toBe('idle');
    expect(globalThis.__veriyieldAgentActionScan.rebalancer3b).toMatchObject({ empty: true, head });
    expect(globalThis.__veriyieldAgentActionScan.keeper).toMatchObject({ empty: true, head });

    f.calls.length = 0;
    f.head = head + 500n;
    const warm = await f.get();
    expect(warm.agents.rebalancer3b.status).toBe('idle');
    expect(warm.partial).toBe(false);
    const agentCalls = f.calls.filter((c) => same(c.address, cfg.guard) || same(c.address, cfg.keeper));
    expect(agentCalls.length).toBeGreaterThan(0);
    for (const c of agentCalls) expect(c.fromBlock).toBe(head + 1n);

    f.events.push({ block: head + 600n, hash: hash(3), name: 'Reported' });
    f.head = head + 700n;
    const next = await f.get();
    expect(next.agents.keeper.status).toBe('live');
    expect(next.agents.keeper.lastActions[0].txHash).toBe(hash(3));
  });

  it.each([
    ['disabled', { keeperEnabled: false, rebalancerEnabled: false }, 'off'],
    ['paused', {}, 'paused'],
  ])('keeps %s agents in their configured state and skips their scans', async (mode, activity, expected) => {
    const f = fixture({ over: mode === 'paused' ? { shutdown: true } : {} });
    const j = await f.get(activity);
    expect(j.agents.keeper.status).toBe(expected);
    expect(j.agents.rebalancer3b.status).toBe(expected);
    expect(f.calls.filter((c) => same(c.address, cfg.keeper) || same(c.address, cfg.guard))).toEqual([]);
  });

  it('returns unknown with a reason when a newer chunk fails and an older chunk found an action', async () => {
    const older = head - 60_000n;
    const f = fixture({ events: [{ block: older, hash: hash(1), name: 'Reported' }] });
    f.transport.getLogs = async (args) => {
      if (same(args.address, cfg.keeper) && args.toBlock === head) {
        await sleep(20);
        throw new Error('newer chunk failed');
      }
      return f.logs(args);
    };
    const j = await f.get();
    expect(j.partial).toBe(true);
    expect(j.agents.keeper).toMatchObject({
      status: 'unknown',
      partial: true,
      statusReason: 'log scan failed before covering the live window',
    });
    expect(j.agents.keeper.lastActions[0].txHash).toBe(hash(1));
    expect(deriveReviewStatus({
      lastActionAtSec: NOW_SEC - 10,
      nowSec: NOW_SEC,
      liveWindowSeconds: 86400,
      authorized: true,
      scanComplete: false,
    })).toBe('unknown');
  });

  it.each(['keeper', 'rebalancer3b'])('returns unknown and partial when the %s authorization read fails', async (agent) => {
    const f = fixture();
    const original = f.transport.evmCall;
    f.transport.evmCall = async (chain, to, data) => {
      if (same(to, cfg.guard)) {
        let decoded = null;
        try { decoded = decodeFunctionDataReview({ abi: guardAbi, data }); } catch {}
        const subject = agent === 'keeper' ? cfg.keeper : cfg.activity.rebalancerSigner;
        if (decoded?.functionName === 'allocators' && same(decoded.args[0], subject)) throw new Error('authorization unavailable');
      }
      return original(chain, to, data);
    };
    const j = await f.get();
    expect(j.partial).toBe(true);
    expect(j.agents[agent]).toMatchObject({
      status: 'unknown',
      partial: true,
      statusReason: 'authorization read failed',
    });
  });

  it('describes the actual keeper, rebalancer, and trading history windows', async () => {
    const j = await fixture().get();
    expect(j.historyWindow).toMatchObject({
      kind: 'agent-live-windows',
      keeperSeconds: 86400,
      rebalancer3bSeconds: 86400,
      tradingBlocks: '50000',
    });
    expect(j.historyWindow.note).toContain('86400 seconds by block timestamp');
    expect(j.historyWindow.note).toContain('Trading uses the last 50000 blocks');
  });

  it.each([
    ['PnL log reads', 0, 3000],
    ['agent and PnL log reads', 1500, 1500],
  ])('returns 200 with partial data before the request deadline when %s are delayed', async (_name, agentDelay, pnlDelay) => {
    const f = fixture();
    f.transport.getLogs = async (args) => {
      const pnl = same(args.address, cfg.asset);
      const delay = pnl ? pnlDelay : agentDelay;
      if (delay) await sleep(delay);
      return f.logs(args);
    };
    vi.useFakeTimers();
    const started = Date.now();
    let settled = false;
    const pending = f.get().then((j) => { settled = true; return j; });
    for (let i = 0; i < 160 && !settled; i++) {
      await vi.advanceTimersByTimeAsync(100);
    }
    const j = await pending;
    expect(Date.now() - started).toBeLessThanOrEqual(15000);
    expect(j.partial).toBe(true);
    expect(j.agents.trading4.partial).toBe(true);
    expect(j.agents.trading4.pnl.dailyPnlUsdc).toBeNull();
    expect(j.agents.trading4.pnl.dailyPnlReason).toBe('SCAN_BUDGET');
  });

  it('caps PnL flow scans and marks PnL partial when the chunk cap is exceeded', async () => {
    const f = fixture();
    const j = await f.get({ pnlMaxChunks: 2 });
    expect(j.partial).toBe(true);
    expect(j.agents.trading4.pnl.dailyPnlUsdc).toBeNull();
    expect(j.agents.trading4.pnl.dailyPnlReason).toBe('PNL_CHUNK_CAP');
    expect(f.calls.filter((c) => same(c.address, cfg.asset))).toEqual([]);
  });

  function bridge(f, intercept = async () => null) {
    const calls = [];
    const pending = new Set();
    const fetchMock = async (input, init = {}) => {
      const url = String(input?.url ?? input);
      const request = JSON.parse(init.body);
      const { method, params = [], id } = request;
      calls.push({ url, method, params, signal: init.signal });
      const response = (result) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
      const custom = await intercept({ url, method, params, init, response, id });
      if (custom) return custom;
      try {
        if (method === 'eth_chainId') return response('0x14a34');
        if (method === 'eth_blockNumber') return response('0x' + f.head.toString(16));
        if (method === 'eth_getBlockByNumber') {
          const n = params[0] === 'latest' ? f.head : BigInt(params[0]);
          const b = await f.transport.getBlock({ blockNumber: n });
          return response({ number: '0x' + n.toString(16), timestamp: '0x' + b.timestamp.toString(16), transactions: [] });
        }
        if (method === 'eth_call') return response(await f.transport.evmCall(cfg.chainName, params[0].to, params[0].data));
        if (method === 'eth_getLogs') {
          const q = params[0];
          const address = Array.isArray(q.address) ? q.address[0] : q.address;
          const host = new URL(url).hostname;
          if (host === 'sepolia.base.org' && BigInt(q.toBlock) - BigInt(q.fromBlock) + 1n > 200n) {
            return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32614, message: 'eth_getLogs is limited to a 200 range' } }), {
              status: 413, headers: { 'content-type': 'application/json' },
            });
          }
          f.calls.push({ address, fromBlock: BigInt(q.fromBlock), toBlock: BigInt(q.toBlock) });
          return response([]);
        }
      } catch (e) {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 3, message: String(e.message) } }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      return response(null);
    };
    vi.stubGlobal('fetch', fetchMock);
    return { calls, pending };
  }

  const limited = (id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 429, message: 'Rate limit exceeded' } }), {
    status: 429, headers: { 'content-type': 'application/json' },
  });

  it('sends large log queries directly to the logs RPC and keeps state reads on the primary RPC', async () => {
    const f = fixture();
    const b = bridge(f);
    const j = await f.get({}, { transport: null });
    const logs = b.calls.filter((c) => c.method === 'eth_getLogs');
    const calls = b.calls.filter((c) => c.method === 'eth_call');
    expect(logs.length).toBeGreaterThan(0);
    expect(calls.length).toBeGreaterThan(0);
    expect(logs.every((c) => new URL(c.url).hostname === 'base-sepolia-rpc.publicnode.com')).toBe(true);
    expect(calls.every((c) => new URL(c.url).hostname === 'sepolia.base.org')).toBe(true);
    expect(j.partial).toBe(false);
    for (const c of logs) {
      expect(BigInt(c.params[0].toBlock) - BigInt(c.params[0].fromBlock) + 1n).toBeLessThanOrEqual(BigInt(cfg.activity.logChunkBlocks));
    }
  });

  it.each([false, true])('retries rate-limited log reads a bounded number of times (persistent: %s)', async (persistent) => {
    const f = fixture();
    const attempts = new Map();
    const b = bridge(f, async ({ method, params, id }) => {
      if (method !== 'eth_getLogs' || !same(params[0].address, cfg.keeper)) return null;
      const key = params[0].fromBlock + ':' + params[0].toBlock;
      const n = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, n);
      if (persistent || (n <= 2 && BigInt(params[0].toBlock) === head)) return limited(id);
      return null;
    });
    const j = await f.get({}, { transport: null });
    const counts = [...attempts.values()];
    expect(Math.max(...counts)).toBe(3);
    if (persistent) {
      expect(j.partial).toBe(true);
      expect(j.agents.keeper.status).toBe('unknown');
      expect(j.agents.keeper.partial).toBe(true);
      expect(globalThis.__veriyieldAgentActionScan.keeper).toBeUndefined();
    } else {
      expect(j.partial).toBe(false);
    }
    expect(b.calls.filter((c) => c.method === 'eth_getLogs').every((c) => new URL(c.url).hostname.includes('publicnode'))).toBe(true);
  });

  it.each(['scan', 'request'])('aborts hanging RPC requests and leaves nothing pending after the %s deadline', async (mode) => {
    const f = fixture();
    const active = new Set();
    const aborted = [];
    let starts = 0;
    const b = bridge(f, async ({ method, params, init }) => {
      const hang = mode === 'scan'
        ? method === 'eth_getLogs' && (same(params[0].address, cfg.keeper) || same(params[0].address, cfg.guard))
        : method === 'eth_getLogs' && same(params[0].address, cfg.asset);
      if (!hang) return null;
      starts += 1;
      return new Promise((_, reject) => {
        const token = {};
        active.add(token);
        const onAbort = () => {
          active.delete(token);
          aborted.push(method);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        if (init.signal?.aborted) onAbort();
        else init.signal?.addEventListener('abort', onAbort, { once: true });
      });
    });
    const j = await f.get(mode === 'scan'
      ? { scanBudgetMs: 100 }
      : { requestDeadlineMs: 300 }, { transport: null });
    expect(starts).toBeGreaterThan(0);
    expect(j.partial).toBe(true);
    expect(active.size).toBe(0);
    expect(aborted.length).toBe(starts);
    expect(b.calls.every((c) => c.signal instanceof AbortSignal)).toBe(true);
    if (mode === 'scan') {
      expect(j.agents.keeper.statusReason).toBe('SCAN_BUDGET');
      expect(j.agents.rebalancer3b.statusReason).toBe('SCAN_BUDGET');
    } else {
      expect(j.agents.trading4.pnl.dailyPnlReason).toBe('SCAN_BUDGET');
    }
    await sleep(30);
    expect(starts).toBe(aborted.length);
  });

  it('does not reuse the previous request snapshot when a later request times out', async () => {
    const transport = mockTransport();
    const state = fresh();
    const first = await body(await activityGet(URL_BASE, { transport, now: () => NOW, state, cfg }));
    expect(first.agents.keeper.status).toBe('live');
    expect(state.activitySnapshot?.agents?.keeper?.status).toBe('live');
    state.cache = null;
    const hanging = mockTransport();
    hanging.getBlock = async () => new Promise(() => {});
    hanging.evmCall = async () => new Promise(() => {});
    const timed = await body(await activityGet(URL_BASE, {
      transport: hanging,
      now: () => NOW + TTL_MS + 1_000,
      state,
      cfg,
      timeoutMs: 40,
    }));
    expect(timed.agents.keeper.status).not.toBe('live');
    expect(timed.agents.keeper.partial).toBe(true);
    expect(timed.agents.rebalancer3b.partial).toBe(true);
    expect(timed.stale).toBe(true);
  });

  it('aborts a pending rate-limit retry when the request deadline expires', async () => {
    const f = fixture();
    const b = bridge(f, async ({ method, id }) => method === 'eth_getLogs' ? limited(id) : null);
    const j = await f.get({ requestDeadlineMs: 150, scanBudgetMs: 100 }, { transport: null });
    const count = b.calls.length;
    expect(j.partial).toBe(true);
    await sleep(800);
    expect(b.calls.length).toBe(count);
  });

  it('aborts hanging initial state reads at the request deadline', async () => {
    const f = fixture();
    let active = 0;
    bridge(f, async ({ method, init }) => {
      if (method !== 'eth_call') return null;
      active += 1;
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          active -= 1;
          reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      });
    });
    const j = await f.get({ requestDeadlineMs: 200 }, { transport: null });
    expect(j.partial).toBe(true);
    expect(active).toBe(0);
  });
});

describe('deadline cache and timeout authorization follow-ups', () => {
  beforeEach(() => {
    vi.useRealTimers();
    globalThis.__veriyieldAgentActionScan = {};
  });

  const sameAddr = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
  const never = () => new Promise(() => {});
  const rebalancer = cfg.activity.rebalancerSigner;

  function failingAuth(which) {
    const transport = mockTransport({ rebalancerAllocator: true });
    const original = transport.evmCall;
    transport.evmCall = async (chain, to, data) => {
      const sel = data.slice(0, 10);
      const arg = '0x' + data.slice(-40);
      if (sel === '0x084ea36e' && sameAddr(to, cfg.guard)) {
        if (which.includes('keeper') && sameAddr(arg, cfg.keeper)) throw new Error('keeper auth unavailable');
        if (which.includes('rebalancer') && sameAddr(arg, rebalancer)) throw new Error('rebalancer auth unavailable');
      }
      if (which.includes('preview') && sameAddr(to, cfg.keeper) && sel === '0xefae2305') throw new Error('preview unavailable');
      if (which.includes('trader') && sel === '0x4039ad0d') throw new Error('trader auth unavailable');
      if (which.includes('position') && sel === '0xddf32035') throw new Error('position unavailable');
      return original(chain, to, data);
    };
    return transport;
  }

  // Let agent scans finish, then hang the later PnL transfer reads.
  function hangPnl(transport, onHang = () => {}) {
    const original = transport.getLogs;
    const pnl = { hung: false };
    transport.getLogs = async (args = {}) => {
      if (sameAddr(args.address, cfg.asset)) {
        pnl.hung = true;
        onHang();
        return never();
      }
      return original(args);
    };
    return pnl;
  }

  const config = (activity = {}, over = {}) => ({
    ...cfg,
    tradingStrategy: null,
    tradingVault: null,
    ...over,
    activity: { ...cfg.activity, ...activity },
  });

  async function clearFlows() {
    vi.resetModules();
    return import('./handlers');
  }

  it('caches a collector deadline response for only 10 seconds and shares one flight', async () => {
    const api = await clearFlows();
    const state = fresh();
    const transport = mockTransport();
    const originalBlock = transport.getBlock;
    let latestReads = 0;
    let hang = true;
    transport.getBlock = async (args = {}) => {
      if (args.blockTag === 'latest') {
        latestReads += 1;
        if (hang) return never();
      }
      return originalBlock(args);
    };
    let t = NOW;
    const opts = { transport, state, now: () => t, cfg: config({ requestDeadlineMs: 200 }) };
    const responses = await Promise.all([api.activityGet(URL_BASE, opts), api.activityGet(URL_BASE, opts)]);
    expect(latestReads).toBe(1);
    for (const res of responses) {
      const j = await body(res);
      expect(j.partial).toBe(true);
      expect(j.agents.keeper.statusReason).toBe('SCAN_BUDGET');
    }
    expect(state.cache.expires).toBe(NOW + 10_000);
    expect(api.DEADLINE_TTL_MS).toBeLessThanOrEqual(10_000);

    hang = false;
    t = NOW + 9_999;
    await api.activityGet(URL_BASE, opts);
    expect(latestReads).toBe(1);

    t = NOW + 10_000;
    const recovered = await body(await api.activityGet(URL_BASE, { ...opts, cfg: config() }));
    expect(latestReads).toBeGreaterThan(1);
    expect(recovered.agents.keeper.status).toBe('live');
    expect(state.cache.expires).toBe(t + TTL_MS);
  });

  it('forces a handler hard timeout and caches that response briefly', async () => {
    const api = await clearFlows();
    const state = fresh();
    const transport = mockTransport();
    const originalBlock = transport.getBlock;
    let blockCalls = 0;
    transport.getBlock = (args = {}) => {
      blockCalls += 1;
      if (blockCalls === 1) return never();
      return originalBlock(args);
    };
    const opts = { transport, state, now: () => NOW, cfg: config({ requestDeadlineMs: 15_000 }), timeoutMs: 0 };
    const [a, b] = await Promise.all([api.activityGet(URL_BASE, opts), api.activityGet(URL_BASE, opts)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const j = await body(a);
    expect(j.agents.keeper.status).toBe('unknown');
    expect(state.cache.expires).toBe(NOW + 10_000);
  });

  it.each([
    [['keeper'], ['keeper'], []],
    [['rebalancer'], ['rebalancer3b'], ['keeper']],
    [['preview'], ['keeper'], []],
    [['keeper', 'rebalancer'], ['keeper', 'rebalancer3b'], []],
  ])('preserves failed authorization %j when the deadline fires after the scan', async (which, unknown, unaffected) => {
    const api = await clearFlows();
    const transport = failingAuth(which);
    const pnl = hangPnl(transport);
    const state = fresh();
    const j = await body(await api.activityGet(URL_BASE, {
      transport, state, now: () => NOW, cfg: config({ requestDeadlineMs: 800 }),
    }));
    expect(pnl.hung).toBe(true);
    expect(j.partial).toBe(true);
    for (const key of unknown) {
      expect(j.agents[key]).toMatchObject({ status: 'unknown', partial: true });
      expect(j.agents[key].errors).toContain('authorization read failed');
      expect(state.activitySnapshot.agents[key]).toMatchObject({
        status: 'unknown', partial: true, statusReason: 'authorization read failed',
      });
      const { timedOutActivity } = await import('./v1Activity');
      const timeout = timedOutActivity({ cfg: config(), nowMs: NOW, snapshot: state.activitySnapshot });
      expect(timeout.agents[key]).toMatchObject({
        status: 'unknown', partial: true, statusReason: 'authorization read failed',
      });
    }
    for (const key of unaffected) expect(j.agents[key].status).not.toBe('unknown');
    expect(state.cache.expires).toBe(NOW + 10_000);
  });

  it('preserves failed authorization when the handler hard timeout fires', async () => {
    const api = await clearFlows();
    const transport = failingAuth(['keeper', 'rebalancer']);
    let reached;
    const hanging = new Promise((resolve) => { reached = resolve; });
    hangPnl(transport, reached);
    const state = fresh();
    const realSetTimeout = globalThis.setTimeout;
    let fireHardTimeout;
    let hardTimer;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...args) => {
      if (ms === 7_777) {
        fireHardTimeout = fn;
        hardTimer = realSetTimeout(() => {}, 100_000);
        return hardTimer;
      }
      return realSetTimeout(fn, ms, ...args);
    });
    try {
      const opts = { transport, state, now: () => NOW, cfg: config(), timeoutMs: 7_777 };
      const pending = [api.activityGet(URL_BASE, opts), api.activityGet(URL_BASE, opts)];
      await hanging;
      expect(fireHardTimeout).toBeTypeOf('function');
      fireHardTimeout();
      for (const res of await Promise.all(pending)) {
        const j = await body(res);
        for (const key of ['keeper', 'rebalancer3b']) {
          expect(j.agents[key]).toMatchObject({ status: 'unknown', partial: true, statusReason: 'authorization read failed' });
        }
        expect(j.partial).toBe(true);
      }
      expect(state.cache.expires).toBe(NOW + 10_000);
    } finally {
      clearTimeout(hardTimer);
      spy.mockRestore();
    }
  });

  it.each([
    { failures: ['keeper', 'rebalancer'], label: 'keeper and 3B authorization failed' },
    { failures: ['keeper'], label: 'only keeper authorization failed' },
    { failures: [], label: 'no authorization reads' },
  ])('handles cached stale data after a hard timeout: $label', async ({ failures }) => {
    const api = await clearFlows();
    const state = fresh();
    const c = config();
    const good = await body(await api.activityGet(URL_BASE, {
      transport: mockTransport({ rebalancerAllocator: true }),
      state, now: () => NOW, cfg: c,
    }));
    expect(good.agents.keeper.status).toBe('live');
    expect(good.agents.rebalancer3b.status).toBe('idle');
    const originalCache = state.cache.run;

    const transport = failingAuth(failures);
    // A newer block makes the refresh read transfer logs beyond the cached day flows.
    const originalBlock = transport.getBlock;
    transport.getBlock = async (args = {}) => originalBlock({ blockNumber: args.blockNumber ?? 20_000_001n });
    transport.getBlockNumber = async () => 20_000_001n;
    let reached;
    const hanging = new Promise((resolve) => { reached = resolve; });
    hangPnl(transport, reached);
    const realSetTimeout = globalThis.setTimeout;
    let fireHardTimeout;
    let hardTimer;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...args) => {
      if (ms === 7_777) {
        fireHardTimeout = fn;
        hardTimer = realSetTimeout(() => {}, 100_000);
        return hardTimer;
      }
      return realSetTimeout(fn, ms, ...args);
    });
    const t = NOW + TTL_MS + 1_000;
    let clock = t;
    try {
      const opts = { transport, state, now: () => clock, cfg: c, timeoutMs: 7_777 };
      const pending = [api.activityGet(URL_BASE, opts), api.activityGet(URL_BASE, opts)];
      await Promise.race([
        hanging,
        new Promise((_, reject) => realSetTimeout(() => reject(new Error('refresh did not reach PnL')), 3_000).unref()),
      ]);
      fireHardTimeout();
      const responses = await Promise.all(pending);
      expect(responses.every((r) => r.status === 200)).toBe(true);
      const bodies = await Promise.all(responses.map(body));
      if (failures.length) {
        bodies.push(await body(await api.activityGet(URL_BASE, opts)));
      } else {
        expect(state.cache.run).toBe(originalCache);
      }

      for (const j of bodies) {
        expect(j.stale).toBe(true);
        expect(j.partial).toBe(true);
        for (const key of ['keeper', 'rebalancer3b']) {
          const failed = key === 'keeper' ? failures.includes('keeper') : failures.includes('rebalancer');
          if (failed) {
            expect(j.agents[key]).toMatchObject({
              status: 'unknown',
              partial: true,
              statusReason: 'authorization read failed',
            });
            expect(j.agents[key].errors).toContain('authorization read failed');
          } else {
            expect(j.agents[key]).toEqual(good.agents[key]);
          }
        }
        expect(j.agents.sentinel).toEqual(good.agents.sentinel);
        expect(j.agents.trading4).toEqual(good.agents.trading4);
      }
      expect(originalCache.agents.keeper.status).toBe('live');

      if (failures.length) {
        expect(state.cache.expires).toBe(t + 10_000);
        clock = t + 10_000;
        const recovered = await body(await api.activityGet(URL_BASE, {
          transport: mockTransport({ rebalancerAllocator: true }),
          state, now: () => clock, cfg: c,
        }));
        expect(recovered.agents.keeper.status).toBe('live');
        expect(recovered.agents.rebalancer3b.status).toBe('idle');
        expect(state.cache.expires).toBe(clock + TTL_MS);
      }
    } finally {
      clearTimeout(hardTimer);
      spy.mockRestore();
    }
  });

  it.each(['trader', 'position'])('preserves a failed trading %s read in the timeout snapshot', async (which) => {
    await clearFlows();
    const { collectV1Activity } = await import('./v1Activity');
    const transport = failingAuth([which]);
    hangPnl(transport);
    const trading = '0x00000000000000000000000000000000000000aa';
    const c = config(
      { requestDeadlineMs: 600, traderSigner: '0x00000000000000000000000000000000000000bb' },
      { tradingStrategy: trading, tradingVault: cfg.vault },
    );
    // The mock trading contract answers for the default configured strategy.
    const original = transport.evmCall;
    transport.evmCall = async (chain, to, data) => {
      if (sameAddr(to, trading)) {
        const sel = data.slice(0, 10);
        if (sel === '0x4039ad0d') {
          if (which === 'trader') throw new Error('trader auth unavailable');
          return encode(tradingAbi, 'isTrader', true);
        }
        if (sel === '0xddf32035') {
          if (which === 'position') throw new Error('position unavailable');
          return encode(tradingAbi, 'getPositionState', { idleUsdc: 0n, heldWeth: 0n, oracleNav: 0n, remainingTurnover: 600_000_000n, nextTradeTime: 0n, highWaterMark: 0n, breakerTripped: false });
        }
        const { decodeFunctionData } = await import('viem');
        const d = decodeFunctionData({ abi: tradingAbi, data });
        if (d.functionName === 'limits') return encode(tradingAbi, 'limits', [150_000_000n, 600_000_000n, 10_000n, 900n, 100n, 500n, 3600n, 90_000n]);
        if (d.functionName === 'isShutdown') return encode(tradingAbi, 'isShutdown', false);
      }
      return original(chain, to, data);
    };
    if (which === 'position') {
      const originalLogs = transport.getLogs;
      transport.getLogs = async (args = {}) => sameAddr(args.address, trading) ? never() : originalLogs(args);
    }
    const snapshotState = {};
    const run = await collectV1Activity({ cfg: c, transport, nowMs: NOW, snapshotState });
    expect(run.partial).toBe(true);
    expect(snapshotState.activitySnapshot.tradingAuthFailed).toBe(true);
    expect(run.agents.trading4).toMatchObject({ status: 'unknown', partial: true, statusReason: 'authorization read failed' });

  });

  it('keeps trading4 off when the initial block read times out and no strategy is configured', async () => {
    const api = await clearFlows();
    for (const timeoutMs of [null, 40]) {
      const transport = mockTransport();
      transport.getBlock = async () => never();
      const state = fresh();
      const res = await api.activityGet(URL_BASE, {
        transport, state, now: () => NOW,
        cfg: config({ requestDeadlineMs: 150 }),
        timeoutMs,
      });
      expect(res.status).toBe(200);
      const j = await body(res);
      expect(j.agents.trading4.status).toBe('off');
      expect(j.agents.trading4.partial).toBe(false);
      expect(j.agents.keeper).toMatchObject({ status: 'unknown', partial: true });
      expect(j.partial).toBe(true);
    }

    const transport = mockTransport();
    transport.getBlock = async () => never();
    const { collectV1Activity } = await import('./v1Activity');
    const enabled = await collectV1Activity({
      cfg: config({ requestDeadlineMs: 100 }, { tradingStrategy: '0x00000000000000000000000000000000000000aa' }),
      transport,
      nowMs: NOW,
    });
    expect(enabled.agents.trading4.status).toBe('unknown');
  });

  it('stops PnL retry delays when the activity request deadline expires', async () => {
    const api = await clearFlows();
    const transport = mockTransport();
    let calls = 0;
    const original = transport.getLogs;
    transport.getLogs = async (args = {}) => {
      if (sameAddr(args.address, cfg.asset)) {
        calls += 1;
        throw new Error('flow rpc failed');
      }
      return original(args);
    };
    const state = fresh();
    await api.activityGet(URL_BASE, {
      transport, state, now: () => NOW, cfg: config({ requestDeadlineMs: 100 }),
    });
    const after = calls;
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(calls).toBe(after);
  });
describe('trading4 status branches', () => {
  const STRATEGY = cfg.tradingStrategy;
  const TRADER = cfg.activity.traderSigner;
  const TRADE_TX = '0x' + 'ab'.repeat(32);
  const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

  function tradingTransport({
    idleUsdc = 297_107_697n,
    heldWeth = 0n,
    isTrader = true,
    shutdown = false,
    breakerTripped = false,
    actionBlock = null,
    fail = null, // 'trader' | 'position' | 'shutdown' | 'logs' | 'receipt' | 'parties'
  } = {}) {
    const transport = mockTransport();
    const originalCall = transport.evmCall;
    transport.evmCall = async (chain, to, data) => {
      if (STRATEGY && same(to, STRATEGY)) {
        const { decodeFunctionData } = await import('viem');
        const d = decodeFunctionData({ abi: tradingAbi, data });
        if (d.functionName === 'getPositionState') {
          if (fail === 'position') throw new Error('position unavailable');
          return encode(tradingAbi, 'getPositionState', { idleUsdc, heldWeth, oracleNav: idleUsdc, remainingTurnover: 600_000_000n, nextTradeTime: 0n, highWaterMark: 0n, breakerTripped });
        }
        if (d.functionName === 'isTrader') {
          if (fail === 'trader') throw new Error('trader auth unavailable');
          return encode(tradingAbi, 'isTrader', isTrader);
        }
        if (d.functionName === 'isShutdown') {
          if (fail === 'shutdown') throw new Error('shutdown unavailable');
          return encode(tradingAbi, 'isShutdown', shutdown);
        }
      }
      return originalCall(chain, to, data);
    };
    const originalLogs = transport.getLogs;
    transport.getLogs = async (args = {}) => {
      if (STRATEGY && same(args.address, STRATEGY)) {
        if (fail === 'logs') throw new Error('trading logs down');
        if (actionBlock != null && args.event?.name === 'PositionFlattened') {
          return [{ address: STRATEGY, transactionHash: TRADE_TX, blockNumber: actionBlock, eventName: 'PositionFlattened', args: {} }];
        }
        return [];
      }
      return originalLogs(args);
    };
    const originalReceipt = transport.getTransactionReceipt;
    transport.getTransactionReceipt = async (args = {}) => {
      if (args.hash === TRADE_TX) {
        if (fail === 'receipt') throw new Error('receipt down');
        if (fail === 'parties') return { gasUsed: 100_000n, effectiveGasPrice: 1_000_000n, transactionHash: args.hash };
        return { gasUsed: 100_000n, effectiveGasPrice: 1_000_000n, from: TRADER, to: STRATEGY, transactionHash: args.hash };
      }
      return originalReceipt(args);
    };
    const originalTx = transport.getTransaction;
    transport.getTransaction = async (args = {}) => {
      if (args.hash === TRADE_TX) {
        if (fail === 'parties') throw new Error('tx down');
        return { hash: args.hash, from: TRADER, to: STRATEGY };
      }
      return originalTx(args);
    };
    return transport;
  }

  async function runTrading(opts = {}, cfgOver = {}) {
    const { collectV1Activity } = await import('./v1Activity');
    globalThis.__veriyieldAgentActionScan = {};
    return collectV1Activity({ cfg: { ...cfg, ...cfgOver }, transport: tradingTransport(opts), nowMs: NOW });
  }

  it('reports idle when the strategy is funded, the trader is authorized, and nothing traded in the window', async () => {
    expect(STRATEGY).toBeTruthy();
    expect(TRADER).toBeTruthy();
    const run = await runTrading();
    expect(run.agents.trading4.status).toBe('idle');
    expect(run.agents.trading4.lastActions).toEqual([]);
    expect(run.agents.trading4.statusReason).toBeNull();
  });

  it('reports idle when only WETH is held and nothing traded in the window', async () => {
    const run = await runTrading({ idleUsdc: 0n, heldWeth: 10n ** 16n });
    expect(run.agents.trading4.status).toBe('idle');
  });

  it('reports live when the latest trade is inside the live window', async () => {
    const run = await runTrading({ actionBlock: 19_999_000n });
    expect(run.agents.trading4.lastActions.map((a) => a.txHash)).toEqual([TRADE_TX]);
    expect(run.agents.trading4.status).toBe('live');
  });

  it('reports idle when the latest trade is older than the live window', async () => {
    const run = await runTrading({ actionBlock: 19_980_000n });
    expect(run.agents.trading4.lastActions.map((a) => a.txHash)).toEqual([TRADE_TX]);
    expect(run.agents.trading4.status).toBe('idle');
  });

  it('reports off when the strategy is unfunded', async () => {
    const run = await runTrading({ idleUsdc: 0n, heldWeth: 0n });
    expect(run.agents.trading4.status).toBe('off');
  });

  it('reports off when the strategy is unfunded even if it traded recently', async () => {
    const run = await runTrading({ idleUsdc: 0n, heldWeth: 0n, actionBlock: 19_999_000n });
    expect(run.agents.trading4.status).toBe('off');
  });

  it('reports off when the trader is not authorized', async () => {
    const run = await runTrading({ isTrader: false });
    expect(run.agents.trading4.status).toBe('off');
  });

  it('reports off when no trader signer is configured', async () => {
    const run = await runTrading({}, { activity: { ...cfg.activity, traderSigner: null } });
    expect(run.agents.trading4.status).toBe('off');
  });

  it('reports off when the trading strategy is null', async () => {
    const run = await runTrading({}, { tradingStrategy: null });
    expect(run.agents.trading4.status).toBe('off');
  });

  it('reports paused when the trading strategy is shut down', async () => {
    const run = await runTrading({ shutdown: true });
    expect(run.agents.trading4.status).toBe('paused');
  });

  it('reports paused when the breaker is tripped', async () => {
    const run = await runTrading({ breakerTripped: true });
    expect(run.agents.trading4.status).toBe('paused');
  });

  it.each(['trader', 'position'])('reports unknown when the %s read fails', async (which) => {
    const run = await runTrading({ fail: which });
    expect(run.agents.trading4.status).toBe('unknown');
    expect(run.agents.trading4.statusReason).toBe('authorization read failed');
  });

  it('reports unknown when the shutdown read fails', async () => {
    const run = await runTrading({ fail: 'shutdown' });
    expect(run.agents.trading4.status).toBe('unknown');
    expect(run.agents.trading4.statusReason).toBe('shutdown read failed');
    expect(run.agents.trading4.partial).toBe(true);
  });

  it('reports unknown, not idle, when the trading log scan fails', async () => {
    const run = await runTrading({ fail: 'logs' });
    expect(run.agents.trading4.status).toBe('unknown');
    expect(run.agents.trading4.statusReason).toBe('scan did not cover the live window');
    expect(run.agents.trading4.partial).toBe(true);
  });

  it('reports unknown, not idle, when a trading log receipt cannot be read', async () => {
    const run = await runTrading({ actionBlock: 19_980_000n, fail: 'receipt' });
    expect(run.agents.trading4.status).toBe('unknown');
  });

  it('reports unknown, not idle, when a trading log sender cannot be read', async () => {
    const run = await runTrading({ actionBlock: 19_980_000n, fail: 'parties' });
    expect(run.agents.trading4.status).toBe('unknown');
  });

  it('still reports live from a recent trade when a later PnL read fails', async () => {
    const run = await runTrading({ actionBlock: 19_999_000n });
    expect(run.agents.trading4.status).toBe('live');
  });
});
});
