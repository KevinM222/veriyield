import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeTargetDebt, computeSleeveTarget, sentinelBlocks, planAfterPoke } from '../scripts/agents/lib/target.js';
import { quoteWithinOracle, gateBothDirections, oracleOut } from '../scripts/agents/lib/slippage.js';
import { hardDrawdownStop, markEquityUsdc, updatePeak, drawdownBps } from '../scripts/agents/lib/drawdown.js';
import { computePnl, equityUsdc, gasToUsdc, maxDrawdownFromPeak, netFlows } from '../scripts/agents/lib/pnl.js';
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
});

describe('drawdown stop', () => {
  it('trips at 5% below peak and not at 4.99%', () => {
    const peak = 300n * U;
    assert.equal(hardDrawdownStop({ peak, equity: 285n * U, maxDrawdownBps: 500 }).tripped, true);
    assert.equal(hardDrawdownStop({ peak, equity: 285n * U + 1n, maxDrawdownBps: 500 }).tripped, false);
    assert.equal(drawdownBps(peak, 285n * U), 500n);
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
    const pnl = computePnl({ equityNow: 260n * U, startEquity: 300n * U, flows: [{ direction: 'in', amount: 0n }], gasUsdc: gas, dayStartEquity: 270n * U });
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
