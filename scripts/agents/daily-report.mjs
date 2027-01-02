#!/usr/bin/env node
/**
 * Daily trading PnL report. Reads chain + Chainlink only. No secrets.
 *
 *   node --experimental-strip-types scripts/agents/daily-report.mjs
 *
 * PnL = equity_end - equity_start - net_inflows - gas.
 * Daily PnL uses the equity at the last block at or before UTC midnight.
 * Aave benchmark: pool liquidityIndex at period start and end; if that read
 * fails, the v1 Aave strategy totalAssets / currentDebt growth.
 */
import { loadStandinConfig } from './lib/loadConfig.mjs';
import { publicClientFor, readFeed, chainForId } from './lib/chain.js';
import { tradingAbi, quoterAbi, guardAbi, erc20Abi, aavePoolAbi, strategyAbi, vaultAbi } from './lib/abis.js';
import { computePnl, equityUsdc, formatPnlBlock, gasToUsdc, utcDayStart } from './lib/pnl.js';
import { shadowEquityFromFills, shadowReport, aaveHoldBenchmark, SHADOW_APPROXIMATION } from './lib/shadow.js';
import { usdcToDecimal, isoFromSeconds } from './lib/units.js';
import { parseAbi } from 'viem';
import { blockAtOrBefore } from './lib/blocks.js';
import { vaultStrategyTransfers } from './lib/logs.js';
import { timeWeightedAave } from './lib/benchmark.js';
import { loadInception, saveInception, sinceStartFromSnapshot, inceptionSubjectError, snapshotSubject, NO_INCEPTION, GAS_UNKNOWN, FLOWS_INCOMPLETE, inceptionPath } from './lib/inception.js';
import { gasSince } from './lib/gas.js';
import { applyFlowsAtBlockEquity, navPerUnit, updatePeak, hardDrawdownStop } from './lib/drawdown.js';
import { defaultStateDir } from './lib/runner.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function peakPath() {
  return join(defaultStateDir(), 'agent4-peak.json');
}

