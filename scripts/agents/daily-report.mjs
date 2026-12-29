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
import { loadAgentConfig } from './lib/loadConfig.js';
import { publicClientFor, readFeed, chainForId } from './lib/chain.js';
import { tradingAbi, quoterAbi, guardAbi, erc20Abi, aavePoolAbi, strategyAbi, vaultAbi } from './lib/abis.js';
import { computePnl, equityUsdc, formatPnlBlock, maxDrawdownFromPeak, gasToUsdc, utcDayStart } from './lib/pnl.js';
import { shadowEquityFromFills, shadowReport, aaveHoldBenchmark, SHADOW_APPROXIMATION } from './lib/shadow.js';
import { usdcToDecimal, isoFromSeconds } from './lib/units.js';
import { parseAbi } from 'viem';
import { blockAtOrBefore } from './lib/blocks.js';

async function quoteMainnet(client, cfg, tokenIn, tokenOut, amountIn) {
  try {
    const { result } = await client.simulateContract({
      address: cfg.mainnetShadow.quoterV2,
      abi: quoterAbi,
      functionName: 'quoteExactInputSingle',
      args: [{ tokenIn, tokenOut, amountIn, fee: cfg.mainnetShadow.poolFee, sqrtPriceLimitX96: 0n }],
    });
    return result[0];
  } catch {
    return null;
  }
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

  if (!cfg.tradingStrategy) {
    const principal = await strategyGrowth(sepolia, cfg, null);
    void principal;
    const dayAssets = dayBlock
      ? await sepolia.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'totalAssets', blockNumber: dayBlock.number }).catch(() => null)
      : null;
    const nowAssets = await sepolia.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'totalAssets' }).catch(() => null);
    dailyInputs.dayStartEquity = dayAssets == null ? null : dayAssets.toString();
    dailyInputs.equityNow = nowAssets == null ? null : nowAssets.toString();
    dailyInputs.reason = 'trading strategy is not deployed; day-start and current inputs are the v1 Aave strategy totalAssets at the day block and at head';
    const aave = aaveHoldBenchmark({ principalUsdc: dayAssets ?? 0n, startIndex, currentIndex: endIndex });
    return {
      schema: 'veriyield.trading-pnl/v1',
      generatedAt: new Date(nowMs).toISOString(),
      tradingStrategy: null,
      status: 'off',
      notice: 'VeriYieldBoundedTradingStrategy is not deployed; trading PnL is unavailable.',
      mark,
      dailyInputs,
      pnl: null,
      shadow: {
        approximation: SHADOW_APPROXIMATION,
        status: 'off',
        aaveMethod: method,
        aaveStartIndex: startIndex == null ? null : startIndex.toString(),
        aaveEndIndex: endIndex == null ? null : endIndex.toString(),
        aaveHoldPnlUsdc: aave.pnl == null ? null : usdcToDecimal(aave.pnl),
      },
    };
  }

  const position = await sepolia.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'getPositionState' });
  const idle = position.idleUsdc ?? position[0];
  const weth = position.heldWeth ?? position[1];
  const equity = equityUsdc({ usdcUnits: idle, wethWei: weth, ethUsdAnswer: eth.answer, usdcUsdAnswer: usdc.answer });

  const lookback = BigInt(cfg.activity.logLookbackBlocks);
  const head = await sepolia.getBlockNumber();
  const fromBlock = head > lookback ? head - lookback : 0n;
  const tradeLogs = await sepolia.getLogs({
    address: cfg.tradingStrategy,
    fromBlock,
    toBlock: head,
    event: parseAbi(['event TradeExecuted(bytes32 indexed intentId, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 oracleOut)'])[0],
  }).catch(() => []);
  const flatLogs = await sepolia.getLogs({
    address: cfg.tradingStrategy,
    fromBlock,
    toBlock: head,
    event: parseAbi(['event PositionFlattened(bytes32 indexed intentId, address indexed tokenIn, uint256 amountIn, uint256 usdcOut)'])[0],
  }).catch(() => []);
  const allocLogs = await sepolia.getLogs({
    address: cfg.guard,
    fromBlock,
    toBlock: head,
    event: parseAbi(['event AllocationExecuted(address indexed strategy, uint256 oldDebt, uint256 newDebt)'])[0],
  }).catch(() => []);

  const flows = [];
  const dayFlows = [];
  for (const log of allocLogs) {
    if (String(log.args.strategy).toLowerCase() !== String(cfg.tradingStrategy).toLowerCase()) continue;
    const oldD = log.args.oldDebt;
    const newD = log.args.newDebt;
    const flow = newD > oldD ? { direction: 'in', amount: newD - oldD, blockNumber: log.blockNumber } : { direction: 'out', amount: oldD - newD, blockNumber: log.blockNumber };
    flows.push(flow);
    if (dayBlock && log.blockNumber > dayBlock.number) dayFlows.push(flow);
  }

  let gasWei = 0n;
  let dayGasWei = 0n;
  const fills = [];
  for (const log of [...tradeLogs, ...flatLogs]) {
    const receipt = await sepolia.getTransactionReceipt({ hash: log.transactionHash }).catch(() => null);
    if (receipt) {
      const g = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
      gasWei += g;
      if (dayBlock && receipt.blockNumber > dayBlock.number) dayGasWei += g;
    }
    const tokenIn = log.args.tokenIn;
    const amountIn = log.args.amountIn;
    const tokenInIsUsdc = String(tokenIn).toLowerCase() === cfg.asset.toLowerCase();
    const tokenOut = tokenInIsUsdc ? cfg.mainnetShadow.weth : cfg.mainnetShadow.usdc;
    const mainIn = tokenInIsUsdc ? cfg.mainnetShadow.usdc : cfg.mainnetShadow.weth;
    const shadowOut = mainnet ? await quoteMainnet(mainnet, cfg, mainIn, tokenOut, amountIn) : null;
    fills.push({
      amountIn,
      tokenInIsUsdc,
      testnetAmountOut: log.args.amountOut ?? log.args.usdcOut,
      shadowAmountOut: shadowOut,
      txHash: log.transactionHash,
    });
  }

  const gasUsdc = gasToUsdc(gasWei, eth.answer, usdc.answer);
  const dayGasUsdc = gasToUsdc(dayGasWei, eth.answer, usdc.answer);
  // Window starts before any funding, so equity_start is 0 and the funding inflow is subtracted once.
  const startEquity = 0n;
  const dayStartEquity = dayBlock ? await equityAt(sepolia, cfg, dayBlock.number, eth, usdc) : null;
  dailyInputs.dayStartEquity = dayStartEquity == null ? null : dayStartEquity.toString();
  dailyInputs.equityNow = equity.toString();
  dailyInputs.reason = dayStartEquity == null ? 'day-start trading equity unavailable' : null;
  const pnl = computePnl({
    equityNow: equity,
    startEquity,
    flows,
    gasUsdc,
    dayStartEquity,
    dayFlows,
    dayGasUsdc,
    dailyReason: dailyInputs.reason,
  });
  const dd = maxDrawdownFromPeak([startEquity, equity]);
  pnl.maxDrawdownBps = Number(dd.maxDrawdownBps);

  const shadowEq = shadowEquityFromFills({
    startUsdc: equity,
    fills: [],
    ethUsdAnswer: eth.answer,
    usdcUsdAnswer: usdc.answer,
  });
  void shadowEq;
  const shadowMarked = shadowEquityFromFills({
    startUsdc: flows.filter((f) => f.direction === 'in').reduce((a, f) => a + f.amount, 0n),
    fills,
    ethUsdAnswer: eth.answer,
    usdcUsdAnswer: usdc.answer,
  });
  const funded = flows.filter((f) => f.direction === 'in').reduce((a, f) => a + f.amount, 0n);
  const withdrawn = flows.filter((f) => f.direction === 'out').reduce((a, f) => a + f.amount, 0n);
  const shadowPnl = shadowMarked - funded + withdrawn - gasUsdc;

  const fundedToday = dayFlows.filter((f) => f.direction === 'in').reduce((a, f) => a + f.amount, 0n);
  const withdrawnToday = dayFlows.filter((f) => f.direction === 'out').reduce((a, f) => a + f.amount, 0n);
  const basePrincipal = dayStartEquity == null ? 0n : dayStartEquity;
  // A sleeve funded during the day has a zero day-start equity. Use the post-funding principal.
  const principal = basePrincipal > 0n ? basePrincipal : (fundedToday > withdrawnToday ? fundedToday - withdrawnToday : funded);
  const aave = aaveHoldBenchmark({ principalUsdc: principal, startIndex, currentIndex: endIndex });
  aave.note = method + '; ' + aave.note;
  const shadow = shadowReport({ testnetPnl: pnl.sinceStart, shadowPnl, aavePnl: aave.pnl });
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
    pnl: formatPnlBlock(pnl, mark),
    shadow,
    fills: fills.map((f) => ({ txHash: f.txHash, amountIn: f.amountIn.toString(), shadowAmountOut: f.shadowAmountOut?.toString() ?? null })),
  };
}

export async function main() {
  const cfg = loadAgentConfig();
  const sepolia = publicClientFor(cfg.rpcUrls);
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
