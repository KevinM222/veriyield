#!/usr/bin/env node
/**
 * Daily trading PnL report. Reads chain + Chainlink only. No secrets.
 *
 *   node --experimental-strip-types scripts/agents/daily-report.mjs
 */
import { loadAgentConfig } from './lib/loadConfig.js';
import { publicClientFor, readFeed, chainForId } from './lib/chain.js';
import { tradingAbi, quoterAbi, guardAbi, erc20Abi } from './lib/abis.js';
import { computePnl, equityUsdc, formatPnlBlock, maxDrawdownFromPeak, gasToUsdc } from './lib/pnl.js';
import { shadowEquityFromFills, shadowReport, aaveHoldBenchmark, SHADOW_APPROXIMATION } from './lib/shadow.js';
import { usdcToDecimal, isoFromSeconds } from './lib/units.js';
import { parseAbi } from 'viem';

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

  if (!cfg.tradingStrategy) {
    return {
      schema: 'veriyield.trading-pnl/v1',
      generatedAt: new Date(nowMs).toISOString(),
      tradingStrategy: null,
      status: 'off',
      notice: 'VeriYieldBoundedTradingStrategy is not deployed; PnL is unavailable.',
      mark,
      pnl: null,
      shadow: { approximation: SHADOW_APPROXIMATION, status: 'off' },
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
  for (const log of allocLogs) {
    if (String(log.args.strategy).toLowerCase() !== String(cfg.tradingStrategy).toLowerCase()) continue;
    const oldD = log.args.oldDebt;
    const newD = log.args.newDebt;
    if (newD > oldD) flows.push({ direction: 'in', amount: newD - oldD });
    else flows.push({ direction: 'out', amount: oldD - newD });
  }

  let gasWei = 0n;
  const fills = [];
  for (const log of [...tradeLogs, ...flatLogs]) {
    const receipt = await sepolia.getTransactionReceipt({ hash: log.transactionHash }).catch(() => null);
    if (receipt) gasWei += receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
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
  const startEquity = flows.filter((f) => f.direction === 'in').reduce((a, f) => a + f.amount, 0n) || equity;
  const pnl = computePnl({ equityNow: equity, startEquity, flows, gasUsdc, dayStartEquity: startEquity });
  const dd = maxDrawdownFromPeak([startEquity, equity]);
  pnl.maxDrawdownBps = Number(dd.maxDrawdownBps);

  const shadowEq = shadowEquityFromFills({
    startUsdc: startEquity,
    fills,
    ethUsdAnswer: eth.answer,
    usdcUsdAnswer: usdc.answer,
  });
  const shadowPnl = shadowEq - startEquity - gasUsdc;
  const aave = aaveHoldBenchmark({ principalUsdc: startEquity, startIndex: null, currentIndex: null });
  const shadow = shadowReport({ testnetPnl: pnl.sinceStart, shadowPnl, aavePnl: aave.pnl });

  return {
    schema: 'veriyield.trading-pnl/v1',
    generatedAt: new Date(nowMs).toISOString(),
    tradingStrategy: cfg.tradingStrategy,
    status: 'live',
    mark,
    balances: { usdc: usdcToDecimal(idle), wethWei: weth.toString() },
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