function loadPeak() {
  const path = peakPath();
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

function savePeak(peak) {
  const path = peakPath();
  mkdirSync(defaultStateDir(), { recursive: true });
  writeFileSync(path, JSON.stringify(peak) + '\n');
}

/** Flow-adjusted peak, persisted, matching the runner's NAV drawdown. */
async function reportDrawdown({ cfg, sepolia, equity, eth, usdc, head, flows }) {
  const runnerStatePath = process.env.VERIYIELD_AGENT4_STATE_FILE ?? join(defaultStateDir(), 'agent4-state.json');
  let runner = null;
  if (existsSync(runnerStatePath)) {
    try { runner = JSON.parse(readFileSync(runnerStatePath, 'utf8')); } catch { runner = null; }
  }
  const saved = { ...(loadPeak() ?? {}) };
  if (runner?.peakEquity != null && (saved.peakNav == null || BigInt(runner.peakEquity) > BigInt(saved.peakNav))) saved.peakNav = runner.peakEquity;
  if (runner?.navUnits != null && saved.navUnits == null) saved.navUnits = runner.navUnits;
  if (runner?.lastFlowBlock != null && saved.lastFlowBlock == null) saved.lastFlowBlock = runner.lastFlowBlock;
  let units = saved.navUnits == null ? null : BigInt(saved.navUnits);
  let peak = saved.peakNav == null ? null : BigInt(saved.peakNav);
  const from = saved.lastFlowBlock == null ? null : BigInt(saved.lastFlowBlock) + 1n;
  const fresh = (flows ?? []).filter((f) => from == null || (f.blockNumber != null && BigInt(f.blockNumber) >= from));
  if (units == null) units = equity > 0n ? equity : 1n;
  if (fresh.length) {
    const valued = [];
    for (const flow of fresh) {
      const at = flow.blockNumber > 0n ? flow.blockNumber - 1n : flow.blockNumber;
      const ethAt = await readFeed(sepolia, cfg.ethUsdFeed, at).catch(() => eth);
      const usdcAt = await readFeed(sepolia, cfg.usdcUsdFeed, at).catch(() => usdc);
      const before = await equityAt(sepolia, cfg, at, ethAt, usdcAt);
      if (before == null) {
        const nav = navPerUnit(equity, units);
        const nextPeak = updatePeak(peak, nav);
        const current = Number(hardDrawdownStop({ peak: nextPeak, equity: nav }).drawdownBps);
        return { currentDrawdownBps: current, maxDrawdownBps: Math.max(Number(saved.worstDrawdownBps ?? 0), current), peak: nextPeak.toString() };
      }
      valued.push({ ...flow, equityBefore: before });
    }
    const next = applyFlowsAtBlockEquity({ units, flows: valued });
    if (next != null) units = next;
  }
  const nav = navPerUnit(equity, units);
  peak = updatePeak(peak, nav);
  const stop = hardDrawdownStop({ peak, equity: nav });
  const current = Number(stop.drawdownBps);
  const worst = Math.max(Number(saved.worstDrawdownBps ?? 0), current);
  savePeak({ peakNav: peak.toString(), navUnits: units.toString(), lastFlowBlock: head.toString(), worstDrawdownBps: worst });
  return { currentDrawdownBps: current, maxDrawdownBps: worst, peak: peak.toString() };
}

async function quoteMainnet(client, cfg, tokenIn, tokenOut, amountIn, blockNumber) {
  const call = {
    address: cfg.mainnetShadow.quoterV2,
    abi: quoterAbi,
    functionName: 'quoteExactInputSingle',
    args: [{ tokenIn, tokenOut, amountIn, fee: cfg.mainnetShadow.poolFee, sqrtPriceLimitX96: 0n }],
  };
  if (blockNumber != null) {
    try {
      const { result } = await client.simulateContract({ ...call, blockNumber });
      return { amountOut: result[0], pricedAt: 'fill-block' };
    } catch {
      // Public RPCs often cannot quote a historical block. Fall back to the current quote.
    }
  }
  try {
    const { result } = await client.simulateContract(call);
    return { amountOut: result[0], pricedAt: blockNumber != null ? 'latest-fallback' : 'latest' };
  } catch {
    return { amountOut: null, pricedAt: null };
  }
}

/**
 * Flow-adjusted shadow PnL. Capital that enters during the window is added to
 * the shadow starting cash before fills are applied, then subtracted again as
 * principal, matching since-start PnL.
 */
export function shadowWindowPnl({ startEquity, flows, fills, ethUsdAnswer, usdcUsdAnswer, gasUsdc = 0n }) {
  const ins = (flows ?? []).filter((f) => f.direction === 'in').reduce((a, f) => a + BigInt(f.amount), 0n);
  const outs = (flows ?? []).filter((f) => f.direction === 'out').reduce((a, f) => a + BigInt(f.amount), 0n);
  const capital = BigInt(startEquity ?? 0n) + ins;
  const marked = shadowEquityFromFills({ startUsdc: capital, fills, ethUsdAnswer, usdcUsdAnswer });
  return { capital, marked, pnl: marked - capital + outs - BigInt(gasUsdc ?? 0n) };
}

/** Shadow and Aave use the since-start window when an inception snapshot exists. */
export function comparisonWindow({ inception, dayStart, dayBlock }) {
  if (inception?.block != null) {
    return { kind: 'since-start', fromBlock: BigInt(inception.block) + 1n, label: 'since inception block ' + inception.block };
  }
  return { kind: 'utc-day', fromBlock: dayBlock?.number ?? null, label: 'UTC day starting ' + dayStart };
}

export { blockAtOrBefore };

async function readIndex(client, cfg, blockNumber) {
  if (!cfg.aavePool) return null;
  try {
    const data = await client.readContract({
      address: cfg.aavePool,
      abi: aavePoolAbi,
      functionName: 'getReserveData',
      args: [cfg.asset],
      ...(blockNumber == null ? {} : { blockNumber }),
    });
    return data[1] ?? data.liquidityIndex ?? null;
  } catch {
    return null;
  }
}

async function strategyGrowth(client, cfg, blockNumber) {
  try {
    const at = blockNumber == null ? {} : { blockNumber };
    const assets = await client.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'totalAssets', ...at });
    const params = await client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'strategies', args: [cfg.aaveStrategy], ...at });
    const debt = params[2];
    if (debt === 0n) return null;
    return (BigInt(assets) * 10n ** 27n) / BigInt(debt);
  } catch {
    return null;
  }
}

