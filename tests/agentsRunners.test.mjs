import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeTargetDebt, computeSleeveTarget, sentinelBlocks, planAfterPoke } from '../scripts/agents/lib/target.js';
import { quoteWithinOracle, gateBothDirections, oracleOut } from '../scripts/agents/lib/slippage.js';
import { closesFromRounds, walkRoundHistory, backfillCloses, extendCloses, BACKFILL_SOURCE } from '../scripts/agents/lib/chainlinkBars.js';
import { gasSince } from '../scripts/agents/lib/gas.js';
import { runOnce } from '../scripts/agents/agent4-runner.mjs';
import { hardDrawdownStop, markEquityUsdc, updatePeak, drawdownBps, applyFlowsToUnits, navPerUnit } from '../scripts/agents/lib/drawdown.js';
import { computePnl, equityUsdc, gasToUsdc, maxDrawdownFromPeak, netFlows } from '../scripts/agents/lib/pnl.js';
import { isLegacyMissingFunction } from '../scripts/agents/lib/chain.js';
import { assertExpectedSigner, envPaths, gasFloorFor, withSignerLock, acquireSignerLock } from '../scripts/agents/lib/runner.js';
import { evaluateSleeveMove, flowsFromTransfers } from '../scripts/agents/lib/drawdown.js';
import { getLogsChunked } from '../scripts/agents/lib/logs.js';
import { timeWeightedAave } from '../scripts/agents/lib/benchmark.js';
import { sinceStartFromSnapshot, inceptionSubjectError, NO_INCEPTION, SNAPSHOT_SUBJECT_MISMATCH } from '../scripts/agents/lib/inception.js';
import { loadStandinConfig, loadAgentConfig as loadV1 } from '../scripts/agents/lib/loadConfig.mjs';
import { shadowReport } from '../scripts/agents/lib/shadow.js';
import { applyFlowsAtBlockEquity } from '../scripts/agents/lib/drawdown.js';
import { computePnl as computePnlAgain } from '../scripts/agents/lib/pnl.js';
import { blockAtOrBefore } from '../scripts/agents/lib/blocks.js';
import { loadAgentConfig } from '../scripts/agents/lib/loadConfig.mjs';
import { buildDailyReport, comparisonWindow, shadowWindowPnl } from '../scripts/agents/daily-report.mjs';
import { dedupeActions } from '../app/api/agent-activity/_lib/attribution.js';
import { existsSync, readFileSync } from 'node:fs';
import { shadowFill, shadowEquityFromFills, labelTestnetArtifact, aaveHoldBenchmark, SHADOW_APPROXIMATION } from '../scripts/agents/lib/shadow.js';
import { smaTrendDecision, lastClosedBarStart } from '../scripts/agents/lib/smaTrend.js';
import { decideTrading } from '../scripts/agents/lib/decide4.js';
import { parseRunnerArgs, stopFilePresent, writeStopFile } from '../scripts/agents/lib/runner.js';
import { usdcToDecimal, usdcFromDecimal } from '../scripts/agents/lib/units.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const U = 1_000_000n;
const NOW = 1_798_000_000;

function baseSnap(over = {}) {
  return {
    now: over.now ?? NOW,
    sentinelTier: over.sentinelTier === undefined ? 'NORMAL' : over.sentinelTier,
    vault: { totalAssets: 50_000n * U, totalIdle: 50_000n * U, isShutdown: false, ...(over.vault ?? {}) },
    strategy: { activation: 1n, currentDebt: 0n, estimatedAssets: 0n, isShutdown: false, ...(over.strategy ?? {}) },
    guard: {
      approved: true,
      capAbs: 1_000_000n * U,
      capBps: 8_000n,
      maxLossBps: null,
      epochMoveBps: 2_500n,
      cooldown: 3_600n,
      minIdleBps: 2_000n,
      movedThisEpoch: 0n,
      epochStart: BigInt(NOW - 100),
      lastMove: 0n,
      ...(over.guard ?? {}),
    },
    usdcFeed: { roundId: 1n, answer: 100_000_000n, updatedAt: BigInt(NOW - 60), answeredInRound: 1n, ...(over.usdcFeed ?? {}) },
    usdcRules: { maxAgeSeconds: 90_000, pegMin: 98_000_000n, pegMax: 102_000_000n },
  };
}

describe('target computation (handler 1 rules)', () => {
  it('uses live capBps and idleBuffer 0: 50,000 assets, 80% cap, 20% idle, 25% epoch -> 12,500', () => {
    const p = computeTargetDebt(baseSnap(), { targetDebtBps: 8000, idleBufferBps: 0, minMoveBps: 100, minMoveUnits: 1_000_000 });
    assert.equal(p.action, 'setTargetDebt');
    assert.equal(p.targetDebt, 12_500n * U);
    assert.deepEqual(p.clampedBy, ['EPOCH_BUDGET']);
  });
  it('SKIP at WARNING and when the sentinel is unavailable', () => {
    assert.equal(computeTargetDebt(baseSnap({ sentinelTier: 'WARNING' }), { targetDebtBps: 8000 }).code, 'SENTINEL_HOLD');
    assert.equal(computeTargetDebt(baseSnap({ sentinelTier: null }), { targetDebtBps: 8000 }).code, 'SENTINEL_UNAVAILABLE');
    assert.equal(sentinelBlocks('WATCH').skip, false);
    assert.equal(sentinelBlocks('CRITICAL').skip, true);
  });
  it('holds on cooldown and exhausted epoch room', () => {
    const cool = computeTargetDebt(baseSnap({ guard: { lastMove: BigInt(NOW - 10) } }), { targetDebtBps: 8000 });
    assert.equal(cool.code, 'COOLDOWN');
    const epoch = computeTargetDebt(baseSnap({ guard: { movedThisEpoch: 12_500n * U } }), { targetDebtBps: 8000 });
    assert.equal(epoch.code, 'EPOCH_BUDGET_EXHAUSTED');
  });
  it('does not fight poke() when canAllocate is true', () => {
    assert.equal(planAfterPoke({ pokeCanAllocate: true }).code, 'POKE_PENDING');
    assert.equal(planAfterPoke({ pokeCanAllocate: false }).skip, false);
  });
  it('optional trading sleeve targets 300 USDC inside the guard', () => {
    const snap = baseSnap({
      vault: { totalAssets: 3_000n * U, totalIdle: 3_000n * U },
      guard: { capBps: 10_000n, minIdleBps: 0n, epochMoveBps: 10_000n, capAbs: 40_000n * U },
    });
    const p = computeSleeveTarget(snap, 300n * U, { idleBufferBps: 0, minMoveBps: 0, minMoveUnits: 0 });
    assert.equal(p.action, 'setTargetDebt');
    assert.ok(p.targetDebt <= 300n * U);
    assert.ok(p.targetDebt > 0n);
  });
});

