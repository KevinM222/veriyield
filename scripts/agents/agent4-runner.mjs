#!/usr/bin/env node
/**
 * Agent 4 interim trading runner. Dry-run by default.
 * Decides on 4h bar closes. Quotes both directions. Hard 5% drawdown stop.
 *
 * Trading strategy address is config-driven and may be null (not deployed).
 */
import { keccak256, encodePacked, toHex } from 'viem';
import { loadAgentConfig } from './lib/loadConfig.js';
import { publicClientFor, walletClientFor, readFeed } from './lib/chain.js';
import { tradingAbi, quoterAbi, erc20Abi } from './lib/abis.js';
import { decideTrading } from './lib/decide4.js';
import { oracleOut } from './lib/slippage.js';
import { parseRunnerArgs, stopFilePresent, writeStopFile, appendLog, loadAccountFromEnv, checkGasFloor, envPaths } from './lib/runner.js';
import { lastClosedBarStart } from './lib/smaTrend.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const HELP = `agent4-runner — interim Agent 4 trading (Base Sepolia)
  default: dry-run
  --live     send executeTrade / flattenToUSDC
  --loop
Env: VERIYIELD_AGENT_KEY_FILE, VERIYIELD_AGENT_STOP_FILE, VERIYIELD_AGENT_LOG_FILE, VERIYIELD_AGENT4_STATE_FILE
`;

function loadState(path) {
  if (!path || !existsSync(path)) return { closes: [], lastDecidedBar: null, peakEquity: null };
  return JSON.parse(readFileSync(path, 'utf8'));
}
function saveState(path, state) {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

async function quoteExact(client, quoter, tokenIn, tokenOut, amountIn, fee) {
  if (amountIn <= 0n) return 0n;
  const { result } = await client.simulateContract({
    address: quoter,
    abi: quoterAbi,
    functionName: 'quoteExactInputSingle',
    args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }],
  });
  return result[0];
}

async function sampleClose(client, cfg, state, now) {
  const bar = lastClosedBarStart(now, cfg.trading.barSeconds);
  if (state.lastSampledBar === bar) return state;
  const eth = await readFeed(client, cfg.ethUsdFeed);
  const closes = [...(state.closes ?? []), Number(eth.answer) / 1e8].slice(-64);
  return { ...state, closes, lastSampledBar: bar };
}

export async function runOnce({ cfg, client, live, account, paths, statePath }) {
  if (stopFilePresent(paths.stopFile)) {
    const ev = { type: 'STOP', agent: 'trading4', detail: 'stop file present' };
    appendLog(paths.logFile, ev);
    return ev;
  }
  if (!cfg.tradingStrategy) {
    const ev = { type: 'OFF', agent: 'trading4', code: 'TRADING_NOT_CONFIGURED', detail: 'tradingStrategy is null; contract is not deployed' };
    appendLog(paths.logFile, ev);
    return ev;
  }

  const block = await client.getBlock();
  const now = Number(block.timestamp);
  let state = loadState(statePath);
  state = await sampleClose(client, cfg, state, now);

  const [position, limits, ethUsd, usdcUsd] = await Promise.all([
    client.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'getPositionState' }),
    client.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'limits' }),
    readFeed(client, cfg.ethUsdFeed),
    readFeed(client, cfg.usdcUsdFeed),
  ]);
  const pos = {
    idleUsdc: position.idleUsdc ?? position[0],
    heldWeth: position.heldWeth ?? position[1],
    oracleNav: position.oracleNav ?? position[2],
    remainingTurnover: position.remainingTurnover ?? position[3],
    nextTradeTime: position.nextTradeTime ?? position[4],
    highWaterMark: position.highWaterMark ?? position[5],
    breakerTripped: position.breakerTripped ?? position[6],
  };
  const lim = {
    maxTradeAbs: limits[0],
    turnoverAbs: limits[1],
    maxExposureBps: limits[2],
    cooldown: limits[3],
    maxSlippageBps: limits[4],
    maxDrawdownBps: limits[5],
  };

  const buyAmount = pos.idleUsdc > 0n ? (pos.idleUsdc < lim.maxTradeAbs ? pos.idleUsdc : lim.maxTradeAbs) : 1_000_000n;
  const sellAmount = pos.heldWeth > 0n ? pos.heldWeth : 10n ** 15n;
  let buyOut = null;
  let sellOut = null;
  try { buyOut = await quoteExact(client, cfg.uniswap.quoterV2, cfg.asset, cfg.weth, buyAmount, cfg.uniswap.poolFee); } catch { buyOut = null; }
  try { sellOut = await quoteExact(client, cfg.uniswap.quoterV2, cfg.weth, cfg.asset, sellAmount, cfg.uniswap.poolFee); } catch { sellOut = null; }
  const feeds = { ethUsd, usdcUsd };
  const tokens = { usdc: cfg.asset, weth: cfg.weth, poolFee: cfg.uniswap.poolFee };
  const buyOracle = oracleOut({ tokenIn: cfg.asset, tokenOut: cfg.weth, amountIn: buyAmount, usdc: cfg.asset, weth: cfg.weth, ethUsd, usdcUsd });
  const sellOracle = oracleOut({ tokenIn: cfg.weth, tokenOut: cfg.asset, amountIn: sellAmount, usdc: cfg.asset, weth: cfg.weth, ethUsd, usdcUsd });

  const decision = decideTrading({
    now,
    barSeconds: cfg.trading.barSeconds,
    lastDecidedBar: state.lastDecidedBar,
    closes: state.closes,
    strategyModule: cfg.trading.strategyModule,
    smaFast: cfg.trading.smaFast,
    smaSlow: cfg.trading.smaSlow,
    position: pos,
    limits: { ...lim, remainingTurnover: pos.remainingTurnover },
    quotes: { buyOut, sellOut, buyOracle, sellOracle },
    feeds,
    tokens,
    peakEquity: state.peakEquity == null ? null : BigInt(state.peakEquity),
    hardDrawdownBps: cfg.trading.hardDrawdownBps,
    maxSlippageBps: Math.min(cfg.trading.maxSlippageBps, Number(lim.maxSlippageBps)),
    sleeveUsdc: null,
  });

  state.peakEquity = decision.peak?.toString?.() ?? state.peakEquity;
  if (decision.action === 'HALT') {
    writeStopFile(paths.stopFile, 'HALT hard drawdown');
    appendLog(paths.logFile, { type: 'HALT', agent: 'trading4', chainId: cfg.chainId, detail: decision.detail, equity: decision.equity?.toString(), peak: decision.peak?.toString() });
  } else {
    appendLog(paths.logFile, { type: decision.action, agent: 'trading4', code: decision.code, detail: decision.detail, live });
  }

  const deadline = BigInt(now + cfg.trading.tradeDeadlineSeconds);
  const intentId = keccak256(encodePacked(['uint256', 'address', 'uint256', 'string'], [BigInt(cfg.chainId), cfg.tradingStrategy, BigInt(now), decision.action]));

  if (decision.action === 'HALT' || decision.action === 'FLATTEN') {
    if (pos.heldWeth > 0n) {
      const minOut = decision.flatten?.minUsdcOut ?? sellOracle * 99n / 100n;
      if (!live) {
        try {
          await client.simulateContract({
            address: cfg.tradingStrategy,
            abi: tradingAbi,
            functionName: 'flattenToUSDC',
            args: [intentId, cfg.weth, minOut, cfg.uniswap.poolFee, deadline],
            account: account?.address,
          });
          decision.simulated = true;
        } catch (e) {
          decision.simulated = false;
          decision.simError = e instanceof Error ? e.message.split('\n')[0] : String(e);
        }
      } else if (account) {
        const gas = await checkGasFloor(client, account.address, cfg.runner.gasFloorWei);
        if (!gas.ok) throw new Error('native balance below gas floor');
        const wallet = walletClientFor(account, cfg.rpcUrls);
        const hash = await wallet.writeContract({
          address: cfg.tradingStrategy,
          abi: tradingAbi,
          functionName: 'flattenToUSDC',
          args: [intentId, cfg.weth, minOut, cfg.uniswap.poolFee, deadline],
        });
        decision.txHash = hash;
        appendLog(paths.logFile, { type: 'FLATTEN', agent: 'trading4', txHash: hash, chainId: cfg.chainId });
      }
    }
  } else if (decision.action === 'BUY' && decision.trade) {
    if (!live) {
      try {
        await client.simulateContract({
          address: cfg.tradingStrategy,
          abi: tradingAbi,
          functionName: 'executeTrade',
          args: [intentId, decision.trade.tokenIn, decision.trade.tokenOut, decision.trade.amountIn, decision.trade.minAmountOut, decision.trade.poolFee, deadline],
          account: account?.address,
        });
        decision.simulated = true;
      } catch (e) {
        decision.simulated = false;
        decision.simError = e instanceof Error ? e.message.split('\n')[0] : String(e);
      }
    } else if (account) {
      const gas = await checkGasFloor(client, account.address, cfg.runner.gasFloorWei);
      if (!gas.ok) throw new Error('native balance below gas floor');
      const wallet = walletClientFor(account, cfg.rpcUrls);
      const hash = await wallet.writeContract({
        address: cfg.tradingStrategy,
        abi: tradingAbi,
        functionName: 'executeTrade',
        args: [intentId, decision.trade.tokenIn, decision.trade.tokenOut, decision.trade.amountIn, decision.trade.minAmountOut, decision.trade.poolFee, deadline],
      });
      decision.txHash = hash;
      appendLog(paths.logFile, { type: 'TRADE', agent: 'trading4', txHash: hash, chainId: cfg.chainId });
    }
  }

  if (decision.bar != null && decision.code !== 'BAR_ALREADY_DECIDED') state.lastDecidedBar = decision.bar;
  saveState(statePath, state);
  return decision;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseRunnerArgs(argv);
  if (args.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const cfg = loadAgentConfig();
  const paths = envPaths(process.env, cfg.runner);
  const client = publicClientFor(cfg.rpcUrls);
  const account = process.env[paths.keyFileEnv] ? loadAccountFromEnv(process.env, paths.keyFileEnv) : null;
  if (args.live && !account) throw new Error('--live requires VERIYIELD_AGENT_KEY_FILE');
  const statePath = process.env.VERIYIELD_AGENT4_STATE_FILE ?? null;
  const tick = async () => {
    const result = await runOnce({ cfg, client, live: args.live, account, paths, statePath });
    process.stdout.write(JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) + '\n');
  };
  if (!args.loop) {
    await tick();
    return 0;
  }
  for (;;) {
    if (stopFilePresent(paths.stopFile)) break;
    await tick();
    await new Promise((r) => setTimeout(r, 60_000));
  }
  return 0;
}

const isDirect = process.argv[1] && process.argv[1].endsWith('agent4-runner.mjs');
if (isDirect) {
  main().then((c) => process.exit(c)).catch((e) => {
    process.stderr.write(String(e?.message ?? e) + '\n');
    process.exit(1);
  });
}

void toHex;
void erc20Abi;