async function equityAt(client, cfg, blockNumber, eth, usdc) {
  if (!cfg.tradingStrategy || blockNumber == null) return null;
  try {
    const position = await client.readContract({
      address: cfg.tradingStrategy,
      abi: tradingAbi,
      functionName: 'getPositionState',
      blockNumber,
    });
    const idle = position.idleUsdc ?? position[0];
    const weth = position.heldWeth ?? position[1];
    return equityUsdc({ usdcUnits: idle, wethWei: weth, ethUsdAnswer: eth.answer, usdcUsdAnswer: usdc.answer });
  } catch {
    return null;
  }
}

export async function buildDailyReport({ cfg, sepolia, mainnet, nowMs = Date.now() }) {
  const now = Math.floor(nowMs / 1000);
  const eth = await readFeed(sepolia, cfg.ethUsdFeed);
  const usdc = await readFeed(sepolia, cfg.usdcUsdFeed);
  const mark = {
    price: (Number(eth.answer) / 1e8).toFixed(8),
    feed: cfg.ethUsdFeed,
    updatedAtIso: isoFromSeconds(eth.updatedAt),
    ageSeconds: now - Number(eth.updatedAt),
    usdcUsdFeed: cfg.usdcUsdFeed,
    usdcUsdUpdatedAt: isoFromSeconds(usdc.updatedAt),
  };

  const dayStart = utcDayStart(now);
  const dayBlock = await blockAtOrBefore(sepolia, dayStart).catch(() => null);
  let startIndex = dayBlock ? await readIndex(sepolia, cfg, dayBlock.number) : null;
  let endIndex = await readIndex(sepolia, cfg, null);
  let method = 'aave liquidityIndex';
  if (startIndex == null || endIndex == null) {
    startIndex = dayBlock ? await strategyGrowth(sepolia, cfg, dayBlock.number) : null;
    endIndex = await strategyGrowth(sepolia, cfg, null);
    method = 'v1 strategy totalAssets/currentDebt growth';
  }
  const dailyInputs = {
    dayStart,
    dayBlock: dayBlock?.number?.toString?.() ?? null,
    dayBlockTimestamp: dayBlock ? Number(dayBlock.timestamp) : null,
    dayStartEquity: null,
    equityNow: null,
    reason: null,
  };

  const head = await sepolia.getBlockNumber();
  const loadedInception = loadInception();
  const inceptionError = loadedInception ? inceptionSubjectError(loadedInception, cfg) : NO_INCEPTION;
  const inception = inceptionError ? null : loadedInception;

  async function periodFlows(strategy, fromBlock) {
    if (fromBlock == null) return { ok: false, flows: [], error: 'period start block unavailable' };
    const vault = strategy && cfg.tradingStrategy && String(strategy).toLowerCase() === String(cfg.tradingStrategy).toLowerCase()
      ? (cfg.tradingVault ?? cfg.vault)
      : (cfg.v1Vault ?? cfg.vault);
    if (!vault) return { ok: false, flows: [], error: 'vault address unavailable' };
    try {
      const flows = await vaultStrategyTransfers(sepolia, {
        asset: cfg.asset,
        vault,
        strategy,
        fromBlock,
        toBlock: head,
      });
      return { ok: true, flows, error: null };
    } catch (e) {
      return { ok: false, flows: [], error: e instanceof Error ? e.message.split('\n')[0] : String(e) };
    }
  }

  async function withFlowIndexes(flows) {
    const out = [];
    for (const f of flows) {
      const idx = await readIndex(sepolia, cfg, f.blockNumber);
      out.push({ ...f, index: idx });
    }
    return out;
  }

  if (!cfg.tradingStrategy) {
    const dayAssets = dayBlock
      ? await sepolia.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'totalAssets', blockNumber: dayBlock.number }).catch(() => null)
      : null;
    const nowAssets = await sepolia.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'totalAssets' }).catch(() => null);
    dailyInputs.dayStartEquity = dayAssets == null ? null : dayAssets.toString();
    dailyInputs.equityNow = nowAssets == null ? null : nowAssets.toString();
    const scanned = await periodFlows(cfg.aaveStrategy, dayBlock?.number ?? null);
    const dayFlows = scanned.ok ? scanned.flows : [];
    let pnl = null;
    let partial = !scanned.ok;
    const errors = scanned.ok ? [] : [scanned.error];
    if (!scanned.ok || dayAssets == null || nowAssets == null) {
      dailyInputs.reason = !scanned.ok ? 'flows incomplete, PnL null' : 'day-start or current Aave equity unavailable';
      pnl = {
        equityUsdc: nowAssets == null ? null : usdcToDecimal(nowAssets),
        dailyPnlUsdc: null,
        dailyPnlPct: null,
        sinceStartPnlUsdc: null,
        sinceStartPnlPct: null,
        maxDrawdownBps: null,
        dailyPnlReason: dailyInputs.reason,
        sinceStartReason: inceptionError ?? NO_INCEPTION,
      };
    } else {
      const computed = computePnl({
        equityNow: nowAssets,
        startEquity: inception?.equity != null ? BigInt(inception.equity) : dayAssets,
        flows: [],
        gasUsdc: 0n,
        dayStartEquity: dayAssets,
        dayFlows,
        dayGasUsdc: 0n,
      });
      let sinceFlows = [];
      if (inception?.block != null) {
        const sinceScan = await periodFlows(cfg.aaveStrategy, BigInt(inception.block) + 1n);
        if (!sinceScan.ok) {
          partial = true;
          errors.push(sinceScan.error);
          computed.sinceStart = null;
          computed.sinceStartReason = 'flows incomplete, PnL null';
        } else {
          sinceFlows = sinceScan.flows;
          const since = sinceStartFromSnapshot({ equityNow: nowAssets, snapshot: inception, flowsAfter: sinceFlows, gasUsdc: 0n });
          computed.sinceStart = since.sinceStart;
          computed.sinceStartReason = since.reason;
        }
      } else {
        computed.sinceStart = null;
        computed.sinceStartPct = null;
        computed.sinceStartReason = inceptionError ?? NO_INCEPTION;
      }
      pnl = formatPnlBlock(computed, mark);
      pnl.sinceStartReason = computed.sinceStartReason ?? null;
      dailyInputs.reason = null;
    }
    const indexed = scanned.ok && !partial ? await withFlowIndexes(dayFlows) : [];
    const bench = partial
      ? { pnl: null, reason: 'partial report; Aave benchmark omitted' }
      : timeWeightedAave({
          startEquity: dayAssets ?? 0n,
          startIndex,
          endIndex,
          flows: indexed,
        });
    return {
      schema: 'veriyield.trading-pnl/v1',
      generatedAt: new Date(nowMs).toISOString(),
      tradingStrategy: null,
      status: 'off',
      partial,
      errors,
      notice: 'VeriYieldBoundedTradingStrategy is not deployed. Daily PnL below is the v1 Aave strategy, net of vault transfers.',
      mark,
      dailyInputs,
      flows: dayFlows.map((f) => ({ direction: f.direction, amount: f.amount.toString(), blockNumber: f.blockNumber?.toString?.() ?? null, txHash: f.txHash ?? null })),
      pnl,
      shadow: {
        approximation: SHADOW_APPROXIMATION,
        status: 'off',
        aaveMethod: method,
        aaveStartIndex: startIndex == null ? null : startIndex.toString(),
        aaveEndIndex: endIndex == null ? null : endIndex.toString(),
        aaveHoldPnlUsdc: bench.pnl == null ? null : usdcToDecimal(bench.pnl),
        aaveReason: bench.reason,
      },
    };
  }

  const headBlock = await sepolia.getBlock({ blockTag: 'latest' });
  const position = await sepolia.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'getPositionState', blockNumber: headBlock.number });
  const idle = position.idleUsdc ?? position[0];
  const weth = position.heldWeth ?? position[1];
  const equity = equityUsdc({ usdcUnits: idle, wethWei: weth, ethUsdAnswer: eth.answer, usdcUsdAnswer: usdc.answer });

  const window = comparisonWindow({ inception, dayStart, dayBlock });
  const fromBlock = window.fromBlock;
  let tradeLogs = [];
  let flatLogs = [];
  let flows = [];
  let flowError = null;
  try {
    if (fromBlock == null) throw new Error('period start block unavailable');
    const { getLogsChunked } = await import('./lib/logs.js');
    tradeLogs = await getLogsChunked(sepolia, {
      address: cfg.tradingStrategy,
      fromBlock,
      toBlock: head,
      event: parseAbi(['event TradeExecuted(bytes32 indexed intentId, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 oracleOut)'])[0],
    });
    flatLogs = await getLogsChunked(sepolia, {
      address: cfg.tradingStrategy,
      fromBlock,
      toBlock: head,
      event: parseAbi(['event PositionFlattened(bytes32 indexed intentId, address indexed tokenIn, uint256 amountIn, uint256 usdcOut)'])[0],
    });
    flows = await vaultStrategyTransfers(sepolia, {
      asset: cfg.asset,
      vault: cfg.vault,
      strategy: cfg.tradingStrategy,
      fromBlock,
      toBlock: head,
    });
  } catch (e) {
    flowError = e instanceof Error ? e.message.split('\n')[0] : String(e);
  }
  const dayFlows = flows;

  let gasWei = 0n;
  let dayGasWei = 0n;
  const fills = [];
  for (const log of [...tradeLogs, ...flatLogs]) {
    const receipt = await sepolia.getTransactionReceipt({ hash: log.transactionHash }).catch(() => null);
    if (!receipt) {
      flowError = flowError ?? ('receipt missing for ' + log.transactionHash);
    } else {
      const g = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
      gasWei += g;
      if (dayBlock && receipt.blockNumber > dayBlock.number) dayGasWei += g;
    }
    const tokenIn = log.args.tokenIn;
    const amountIn = log.args.amountIn;
    const tokenInIsUsdc = String(tokenIn).toLowerCase() === cfg.asset.toLowerCase();
    const tokenOut = tokenInIsUsdc ? cfg.mainnetShadow.weth : cfg.mainnetShadow.usdc;
    const mainIn = tokenInIsUsdc ? cfg.mainnetShadow.usdc : cfg.mainnetShadow.weth;
    const shadowQuote = mainnet ? await quoteMainnet(mainnet, cfg, mainIn, tokenOut, amountIn, receipt?.blockNumber ?? log.blockNumber) : { amountOut: null, pricedAt: null };
    fills.push({
      amountIn,
      tokenInIsUsdc,
      testnetAmountOut: log.args.amountOut ?? log.args.usdcOut,
      shadowAmountOut: shadowQuote.amountOut,
      shadowPricedAt: shadowQuote.pricedAt,
      txHash: log.transactionHash,
    });
  }

  const dayGasUsdc = gasToUsdc(dayGasWei, eth.answer, usdc.answer);
  const startEquity = inception?.equity != null ? BigInt(inception.equity) : null;
  let sinceStartFlows = [];
  if (inception?.block != null && !flowError) {
    const sinceScan = await periodFlows(cfg.tradingStrategy, BigInt(inception.block) + 1n);
    if (!sinceScan.ok) flowError = sinceScan.error;
    else sinceStartFlows = sinceScan.flows;
    if (!flowError) {
      const gasScan = await gasSince(sepolia, cfg, BigInt(inception.block) + 1n, head);
      if (!gasScan.ok) flowError = gasScan.error;
      else gasWei = gasScan.gasWei;
    }
  }
  const gasUsdc = gasToUsdc(gasWei, eth.answer, usdc.answer);
  const dayStartEquity = dayBlock ? await equityAt(sepolia, cfg, dayBlock.number, eth, usdc) : null;
  dailyInputs.dayStartEquity = dayStartEquity == null ? null : dayStartEquity.toString();
  dailyInputs.equityNow = equity.toString();
  dailyInputs.reason = flowError ? 'flows incomplete, PnL null' : dayStartEquity == null ? 'day-start trading equity unavailable' : null;
  const pnl = computePnl({
    equityNow: equity,
    startEquity: startEquity ?? 0n,
    flows: [],
    gasUsdc: flowError ? 0n : gasUsdc,
    dayStartEquity: flowError ? null : dayStartEquity,
    dayFlows: flowError ? [] : dayFlows,
    dayGasUsdc: flowError ? 0n : dayGasUsdc,
    dailyReason: dailyInputs.reason,
  });
  if (flowError || startEquity == null) {
    pnl.sinceStart = null;
    pnl.sinceStartPct = null;
    pnl.sinceStartReason = flowError
      ? (String(flowError).includes('receipt missing') ? GAS_UNKNOWN : FLOWS_INCOMPLETE)
      : (inceptionError ?? NO_INCEPTION);
  } else {
    const since = sinceStartFromSnapshot({ equityNow: equity, snapshot: inception, flowsAfter: sinceStartFlows, gasUsdc });
    pnl.sinceStart = since.sinceStart;
    pnl.sinceStartReason = since.reason;
  }
  if (flowError) {
    pnl.daily = null;
    pnl.dailyPct = null;
  }
  const dd = await reportDrawdown({ cfg, sepolia, equity, eth, usdc, head, flows: sinceStartFlows.length ? sinceStartFlows : dayFlows });
  pnl.currentDrawdownBps = dd.currentDrawdownBps;
  pnl.maxDrawdownBps = dd.maxDrawdownBps;
  pnl.peakEquity = dd.peak;

  const shadowEq = shadowEquityFromFills({
    startUsdc: equity,
    fills: [],
    ethUsdAnswer: eth.answer,
    usdcUsdAnswer: usdc.answer,
  });
  void shadowEq;
  const windowFlows = window.kind === 'since-start' ? sinceStartFlows : flows;
  const shadowLeg = shadowWindowPnl({
    startEquity: window.kind === 'since-start' ? (startEquity ?? 0n) : 0n,
    flows: windowFlows,
    fills,
    ethUsdAnswer: eth.answer,
    usdcUsdAnswer: usdc.answer,
    gasUsdc,
  });
  const shadowPnl = shadowLeg.pnl;

  const benchStartBlock = window.kind === 'since-start' ? BigInt(inception.block) : dayBlock?.number;
  const benchStartIndex = benchStartBlock != null ? await readIndex(sepolia, cfg, benchStartBlock) : null;
  const indexedFlows = [];
  for (const f of windowFlows) indexedFlows.push({ ...f, index: await readIndex(sepolia, cfg, f.blockNumber) });
  const bench = flowError
    ? { pnl: null, reason: 'partial report; Aave benchmark omitted' }
    : timeWeightedAave({
      startEquity: window.kind === 'since-start' ? (startEquity ?? 0n) : (dayStartEquity ?? 0n),
      startIndex: benchStartIndex ?? startIndex,
      endIndex,
      flows: indexedFlows,
    });
  const aave = { pnl: bench.pnl, note: bench.reason ?? 'time-weighted Aave index from each flow block' };
  aave.note = method + '; ' + aave.note + '; window ' + window.label;
  const shadow = shadowReport({ testnetPnl: pnl.sinceStart, shadowPnl: flowError ? null : shadowPnl, aavePnl: aave.pnl });
  shadow.window = window.label;
  shadow.pricedAt = fills.some((f) => f.shadowPricedAt === 'fill-block') ? 'fill-block' : (fills.length ? 'latest-fallback' : 'none');
  shadow.aaveMethod = method;
  shadow.aaveStartIndex = startIndex == null ? null : startIndex.toString();
  shadow.aaveEndIndex = endIndex == null ? null : endIndex.toString();

  return {
    schema: 'veriyield.trading-pnl/v1',
    generatedAt: new Date(nowMs).toISOString(),
    tradingStrategy: cfg.tradingStrategy,
    status: 'live',
    mark,
    balances: { usdc: usdcToDecimal(idle), wethWei: weth.toString() },
    dailyInputs,
    partial: Boolean(flowError),
    errors: flowError ? [flowError] : [],
    flows: dayFlows.map((f) => ({ direction: f.direction, amount: f.amount.toString(), blockNumber: f.blockNumber?.toString?.() ?? null })),
    pnl: formatPnlBlock(pnl, mark),
    shadow,
    fills: fills.map((f) => ({ txHash: f.txHash, amountIn: f.amountIn.toString(), shadowAmountOut: f.shadowAmountOut?.toString() ?? null })),
  };
}