describe('slippage / oracle gating', () => {
  const feeds = {
    ethUsd: { answer: 2000n * 10n ** 8n, decimals: 8 },
    usdcUsd: { answer: 1n * 10n ** 8n, decimals: 8 },
  };
  const usdc = '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f';
  const weth = '0x4200000000000000000000000000000000000006';
  it('oracle-implied WETH out for 100 USDC at 2000 USD/ETH is 0.05 WETH', () => {
    const out = oracleOut({ tokenIn: usdc, tokenOut: weth, amountIn: 100n * U, usdc, weth, ...feeds });
    assert.equal(out, 5n * 10n ** 16n);
  });
  it('holds when the quote is more than 100 bps below the oracle', () => {
    const oracle = 1_000_000n;
    assert.equal(quoteWithinOracle(989_000n, oracle, 100).ok, false);
    assert.equal(quoteWithinOracle(990_000n, oracle, 100).ok, true);
  });
  it('requires both directions to clear the band', () => {
    const bad = gateBothDirections({ buyQuote: 900n, sellQuote: 1000n, buyOracle: 1000n, sellOracle: 1000n, maxSlippageBps: 100 });
    assert.equal(bad.ok, false);
    const good = gateBothDirections({ buyQuote: 995n, sellQuote: 995n, buyOracle: 1000n, sellOracle: 1000n, maxSlippageBps: 100 });
    assert.equal(good.ok, true);
  });
  it('rejects quotes 10% off the oracle either way and accepts 0.5% either way', () => {
    const oracle = 1_000_000n;
    for (const side of ['buy', 'sell']) {
      const high = gateBothDirections({
        buyQuote: side === 'buy' ? 1_100_000n : 995_000n,
        sellQuote: side === 'sell' ? 1_100_000n : 995_000n,
        buyOracle: oracle,
        sellOracle: oracle,
        maxSlippageBps: 100,
      });
      const low = gateBothDirections({
        buyQuote: side === 'buy' ? 900_000n : 995_000n,
        sellQuote: side === 'sell' ? 900_000n : 995_000n,
        buyOracle: oracle,
        sellOracle: oracle,
        maxSlippageBps: 100,
      });
      assert.equal(high.ok, false);
      assert.equal(high.code, 'HOLD_OFF_PEG');
      assert.equal(low.ok, false);
      assert.equal(low.code, 'HOLD_SLIPPAGE');
    }
    assert.equal(quoteWithinOracle(1_005_000n, oracle, 100).ok, true);
    assert.equal(quoteWithinOracle(995_000n, oracle, 100).ok, true);
    const inside = gateBothDirections({ buyQuote: 1_005_000n, sellQuote: 995_000n, buyOracle: oracle, sellOracle: oracle, maxSlippageBps: 100 });
    assert.equal(inside.ok, true);
  });
});

describe('chainlink bar backfill', () => {
  it('takes each 4h close from the last valid round at or before the bar boundary', async () => {
    const barSeconds = 14_400;
    const now = 1_800_000_000;
    const lastStart = lastClosedBarStart(now, barSeconds);
    const rounds = [];
    // Two rounds per bar, plus one invalid round that must be skipped.
    for (let i = 0; i < 20; i++) {
      const boundary = lastStart - (17 - i) * barSeconds + barSeconds;
      rounds.push({ roundId: BigInt(1000 + i * 2), answer: BigInt(2000 + i) * 100_000_000n, updatedAt: boundary - 100 });
      rounds.push({ roundId: BigInt(1001 + i * 2), answer: 0n, updatedAt: boundary - 10 });
      rounds.push({ roundId: BigInt(1001 + i * 2), answer: BigInt(3000 + i) * 100_000_000n, updatedAt: boundary - 5 });
    }
    const built = closesFromRounds(rounds.filter((r) => r.answer > 0n), { now, barSeconds, count: 18 });
    assert.equal(built.ok, true);
    assert.equal(built.closes.length, 18);
    assert.equal(built.sources.every((s) => s === BACKFILL_SOURCE), true);
    assert.equal(built.closes[17], 3017);

    const phase = 1n << 64n;
    const client = {
      calls: 0,
      async readContract({ functionName, args, address }) {
        this.calls += 1;
        if (functionName === 'latestRoundData' && address === 'feed') return [phase | 5n, 2100n * 100_000_000n, 0n, BigInt(now - 10), phase | 5n];
        if (functionName === 'phaseAggregators') return '0x00000000000000000000000000000000000000aa';
        if (functionName === 'latestRoundData') return [3n, 1900n * 100_000_000n, 0n, BigInt(now - 80_000), 3n];
        if (functionName === 'getRoundData') {
          const id = BigInt(args[0]);
          if (id === (phase | 4n)) return [id, 0n, 0n, 0n, id];
          return [id, 2000n * 100_000_000n, 0n, BigInt(now - Number(5n - (id & 0xffn)) * 1000), id];
        }
        throw new Error(functionName);
      },
    };
    const walked = await walkRoundHistory(client, 'feed', { maxCalls: 8, oldestUpdatedAt: now - 20_000 });
    assert.ok(walked.calls <= 8);
    assert.equal(walked.rounds.some((r) => r.answer === 0n), false);
  });

  it('a fresh runner backfill produces a signal from mocked rounds', async () => {
    const cfg = loadStandinConfig();
    const now = 1_800_000_000;
    const barSeconds = cfg.trading.barSeconds;
    const lastStart = lastClosedBarStart(now, barSeconds);
    const phase = 1n << 64n;
    const client = {
      async getBlock() { return { number: 100n, timestamp: BigInt(now) }; },
      async readContract({ functionName, args }) {
        if (functionName === 'latestRoundData') return [phase | 200n, 2500n * 100_000_000n, 0n, BigInt(now - 30), phase | 200n];
        if (functionName === 'decimals') return 8;
        if (functionName === 'description') return 'ETH / USD';
        if (functionName === 'getRoundData') {
          const id = Number(BigInt(args[0]) & ((1n << 64n) - 1n));
          const boundary = lastStart + barSeconds;
          const updatedAt = boundary - (200 - id) * 1_800;
          const answer = BigInt(2000 + id) * 100_000_000n;
          return [BigInt(args[0]), answer, 0n, BigInt(updatedAt), BigInt(args[0])];
        }
        if (functionName === 'getPositionState') return [0n, 0n, 0n, 600_000_000n, 0n, 0n, false];
        if (functionName === 'limits') return [150_000_000n, 600_000_000n, 10_000n, 900n, 100n, 500n, 3600n, 90_000n];
        throw new Error(functionName);
      },
      async simulateContract() { return { result: [1n] }; },
      async getLogs() { return []; },
    };
    const decision = await runOnce({
      cfg,
      client,
      live: false,
      account: null,
      paths: { stopFile: '/tmp/no-agent4-stop', logFile: '/tmp/agent4-backfill-test.jsonl', lockFile: '/tmp/agent4-backfill.lock' },
      statePath: null,
      persist: false,
    });
    assert.equal(decision.bars, 18);
    assert.notEqual(decision.code, 'INSUFFICIENT_BARS');
    assert.ok(['SMA_LONG', 'SMA_FLAT', 'ALREADY_LONG', 'ALREADY_FLAT', 'HOLD_SLIPPAGE', 'HOLD_OFF_PEG', 'NO_CASH'].includes(decision.code));
    assert.notEqual(decision.code, 'BAR_ALREADY_DECIDED');
  });

  it('proceeds when ETH is fresh and USDC/USD is 58k seconds old', async () => {
    const cfg = loadStandinConfig();
    const now = 1_800_000_000;
    const phase = 1n << 64n;
    const barSeconds = cfg.trading.barSeconds;
    const lastStart = lastClosedBarStart(now, barSeconds);
    const client = {
      async getBlock() { return { number: 100n, timestamp: BigInt(now) }; },
      async readContract({ functionName, args, address }) {
        if (functionName === 'latestRoundData') {
          const usdc = String(address).toLowerCase() === String(cfg.usdcUsdFeed).toLowerCase();
          const updated = usdc ? now - 58_235 : now - 30;
          const answer = usdc ? 1n : 2000n;
          return [phase | 200n, answer * 100_000_000n, 0n, BigInt(updated), phase | 200n];
        }
        if (functionName === 'decimals') return 8;
        if (functionName === 'description') return 'feed';
        if (functionName === 'getRoundData') {
          const id = Number(BigInt(args[0]) & ((1n << 64n) - 1n));
          const updatedAt = lastStart + barSeconds - (200 - id) * 1_800;
          return [BigInt(args[0]), BigInt(2000 + id) * 100_000_000n, 0n, BigInt(updatedAt), BigInt(args[0])];
        }
        if (functionName === 'getPositionState') return [0n, 0n, 0n, 600_000_000n, 0n, 0n, false];
        if (functionName === 'limits') return [150_000_000n, 600_000_000n, 10_000n, 900n, 100n, 500n, 3600n, 90_000n];
        throw new Error(functionName);
      },
      async simulateContract() { return { result: [10n ** 15n] }; },
      async getLogs() { return []; },
    };
    const decision = await runOnce({
      cfg,
      client,
      live: false,
      account: null,
      paths: { stopFile: '/tmp/no-agent4-stop-usdc', logFile: '/tmp/agent4-usdc-age.jsonl', lockFile: '/tmp/agent4-usdc.lock' },
      statePath: null,
      persist: false,
    });
    assert.notEqual(decision.code, 'READ_FAILED');
    assert.equal(decision.bars, 18);
  });

  it('reads ETH and USDC stale limits from the trading strategy', async () => {
    const cfg = loadStandinConfig();
    const client = {
      async readContract({ functionName }) {
        if (functionName === 'limits') return [150_000_000n, 600_000_000n, 10_000n, 900n, 100n, 500n, 3600n, 90_000n];
        throw new Error(functionName);
      },
    };
    const limits = await client.readContract({ functionName: 'limits' });
    assert.equal(limits[6], 3600n);
    assert.equal(limits[7], 90_000n);
    const src = readFileSync(new URL('../scripts/agents/agent4-runner.mjs', import.meta.url), 'utf8');
    assert.match(src, /limits\[6\]/);
    assert.match(src, /limits\[7\]/);
    assert.equal(src.includes('ethStaleAfterSeconds'), false);
  });

  it('halts and flattens on a drawdown breach even when bar reads keep failing', async () => {
    const cfg = loadStandinConfig();
    const now = 1_800_000_000;
    const peak = 300n * U;
    // 6.23% below a 300 USDC peak. ETH at 2000, so held WETH marks to 281.31 USDC.
    const held = (281_310_000n * 10n ** 12n) / 2000n;
    const dir = mkdtempSync(join(tmpdir(), 'agent4-halt-'));
    const statePath = join(dir, 'agent4-state.json');
    writeFileSync(statePath, JSON.stringify({
      closes: [],
      closeSources: [],
      closeBars: [],
      lastDecidedBar: null,
      peakEquity: '1000000000000',
      navUnits: peak.toString(),
      halted: false,
      lastEquity: peak.toString(),
      lastFlowBlock: '100',
      initialized: true,
    }));
    let flattened = false;
    const client = {
      async getBlock() { return { number: 100n, timestamp: BigInt(now) }; },
      async readContract({ functionName, address }) {
        if (functionName === 'latestRoundData') {
          const usdc = String(address).toLowerCase() === String(cfg.usdcUsdFeed).toLowerCase();
          return [1n, (usdc ? 1n : 2000n) * 100_000_000n, 0n, BigInt(now - 30), 1n];
        }
        if (functionName === 'decimals') return 8;
        if (functionName === 'description') return 'feed';
        if (functionName === 'getRoundData') throw new Error('bar read failed');
        if (functionName === 'getPositionState') return [0n, held, 0n, 600_000_000n, 0n, peak, false];
        if (functionName === 'limits') return [150_000_000n, 600_000_000n, 10_000n, 900n, 100n, 500n, 3600n, 90_000n];
        throw new Error(functionName);
      },
      async simulateContract({ functionName }) {
        if (functionName === 'flattenToUSDC') flattened = true;
        return { result: [held] };
      },
      async getLogs() { return []; },
    };
    const decision = await runOnce({
      cfg,
      client,
      live: false,
      account: null,
      paths: { stopFile: join(dir, 'agent4.stop'), logFile: join(dir, 'agent4.jsonl'), lockFile: join(dir, 'lock') },
      statePath,
      persist: false,
    });
    assert.equal(decision.action, 'HALT');
    assert.equal(decision.code, 'HARD_DRAWDOWN');
    assert.equal(flattened, true);
    assert.equal(decision.flattenResult?.simulated, true);
  });

  it('retries a failed round read and marks the history incomplete if it still fails', async () => {
    let fails = 0;
    const client = {
      async readContract({ functionName }) {
        if (functionName === 'latestRoundData') return [5n, 2000n * 100_000_000n, 0n, 1_800_000_000n, 5n];
        if (functionName === 'getRoundData') {
          fails += 1;
          throw new Error('round rpc down');
        }
        throw new Error(functionName);
      },
    };
    const filled = await backfillCloses(client, 'feed', { now: 1_800_000_000, count: 18 });
    assert.equal(filled.ok, false);
    assert.equal(filled.code, 'BARS_INCOMPLETE');
    assert.ok(fails >= 3);
  });

  it('extends only the rounds since the last stored bar', async () => {
    const now = 1_800_000_000;
    const barSeconds = 14_400;
    const lastStart = lastClosedBarStart(now, barSeconds);
    const phase = 1n << 64n;
    let roundReads = 0;
    const client = {
      async readContract({ functionName, args }) {
        if (functionName === 'latestRoundData') return [phase | 200n, 2500n * 100_000_000n, 0n, BigInt(now - 30), phase | 200n];
        if (functionName === 'getRoundData') {
          roundReads += 1;
          const id = Number(BigInt(args[0]) & ((1n << 64n) - 1n));
          const updatedAt = lastStart + barSeconds - (200 - id) * 1_800;
          return [BigInt(args[0]), BigInt(2000 + id) * 100_000_000n, 0n, BigInt(updatedAt), BigInt(args[0])];
        }
        throw new Error(functionName);
      },
    };
    const state = { closeBars: [lastStart - barSeconds], closes: [2000], closeSources: [BACKFILL_SOURCE] };
    const extended = await extendCloses(client, 'feed', state, { now, barSeconds });
    assert.equal(extended.ok, true);
    assert.equal(extended.bars.at(-1), lastStart);
    assert.ok(roundReads < 40);
  });

  it('since-start gas sums every trade since inception and fails closed on a missing receipt', async () => {
    const cfg = { tradingStrategy: '0x1111111111111111111111111111111111111111' };
    const logs = [
      { transactionHash: '0x' + '11'.repeat(32) },
      { transactionHash: '0x' + '22'.repeat(32) },
    ];
    const client = {
      async getLogs() { return logs; },
      async getTransactionReceipt({ hash }) {
        if (hash.endsWith('22')) return null;
        return { gasUsed: 10n, effectiveGasPrice: 2n };
      },
    };
    const missing = await gasSince(client, cfg, 1n, 10n);
    assert.equal(missing.ok, false);
    client.getTransactionReceipt = async () => ({ gasUsed: 10n, effectiveGasPrice: 2n });
    const full = await gasSince(client, cfg, 1n, 10n);
    assert.equal(full.ok, true);
    assert.equal(full.gasWei, 80n);
  });
});