export async function initInception({ cfg, sepolia, force = false, dryRun = false }) {
  if (dryRun) return { written: false, reason: 'dry-run writes nothing' };
  const block = await sepolia.getBlock({ blockTag: 'latest' });
  const subject = snapshotSubject(cfg);
  const strategy = subject.strategy;
  let equity;
  if (cfg.tradingStrategy) {
    const position = await sepolia.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'getPositionState', blockNumber: block.number });
    const eth = await readFeed(sepolia, cfg.ethUsdFeed);
    const usdc = await readFeed(sepolia, cfg.usdcUsdFeed);
    equity = equityUsdc({
      usdcUnits: position.idleUsdc ?? position[0],
      wethWei: position.heldWeth ?? position[1],
      ethUsdAnswer: eth.answer,
      usdcUsdAnswer: usdc.answer,
    });
  } else {
    equity = await sepolia.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'totalAssets' });
  }
  const snapshot = {
    block: block.number.toString(),
    equity: equity.toString(),
    strategy,
    chainId: subject.chainId,
    kind: subject.kind,
    createdAt: new Date().toISOString(),
  };
  saveInception(snapshot, inceptionPath(), { force });
  return { path: inceptionPath(), snapshot };
}

export async function main(argv = process.argv.slice(2)) {
  const cfg = loadStandinConfig();
  const sepolia = publicClientFor(cfg.rpcUrls);
  if (argv.includes('--init-inception')) {
    const created = await initInception({ cfg, sepolia, force: argv.includes('--force'), dryRun: argv.includes('--dry-run') });
    process.stdout.write(JSON.stringify(created, null, 2) + '\n');
    return;
  }
  const mainnet = publicClientFor(cfg.mainnetShadow.rpcUrls, chainForId(8453));
  const report = await buildDailyReport({ cfg, sepolia, mainnet });
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

const isDirect = process.argv[1] && process.argv[1].endsWith('daily-report.mjs');
if (isDirect) {
  main().catch((e) => {
    process.stderr.write(String(e?.message ?? e) + '\n');
    process.exit(1);
  });
}

void erc20Abi;
void guardAbi;