describe('drawdown stop', () => {
  it('trips at 5% below peak and not at 4.99%', () => {
    const peak = 300n * U;
    assert.equal(hardDrawdownStop({ peak, equity: 285n * U, maxDrawdownBps: 500 }).tripped, true);
    assert.equal(hardDrawdownStop({ peak, equity: 285n * U + 1n, maxDrawdownBps: 500 }).tripped, false);
    assert.equal(drawdownBps(peak, 285n * U), 500n);
    // 501 / 10001 truncates to 499 bps, but the loss is still above 5%.
    assert.equal(hardDrawdownStop({ peak: 10_001n, equity: 9_500n, maxDrawdownBps: 500 }).tripped, true);
  });
  it('marks WETH at Chainlink and raises the peak', () => {
    const eq = markEquityUsdc({
      usdcUnits: 100n * U,
      wethWei: 10n ** 17n,
      ethUsd: { answer: 2000n * 10n ** 8n },
      usdcUsd: { answer: 10n ** 8n },
    });
    assert.equal(eq, 300n * U);
    assert.equal(updatePeak(200n * U, eq), 300n * U);
  });
  it('decideTrading HALTs on the hard stop before any buy', () => {
    const d = decideTrading({
      now: NOW,
      closes: Array(20).fill(1000),
      position: { idleUsdc: 285n * U, heldWeth: 0n, remainingTurnover: 10_000n * U, nextTradeTime: 0n, breakerTripped: false },
      limits: { maxTradeAbs: 2_000n * U, maxSlippageBps: 100n },
      quotes: { buyOut: 1n, sellOut: 1n, buyOracle: 1n, sellOracle: 1n },
      feeds: { ethUsd: { answer: 2000n * 10n ** 8n, decimals: 8 }, usdcUsd: { answer: 10n ** 8n, decimals: 8 } },
      tokens: { usdc: '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f', weth: '0x4200000000000000000000000000000000000006', poolFee: 500 },
      peakEquity: 300n * U,
      hardDrawdownBps: 500,
    });
    assert.equal(d.action, 'HALT');
    assert.equal(d.code, 'HARD_DRAWDOWN');
  });
});

describe('PnL math', () => {
  it('nets capital flows and gas and reports drawdown from peak', () => {
    const flows = [{ direction: 'in', amount: 300n * U }, { direction: 'out', amount: 50n * U }];
    assert.equal(netFlows(flows).net, 250n * U);
    const gas = gasToUsdc(10n ** 15n, 2000n * 10n ** 8n, 10n ** 8n); // 0.001 ETH * 2000 = 2 USDC
    assert.equal(gas, 2n * U);
    const pnl = computePnl({ equityNow: 260n * U, startEquity: 300n * U, flows: [{ direction: 'in', amount: 0n }], gasUsdc: gas, dayStartEquity: 270n * U, dayGasUsdc: gas });
    assert.equal(pnl.sinceStart, 260n * U - 300n * U - 2n * U);
    assert.equal(pnl.daily, 260n * U - 270n * U - 2n * U);
    const dd = maxDrawdownFromPeak([300n * U, 330n * U, 297n * U]);
    assert.equal(dd.peak, 330n * U);
    assert.equal(dd.maxDrawdownBps, 1000n);
  });
  it('equity is USDC plus WETH at the feeds', () => {
    assert.equal(equityUsdc({ usdcUnits: 10n * U, wethWei: 10n ** 18n, ethUsdAnswer: 1500n * 10n ** 8n, usdcUsdAnswer: 10n ** 8n }), 1510n * U);
  });
  it('formats USDC as a decimal string', () => {
    assert.equal(usdcToDecimal(300n * U), '300.000000');
    assert.equal(usdcFromDecimal('300.000000'), 300n * U);
  });
});

describe('shadow re-pricing', () => {
  it('re-prices fills at the mainnet quote and labels unreproduced testnet gains as an artifact', () => {
    const fill = shadowFill({ amountIn: 100n * U, tokenInIsUsdc: true, mainnetQuoteOut: 4n * 10n ** 16n, testnetAmountOut: 5n * 10n ** 16n });
    assert.equal(fill.shadowAmountOut, (4n * 10n ** 16n).toString());
    const eq = shadowEquityFromFills({
      startUsdc: 100n * U,
      fills: [{ amountIn: 100n * U, tokenInIsUsdc: true, shadowAmountOut: 5n * 10n ** 16n }],
      ethUsdAnswer: 2000n * 10n ** 8n,
      usdcUsdAnswer: 10n ** 8n,
    });
    assert.equal(eq, 100n * U);
    const art = labelTestnetArtifact({ testnetPnl: 20n * U, shadowPnl: 5n * U });
    assert.equal(art.label, 'testnet artifact');
    assert.equal(art.artifact, 15n * U);
    assert.match(SHADOW_APPROXIMATION, /QuoterV2/);
    const aave = aaveHoldBenchmark({ principalUsdc: 300n * U, startIndex: 10n ** 27n, currentIndex: 10n ** 27n + 10n ** 25n });
    assert.equal(aave.equity, 303n * U);
  });
});

describe('SMA baseline and runner flags', () => {
  it('goes long when the fast SMA is above the slow SMA', () => {
    const closes = [...Array(12).fill(100), ...Array(6).fill(120)];
    const d = smaTrendDecision({ closes, fast: 6, slow: 18, heldWeth: 0n });
    assert.equal(d.action, 'BUY');
  });
  it('refuses a private key on the command line and defaults to dry-run', () => {
    assert.equal(parseRunnerArgs([]).live, false);
    assert.equal(parseRunnerArgs(['--live']).live, true);
    assert.throws(() => parseRunnerArgs(['--private-key', '0xabc']), /refusing/);
    assert.throws(() => parseRunnerArgs(['--wat']), /unknown flag/);
    assert.throws(() => parseRunnerArgs(['--live', '--dry-run']), /only one/);
  });
  it('honors a stop file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vy-stop-'));
    const p = join(dir, 'stop');
    assert.equal(stopFilePresent(p), false);
    writeStopFile(p, 'HALT');
    assert.equal(stopFilePresent(p), true);
  });
  it('4h bar start is aligned', () => {
    assert.equal(lastClosedBarStart(14_400 * 10 + 10, 14_400), 14_400 * 9);
  });
});

describe('review fixes', () => {
  it('does not double-count initial funding', () => {
    const pnl = computePnl({
      equityNow: 300n * U,
      startEquity: 0n,
      flows: [{ direction: 'in', amount: 300n * U }],
      gasUsdc: 0n,
    });
    assert.equal(pnl.sinceStart, 0n);
  });
  it('daily PnL uses start-of-day equity, not the since-start baseline', () => {
    const pnl = computePnl({
      equityNow: 310n * U,
      startEquity: 0n,
      flows: [{ direction: 'in', amount: 300n * U }],
      dayStartEquity: 305n * U,
      dayFlows: [],
      dayGasUsdc: 0n,
    });
    assert.equal(pnl.sinceStart, 10n * U);
    assert.equal(pnl.daily, 5n * U);
  });
  it('a withdrawal does not look like a drawdown on the NAV index', () => {
    const before = 300n * U;
    const units = before;
    const afterFlow = applyFlowsToUnits({ equityBefore: before, units, flows: [{ direction: 'out', amount: 50n * U }] });
    const nav = navPerUnit(250n * U, afterFlow.units);
    assert.equal(drawdownBps(navPerUnit(before, units), nav), 0n);
    const deposited = applyFlowsToUnits({ equityBefore: 250n * U, units: afterFlow.units, flows: [{ direction: 'in', amount: 50n * U }] });
    const navAfterLoss = navPerUnit(270n * U, deposited.units);
    assert.ok(drawdownBps(navPerUnit(before, units), navAfterLoss) > 0n);
  });
  it('clamps maxLossBps to 0 on increases and 10 on decreases', () => {
    const up = computeTargetDebt(baseSnap(), { targetDebtBps: 8000, decreaseMaxLossBps: 50, increaseMaxLossBps: 7 });
    assert.equal(up.maxLossBps, 0n);
    const down = computeTargetDebt(baseSnap({ strategy: { currentDebt: 40_000n * U, estimatedAssets: 40_000n * U } }), { targetDebtBps: 1000, decreaseMaxLossBps: 50 });
    assert.equal(down.action, 'setTargetDebt');
    assert.ok(down.maxLossBps <= 10n);
  });
  it('treats an empty legacy revert as not applicable and a reasoned revert as an error', () => {
    assert.equal(isLegacyMissingFunction(new Error('The contract function "isShutdown" returned no data ("0x").')), true);
    assert.equal(isLegacyMissingFunction(new Error('execution reverted: paused')), false);
  });
  it('defaults stop, log, state and lock paths under the state dir', () => {
    const paths = envPaths({ HOME: '/tmp/vy-home' }, {}, 'trading4');
    assert.equal(paths.stopFile, '/tmp/vy-home/.veriyield-testnet/agent4.stop');
    assert.equal(paths.stateFile, '/tmp/vy-home/.veriyield-testnet/agent4-state.json');
    assert.equal(paths.lockFile, '/tmp/vy-home/.veriyield-testnet/signer.lock');
    const cfg = loadAgentConfig();
    assert.equal(gasFloorFor(cfg, 'rebalancer3b'), '300000000000000');
    assert.equal(gasFloorFor(cfg, 'trading4'), '1000000000000000');
  });
  it('refuses a key whose address is not the expected signer', () => {
    assert.throws(() => assertExpectedSigner({ address: '0x1111111111111111111111111111111111111111' }, '0x2222222222222222222222222222222222222222'), /does not match/);
  });
  it('serializes sends on the signer lock without overlapping', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vy-lock-'));
    const lock = join(dir, 'signer.lock');
    let active = 0;
    let maxActive = 0;
    const run = () => withSignerLock(lock, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 60));
      active -= 1;
    });
    await Promise.all([run(), run()]);
    assert.equal(maxActive, 1);
  });
  it('a held lock times out and does not send', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vy-lock-held-'));
    const lock = join(dir, 'signer.lock');
    const { spawn } = await import('node:child_process');
    const holder = spawn('python3', ['-c', `
import fcntl, sys, time
f = open(sys.argv[1], "a")
fcntl.flock(f, fcntl.LOCK_EX)
sys.stdout.write("LOCKED\\n")
sys.stdout.flush()
time.sleep(5)
`, lock], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
      holder.stdout.on('data', (d) => { if (String(d).includes('LOCKED')) resolve(); });
      holder.on('exit', () => reject(new Error('holder exited')));
    });
    let sent = false;
    try {
      await assert.rejects(
        () => withSignerLock(lock, async () => { sent = true; }, { timeoutMs: 400 }),
        (e) => e.code === 'LOCK_TIMEOUT',
      );
      assert.equal(sent, false);
    } finally {
      holder.kill('SIGKILL');
    }
  });
  it('withdrawal, deposit, and a real loss move the NAV index correctly', () => {
    const feeds = { ethUsd: { answer: 2000n * 10n ** 8n }, usdcUsd: { answer: 10n ** 8n } };
    const base = {
      now: NOW,
      closes: Array(20).fill(1000),
      limits: { maxTradeAbs: 2_000n * U, maxSlippageBps: 100n },
      quotes: { buyOut: 1n, sellOut: 1n, buyOracle: 1n, sellOracle: 1n },
      feeds: { ethUsd: { answer: 2000n * 10n ** 8n, decimals: 8 }, usdcUsd: { answer: 10n ** 8n, decimals: 8 } },
      tokens: { usdc: '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f', weth: '0x4200000000000000000000000000000000000006', poolFee: 500 },
      hardDrawdownBps: 500,
    };
    void feeds;
    const withdrawn = applyFlowsToUnits({ equityBefore: 300n * U, units: 300n * U, flows: [{ direction: 'out', amount: 50n * U }] });
    const afterWithdraw = decideTrading({
      ...base,
      position: { idleUsdc: 250n * U, heldWeth: 0n, remainingTurnover: 10_000n * U, nextTradeTime: 0n, breakerTripped: false },
      peakEquity: navPerUnit(300n * U, 300n * U),
      navUnits: withdrawn.units,
    });
    assert.notEqual(afterWithdraw.action, 'HALT');
    const deposited = applyFlowsToUnits({ equityBefore: 300n * U, units: 300n * U, flows: [{ direction: 'in', amount: 50n * U }] });
    const afterDeposit = decideTrading({
      ...base,
      position: { idleUsdc: 330n * U, heldWeth: 0n, remainingTurnover: 10_000n * U, nextTradeTime: 0n, breakerTripped: false },
      peakEquity: navPerUnit(300n * U, 300n * U),
      navUnits: deposited.units,
    });
    assert.equal(afterDeposit.action, 'HALT');
    const realLoss = decideTrading({
      ...base,
      position: { idleUsdc: 280n * U, heldWeth: 0n, remainingTurnover: 10_000n * U, nextTradeTime: 0n, breakerTripped: false },
      peakEquity: navPerUnit(300n * U, 300n * U),
      navUnits: 300n * U,
    });
    assert.equal(realLoss.action, 'HALT');
  });
  it('blockAtOrBefore stays inside a recent window and skips pruned blocks', async () => {
    const head = { number: 1_000n, timestamp: 10_000n };
    const client = {
      async getBlock({ blockTag, blockNumber }) {
        if (blockTag === 'latest') return head;
        if (blockNumber < 900n) throw new Error('pruned history unavailable');
        return { number: blockNumber, timestamp: 8_000n + blockNumber * 2n };
      },
    };
    const found = await blockAtOrBefore(client, 9_900, { windowSeconds: 400 });
    assert.ok(found);
    assert.ok(found.number >= 900n);
    assert.ok(Number(found.timestamp) <= 9_900);
  });
  it('dedupes actions by tx hash and type', () => {
    const hash = '0xabc';
    const out = dedupeActions([
      { txHash: hash, type: 'setTargetDebt' },
      { txHash: hash, type: 'setTargetDebt' },
      { txHash: hash, type: 'poke.allocate' },
    ]);
    assert.equal(out.length, 2);
  });
  it('dry-run agent 4 source does not write the stop file before flatten succeeds', () => {
    const src = readFileSync(new URL('../scripts/agents/agent4-runner.mjs', import.meta.url), 'utf8');
    assert.match(src, /FLATTEN_FAILED/);
    assert.match(src, /STATE_MISSING/);
    assert.match(src, /persist: args\.live/);
    assert.equal(src.includes("writeStopFile(paths.stopFile, 'HALT hard drawdown')"), false);
    assert.equal(existsSync('/tmp/should-not-exist-vy'), false);
  });
  it('an allocation older than 50k blocks is still a flow, not profit', async () => {
    const head = 200_000n;
    const oldBlock = head - 80_000n;
    const client = {
      async getLogs({ fromBlock, toBlock }) {
        if (oldBlock >= fromBlock && oldBlock <= toBlock) {
          return [{ blockNumber: oldBlock, transactionHash: '0xold', args: { value: 646_510_215n } }];
        }
        return [];
      },
    };
    const logs = await getLogsChunked(client, { fromBlock: head - 120_000n, toBlock: head }, { chunk: 10_000n });
    assert.equal(logs.length, 1);
    const recentOnly = await getLogsChunked(client, { fromBlock: head - 50_000n, toBlock: head }, { chunk: 10_000n });
    assert.equal(recentOnly.length, 0);
    const pnl = computePnlAgain({
      equityNow: 2_407_942_975n,
      startEquity: 1_761_447_457n,
      flows: [],
      dayStartEquity: 1_761_447_457n,
      dayFlows: [{ direction: 'in', amount: 646_510_215n }],
      dayGasUsdc: 0n,
    });
    assert.ok(pnl.daily < 0n);
    assert.ok(pnl.daily > -50_000n);
  });
  it('a failed log chunk is an error, not an empty list', async () => {
    const client = { async getLogs() { throw new Error('rpc down'); } };
    await assert.rejects(() => getLogsChunked(client, { fromBlock: 1n, toBlock: 10n }, { retries: 1 }), /log read failed/);
  });
  it('a reported loss halts, a withdrawal does not, and a failed read does not buy', () => {
    const vault = '0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2';
    const strategy = '0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd';
    const reported = evaluateSleeveMove({
      equity: 270n * U,
      equityBefore: 300n * U,
      peakNav: 1_000_000_000_000n,
      units: 300n * U,
      flows: flowsFromTransfers([], { vault, strategy }),
      maxDrawdownBps: 500,
    });
    assert.equal(reported.action, 'HALT');
    let peak = 1_000_000_000_000n;
    let units = 300n * U;
    let last = null;
    for (const equity of [295n * U, 290n * U, 284n * U]) {
      last = evaluateSleeveMove({ equity, equityBefore: 300n * U, peakNav: peak, units, flows: [], maxDrawdownBps: 500 });
      peak = last.peakNav;
      units = last.units;
    }
    assert.equal(last.action, 'HALT');
    const withdrawal = evaluateSleeveMove({
      equity: 250n * U,
      equityBefore: 300n * U,
      peakNav: 1_000_000_000_000n,
      units: 300n * U,
      flows: flowsFromTransfers([{ from: strategy, to: vault, amount: 50n * U }], { vault, strategy }),
      maxDrawdownBps: 500,
    });
    assert.notEqual(withdrawal.action, 'HALT');
    const failed = evaluateSleeveMove({ equity: 300n * U, peakNav: 1n, units: 300n * U, flows: [], readError: 'rpc down' });
    assert.equal(failed.buy, false);
    assert.equal(failed.code, 'READ_FAILED');
  });
  it('time-weights Aave principal from each funding block', () => {
    const bench = timeWeightedAave({
      startEquity: 100n * U,
      startIndex: 1_000n,
      endIndex: 1_100n,
      flows: [{ direction: 'in', amount: 50n * U, index: 1_050n }],
    });
    // 100 grows 10%; the later 50 grows from 1050 to 1100.
    assert.equal(bench.pnl, 10n * U + (50n * U * 1_100n) / 1_050n - 50n * U);
  });
  it('since-start is null without an inception snapshot and nets later principal', () => {
    const missing = sinceStartFromSnapshot({ equityNow: 1_761_429_009n, snapshot: null, flowsAfter: [] });
    assert.equal(missing.sinceStart, null);
    assert.equal(missing.reason, NO_INCEPTION);
    const mismatch = inceptionSubjectError(
      { block: '1', equity: '1', chainId: 84532, strategy: '0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd', kind: 'aave' },
      { chainId: 84532, tradingStrategy: '0x1111111111111111111111111111111111111111', aaveStrategy: '0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd' },
    );
    assert.equal(mismatch, SNAPSHOT_SUBJECT_MISMATCH);
    const standin = loadStandinConfig();
    assert.equal(standin.wantToken.toLowerCase(), '0xc941d1d805449d334b3a47e33c8f2014d27cc9b3');
    assert.equal(standin.uniswap.poolFee, 500);
    assert.equal(standin.weth.toLowerCase(), standin.wantToken.toLowerCase());
    assert.equal(loadV1().vault.toLowerCase(), '0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2');
    assert.equal(loadV1().tradingStrategy, null);
    assert.equal(standin.vault.toLowerCase(), '0xf3e8e1cbaffeaf3d5fdd21ccaab6465afc0dca95');
    assert.equal(standin.tradingStrategy.toLowerCase(), '0x3c6138a2ae8ea4e8b1da461e6e6912f507f2bb41');
    assert.equal(standin.trading.maxTradeUsdc, '150000000');
    assert.equal(standin.trading.cooldownSeconds, 900);
    assert.equal(standin.v1Vault.toLowerCase(), loadV1().vault.toLowerCase());
    const later = sinceStartFromSnapshot({
      equityNow: 300n * U,
      snapshot: { block: '10', equity: '0' },
      flowsAfter: [{ direction: 'in', amount: 300n * U }],
    });
    assert.equal(later.sinceStart, 0n);
  });
  it('since-start shadow treats later funding as capital, not a loss', () => {
    const U = 1_000_000n;
    const eth = 2_000n * 100_000_000n;
    const usdc = 100_000_000n;
    // Buy 150 USDC of WETH at 2000 USD/ETH = 0.075 WETH, then flatten back to 150 USDC.
    const shadow = shadowWindowPnl({
      startEquity: 0n,
      flows: [{ direction: 'in', amount: 300n * U }],
      fills: [
        { amountIn: 150n * U, tokenInIsUsdc: true, shadowAmountOut: 75n * 10n ** 15n },
        { amountIn: 75n * 10n ** 15n, tokenInIsUsdc: false, shadowAmountOut: 150n * U },
      ],
      ethUsdAnswer: eth,
      usdcUsdAnswer: usdc,
      gasUsdc: 0n,
    });
    assert.equal(shadow.capital, 300n * U);
    assert.equal(shadow.pnl, 0n);
    const aave = timeWeightedAave({
      startEquity: 0n,
      startIndex: 1_000n,
      endIndex: 1_001n,
      flows: [{ direction: 'in', amount: 300n * U, index: 1_000n }],
    });
    assert.ok(aave.pnl > 0n);
  });
  it('shadow and Aave comparison use the since-start window when inception exists', () => {
    const since = comparisonWindow({ inception: { block: '42' }, dayStart: 100, dayBlock: { number: 9n } });
    assert.equal(since.kind, 'since-start');
    assert.equal(since.fromBlock, 43n);
    assert.match(since.label, /since inception block 42/);
    const day = comparisonWindow({ inception: null, dayStart: 100, dayBlock: { number: 9n } });
    assert.equal(day.kind, 'utc-day');
    assert.equal(day.fromBlock, 9n);
  });
  it('shadow report accepts a null since-start PnL', () => {
    const report = shadowReport({ testnetPnl: null, shadowPnl: null, aavePnl: null });
    assert.equal(report.testnetPnlUsdc, null);
    assert.equal(report.testnetArtifactUsdc, null);
  });
  it('values a flow at the equity of its own block', () => {
    const units = applyFlowsAtBlockEquity({
      units: 300n * U,
      flows: [{ direction: 'in', amount: 50n * U, equityBefore: 270n * U }],
    });
    assert.ok(units > 300n * U);
  });
  it('trading daily report stays partial when inception is missing or a log read fails', async () => {
    const cfg = { ...loadAgentConfig(), tradingStrategy: '0x1111111111111111111111111111111111111111' };
    const head = 100_000n;
    const nowSec = 1_798_555_200;
    const client = (failLogs) => ({
      async getBlock({ blockNumber } = {}) {
        const n = blockNumber ?? head;
        return { number: n, timestamp: BigInt(nowSec) - (head - n) * 2n };
      },
      async getBlockNumber() { return head; },
      async readContract({ functionName }) {
        if (functionName === 'latestRoundData') return [1n, 2_000n * 100_000_000n, 0n, BigInt(nowSec), 1n];
        if (functionName === 'decimals') return 8;
        if (functionName === 'description') return 'feed';
        if (functionName === 'getPositionState') return [300n * U, 0n, 0n, 0n, 0n, 0n, false];
        if (functionName === 'getReserveData') return [0n, 10n ** 27n];
        if (functionName === 'totalAssets') return 300n * U;
        if (functionName === 'strategies') return [true, 0n, 300n * U];
        throw new Error('unexpected ' + functionName);
      },
      async getLogs() {
        if (failLogs) throw new Error('log chunk failed');
        return [];
      },
      async getTransactionReceipt() { return null; },
    });
    const prev = process.env.VERIYIELD_PNL_INCEPTION;
    const prevDir = process.env.VERIYIELD_STATE_DIR;
    process.env.VERIYIELD_PNL_INCEPTION = join(tmpdir(), 'missing-inception-' + Date.now() + '.json');
    process.env.VERIYIELD_STATE_DIR = join(tmpdir(), 'agent4-report-' + Date.now());
    try {
      const missing = await buildDailyReport({ cfg, sepolia: client(false), mainnet: client(false), nowMs: nowSec * 1000 });
      assert.equal(missing.pnl.sinceStartPnlUsdc, null);
      assert.equal(missing.pnl.sinceStartReason, NO_INCEPTION);
      assert.equal(missing.shadow.testnetPnlUsdc, null);
      const failed = await buildDailyReport({ cfg, sepolia: client(true), mainnet: client(true), nowMs: nowSec * 1000 });
      assert.equal(failed.partial, true);
      assert.equal(failed.pnl.dailyPnlUsdc, null);
      assert.equal(failed.pnl.sinceStartPnlUsdc, null);
      assert.equal(failed.shadow.aaveHoldPnlUsdc, null);
      assert.ok(failed.errors.length > 0);
    } finally {
      if (prev == null) delete process.env.VERIYIELD_PNL_INCEPTION;
      else process.env.VERIYIELD_PNL_INCEPTION = prev;
      if (prevDir == null) delete process.env.VERIYIELD_STATE_DIR;
      else process.env.VERIYIELD_STATE_DIR = prevDir;
    }
  });
});
