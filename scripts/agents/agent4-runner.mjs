#!/usr/bin/env node
/**
 * Agent 4 interim trading runner. Dry-run by default.
 * Decides on 4h bar closes. Quotes both directions. Hard 5% drawdown stop
 * on flow-adjusted equity. A hard stop sets persistent HALT and retries
 * flattenToUSDC until the position is flat; the stop file is written only then.
 */
import { keccak256, encodePacked, toHex } from 'viem';
import { loadStandinConfig } from './lib/loadConfig.mjs';
import { publicClientFor, walletClientFor, readFeed } from './lib/chain.js';
import { tradingAbi, quoterAbi, erc20Abi } from './lib/abis.js';
import { decideTrading } from './lib/decide4.js';
import { oracleOut } from './lib/slippage.js';
import {
  parseRunnerArgs, stopFilePresent, writeStopFile, appendLog, loadAccountFromEnv, checkGasFloor,
  envPaths, assertExpectedSigner, withSignerLock, sendAndWait, gasFloorFor,
} from './lib/runner.js';
import { lastClosedBarStart } from './lib/smaTrend.js';
import { backfillCloses, extendCloses, barsHaveGaps } from './lib/chainlinkBars.js';
import { applyFlowsToUnits, markEquityUsdc } from './lib/drawdown.js';
import { vaultStrategyTransfers } from './lib/logs.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const HELP = `agent4-runner — interim Agent 4 trading (Base Sepolia)
  default: dry-run
  --live        send executeTrade / flattenToUSDC
  --dry-run     simulate only (error if combined with --live)
  --init-state  create the persistent state file (required before the first --live run)
  --force       overwrite an existing state file or inception snapshot
  --loop
Env: VERIYIELD_AGENT_KEY_FILE, VERIYIELD_AGENT_STOP_FILE, VERIYIELD_AGENT_LOG_FILE,
     VERIYIELD_AGENT4_STATE_FILE, VERIYIELD_STATE_DIR, VERIYIELD_SIGNER_LOCK
`;

function emptyState() {
  return { closes: [], closeSources: [], closeBars: [], lastDecidedBar: null, peakEquity: null, navUnits: null, halted: false, lastEquity: null, lastFlowBlock: null, initialized: false };
}

function loadState(path) {
  if (!path || !existsSync(path)) return null;
  return { ...emptyState(), ...JSON.parse(readFileSync(path, 'utf8')) };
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

export async function sampleClose(client, cfg, state, now) {
  const barSeconds = cfg.trading.barSeconds;
  const need = cfg.trading.smaSlow ?? 18;
  const bar = lastClosedBarStart(now, barSeconds);
  const closes = state.closes ?? [];
  const bars = state.closeBars ?? [];
  const emptyOrGapped = closes.length === 0 || bars.length !== closes.length || barsHaveGaps(bars, barSeconds) || closes.length < need;
  if (!emptyOrGapped && Number(bars[bars.length - 1]) === bar) return { ...state, barsIncomplete: false };
  const filled = emptyOrGapped
    ? await backfillCloses(client, cfg.ethUsdFeed, { now, barSeconds, count: Math.max(need, 18) })
    : await extendCloses(client, cfg.ethUsdFeed, state, { now, barSeconds });
  if (!filled.ok) return { ...state, barsIncomplete: true, barsDetail: filled.detail ?? 'bar history incomplete' };
  if (emptyOrGapped) {
    return {
      ...state,
      closes: filled.closes.slice(-64),
      closeSources: filled.sources.slice(-64),
      closeBars: filled.bars.slice(-64),
      lastSampledBar: bar,
      backfillCalls: filled.calls,
      barsIncomplete: false,
    };
  }
  return {
    ...state,
    closes: [...closes, ...filled.closes].slice(-64),
    closeSources: [...(state.closeSources ?? []), ...filled.sources].slice(-64),
    closeBars: [...bars, ...filled.bars].slice(-64),
    lastSampledBar: bar,
    backfillCalls: filled.calls,
    barsIncomplete: false,
  };
}

async function flattenNow({ cfg, client, live, account, paths, pos, decision, now, sellOracle }) {
  const deadline = BigInt(now + cfg.trading.tradeDeadlineSeconds);
  const intentId = keccak256(encodePacked(['uint256', 'address', 'uint256', 'string'], [BigInt(cfg.chainId), cfg.tradingStrategy, BigInt(now), 'FLATTEN']));
  const minOut = decision.flatten?.minUsdcOut ?? (sellOracle == null ? 0n : sellOracle * 99n / 100n);
  if (pos.heldWeth === 0n) return { flat: true };
  if (!live) {
    try {
      await client.simulateContract({
        address: cfg.tradingStrategy,
        abi: tradingAbi,
        functionName: 'flattenToUSDC',
        args: [intentId, cfg.weth, minOut, cfg.uniswap.poolFee, deadline],
        account: account?.address,
      });
      return { flat: false, simulated: true };
    } catch (e) {
      const reason = e instanceof Error ? e.message.split('\n')[0] : String(e);
      appendLog(paths.logFile, { type: 'FLATTEN_FAILED', agent: 'trading4', detail: reason, live: false });
      return { flat: false, simulated: false, simError: reason };
    }
  }
  if (!account) throw new Error('--live requires VERIYIELD_AGENT_KEY_FILE');
  try {
    const sent = await withSignerLock(paths.lockFile, () => sendAndWait({
      publicClient: client,
      wallet: walletClientFor(account, cfg.rpcUrls),
      account,
      stopFile: paths.stopFile,
      logFile: paths.logFile,
      agent: 'trading4',
      chainId: cfg.chainId,
      type: 'FLATTEN',
      request: {
        address: cfg.tradingStrategy,
        abi: tradingAbi,
        functionName: 'flattenToUSDC',
        args: [intentId, cfg.weth, minOut, cfg.uniswap.poolFee, deadline],
      },
    }));
    const after = await client.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'getPositionState' });
    const held = after.heldWeth ?? after[1];
    return { flat: held === 0n, txHash: sent.hash, receipt: sent.receipt };
  } catch (e) {
    const reason = e instanceof Error ? e.message.split('\n')[0] : String(e);
    if (e?.code === 'LOCK_TIMEOUT' || e?.code === 'LOCK_UNAVAILABLE') {
      appendLog(paths.logFile, { type: 'LOCK_TIMEOUT', agent: 'trading4', detail: reason });
      throw e;
    }
    appendLog(paths.logFile, { type: 'FLATTEN_FAILED', agent: 'trading4', detail: reason, live: true });
    return { flat: false, error: reason };
  }
}

export async function runOnce({ cfg, client, live, account, paths, statePath, initState = false, persist = live }) {
  if (stopFilePresent(paths.stopFile)) {
    const ev = { type: 'STOP', agent: 'trading4', detail: 'stop file present' };
    appendLog(paths.logFile, ev);
    return ev;
  }
  if (!cfg.tradingStrategy || !cfg.vault) {
    const ev = { type: 'OFF', agent: 'trading4', code: 'TRADING_NOT_CONFIGURED', detail: 'stand-in vault or tradingStrategy is null; addresses are not set' };
    appendLog(paths.logFile, ev);
    return ev;
  }

  let state = loadState(statePath);
  if (!state) {
    if (live && !initState) {
      const ev = { type: 'REFUSE', agent: 'trading4', code: 'STATE_MISSING', detail: 'state file missing; pass --init-state before the first --live run' };
      appendLog(paths.logFile, ev);
      return ev;
    }
    state = { ...emptyState(), initialized: true };
    if (persist || initState) saveState(statePath, state);
  }

  const block = await client.getBlock();
  const now = Number(block.timestamp);
  const pin = block.number;

  let position;
  let limits;
  let ethUsd;
  let usdcUsd;
  try {
    [position, limits, ethUsd, usdcUsd] = await Promise.all([
      client.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'getPositionState', blockNumber: pin }),
      client.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'limits', blockNumber: pin }),
      readFeed(client, cfg.ethUsdFeed, pin),
      readFeed(client, cfg.usdcUsdFeed, pin),
    ]);
  } catch (e) {
    const detail = e instanceof Error ? e.message.split('\n')[0] : String(e);
    appendLog(paths.logFile, { type: 'READ_FAILED', agent: 'trading4', detail });
    return { action: 'HOLD', code: 'READ_FAILED', detail, buy: false };
  }
  const ethStaleAfter = Number(limits[6]);
  const usdcStaleAfter = Number(limits[7]);
  if (!(Number(ethUsd.answer) > 0) || !(Number(usdcUsd.answer) > 0) || !Number.isFinite(ethStaleAfter) || !Number.isFinite(usdcStaleAfter) || now - Number(ethUsd.updatedAt) > ethStaleAfter || now - Number(usdcUsd.updatedAt) > usdcStaleAfter) {
    const detail = 'latest oracle price is stale or invalid';
    appendLog(paths.logFile, { type: 'READ_FAILED', agent: 'trading4', detail });
    return { action: 'HOLD', code: 'READ_FAILED', detail, buy: false };
  }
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

  const configMaxTrade = BigInt(cfg.trading.maxTradeUsdc ?? 150_000_000);
  const tradeCap = lim.maxTradeAbs < configMaxTrade ? lim.maxTradeAbs : configMaxTrade;
  const buyAmount = pos.idleUsdc > 0n ? (pos.idleUsdc < tradeCap ? pos.idleUsdc : tradeCap) : 1_000_000n;
  const sellAmount = pos.heldWeth > 0n ? pos.heldWeth : 10n ** 15n;
  let buyOut = null;
  let sellOut = null;
  try { buyOut = await quoteExact(client, cfg.uniswap.quoterV2, cfg.asset, cfg.weth, buyAmount, cfg.uniswap.poolFee); } catch { buyOut = null; }
  try { sellOut = await quoteExact(client, cfg.uniswap.quoterV2, cfg.weth, cfg.asset, sellAmount, cfg.uniswap.poolFee); } catch { sellOut = null; }
  const feeds = { ethUsd, usdcUsd };
  const tokens = { usdc: cfg.asset, weth: cfg.weth, poolFee: cfg.uniswap.poolFee };
  const buyOracle = oracleOut({ tokenIn: cfg.asset, tokenOut: cfg.weth, amountIn: buyAmount, usdc: cfg.asset, weth: cfg.weth, ethUsd, usdcUsd });
  const sellOracle = oracleOut({ tokenIn: cfg.weth, tokenOut: cfg.asset, amountIn: sellAmount, usdc: cfg.asset, weth: cfg.weth, ethUsd, usdcUsd });

  let markedNow;
  try {
    markedNow = markEquityUsdc({ usdcUnits: pos.idleUsdc, wethWei: pos.heldWeth, ethUsd, usdcUsd });
  } catch (e) {
    const detail = e instanceof Error ? e.message.split('\n')[0] : String(e);
    appendLog(paths.logFile, { type: 'READ_FAILED', agent: 'trading4', detail });
    return { action: 'HOLD', code: 'READ_FAILED', detail, buy: false };
  }
  let flows = [];
  try {
    const head = block.number;
    const from = state.lastFlowBlock == null ? head : BigInt(state.lastFlowBlock) + 1n;
    if (from <= head) {
      flows = await vaultStrategyTransfers(client, {
        asset: cfg.asset,
        vault: cfg.vault,
        strategy: cfg.tradingStrategy,
        fromBlock: from,
        toBlock: head,
      });
    }
    state.lastFlowBlock = head.toString();
  } catch (e) {
    const detail = e instanceof Error ? e.message.split('\n')[0] : String(e);
    appendLog(paths.logFile, { type: 'READ_FAILED', agent: 'trading4', detail });
    return { action: 'HOLD', code: 'READ_FAILED', detail, buy: false };
  }
  if (state.navUnits == null) {
    state.navUnits = (markedNow > 0n ? markedNow : 1n).toString();
  } else if (flows.length) {
    const { applyFlowsAtBlockEquity } = await import('./lib/drawdown.js');
    const valued = [];
    for (const flow of flows) {
      const at = flow.blockNumber > 0n ? flow.blockNumber - 1n : flow.blockNumber;
      try {
        const positionAt = await client.readContract({ address: cfg.tradingStrategy, abi: tradingAbi, functionName: 'getPositionState', blockNumber: at });
        const ethAt = await readFeed(client, cfg.ethUsdFeed, at);
        const usdcAt = await readFeed(client, cfg.usdcUsdFeed, at);
        valued.push({
          ...flow,
          equityBefore: markEquityUsdc({
            usdcUnits: positionAt.idleUsdc ?? positionAt[0],
            wethWei: positionAt.heldWeth ?? positionAt[1],
            ethUsd: ethAt,
            usdcUsd: usdcAt,
          }),
        });
      } catch (e) {
        const detail = e instanceof Error ? e.message.split('\n')[0] : String(e);
        appendLog(paths.logFile, { type: 'READ_FAILED', agent: 'trading4', detail });
        return { action: 'HOLD', code: 'READ_FAILED', detail, buy: false };
      }
    }
    const units = applyFlowsAtBlockEquity({ units: state.navUnits, flows: valued });
    if (units != null) state.navUnits = units.toString();
  }

  // Hard stop uses the latest oracle, position, and quote. It does not wait on bar history.
  const risk = decideTrading({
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
    navUnits: state.navUnits == null ? null : BigInt(state.navUnits),
    halted: Boolean(state.halted),
    hardDrawdownBps: cfg.trading.hardDrawdownBps,
    maxSlippageBps: Math.min(cfg.trading.maxSlippageBps, Number(lim.maxSlippageBps)),
    sleeveUsdc: null,
  });
  if (risk.action !== 'HALT') {
    state = await sampleClose(client, cfg, state, now);
    if (state.barsIncomplete) {
      const ev = { action: 'HOLD', code: 'BARS_INCOMPLETE', detail: state.barsDetail ?? 'Chainlink bar history is incomplete', buy: false, equity: risk.equity?.toString?.() ?? null, peak: risk.peak?.toString?.() ?? null };
      appendLog(paths.logFile, { type: 'HOLD', agent: 'trading4', ...ev });
      if (risk.peak != null) state.peakEquity = risk.peak.toString();
      if (risk.equity != null) state.lastEquity = risk.equity.toString();
      if (persist) saveState(statePath, state);
      return ev;
    }
    if (Number(lim.cooldown) < Number(cfg.trading.cooldownSeconds ?? 900)) {
      const ev = { action: 'HOLD', code: 'LIMIT_MISMATCH', detail: 'on-chain cooldown is below the configured 900s floor', buy: false };
      appendLog(paths.logFile, { type: 'HOLD', agent: 'trading4', ...ev });
      return ev;
    }
    if (lim.maxTradeAbs > configMaxTrade) {
      const ev = { action: 'HOLD', code: 'LIMIT_MISMATCH', detail: 'on-chain maxTrade exceeds the configured 150 USDC cap', buy: false };
      appendLog(paths.logFile, { type: 'HOLD', agent: 'trading4', ...ev });
      return ev;
    }
  }

  const decision = risk.action === 'HALT' ? risk : decideTrading({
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
    navUnits: state.navUnits == null ? null : BigInt(state.navUnits),
    halted: Boolean(state.halted),
    hardDrawdownBps: cfg.trading.hardDrawdownBps,
    maxSlippageBps: Math.min(cfg.trading.maxSlippageBps, Number(lim.maxSlippageBps)),
    sleeveUsdc: null,
  });

  if (decision.action === 'HALT' && persist) {
    state.halted = true;
    if (decision.peak != null) state.peakEquity = decision.peak.toString();
    if (decision.equity != null) state.lastEquity = decision.equity.toString();
    saveState(statePath, state);
  }

  if (account) {
    const gas = await checkGasFloor(client, account.address, gasFloorFor(cfg, 'trading4'));
    if (!gas.ok) {
      decision.gasWarning = 'LOW_GAS';
      appendLog(paths.logFile, { type: 'LOW_GAS', agent: 'trading4', balance: gas.balance.toString(), floor: gas.floor.toString(), live });
      if (live) {
        decision.action = decision.action === 'HALT' ? 'HALT' : 'SKIP';
        decision.code = decision.action === 'HALT' ? decision.code : 'LOW_GAS';
        if (persist) saveState(statePath, state);
        return decision;
      }
    }
  }

  if (decision.action === 'HALT') {
    appendLog(paths.logFile, { type: 'HALT', agent: 'trading4', chainId: cfg.chainId, detail: decision.detail, equity: decision.equity?.toString?.() ?? null, peak: decision.peak?.toString?.() ?? null });
    const flat = await flattenNow({ cfg, client, live, account, paths, pos, decision, now, sellOracle });
    decision.flattenResult = flat;
    if (flat.flat && persist) {
      writeStopFile(paths.stopFile, 'HALT flattened');
      appendLog(paths.logFile, { type: 'STOP', agent: 'trading4', detail: 'position flat after HALT' });
    }
  } else {
    appendLog(paths.logFile, { type: decision.action, agent: 'trading4', code: decision.code, detail: decision.detail, live });
  }

  const deadline = BigInt(now + cfg.trading.tradeDeadlineSeconds);
  const intentId = keccak256(encodePacked(['uint256', 'address', 'uint256', 'string'], [BigInt(cfg.chainId), cfg.tradingStrategy, BigInt(now), decision.action]));

  if (decision.action === 'FLATTEN') {
    const flat = await flattenNow({ cfg, client, live, account, paths, pos, decision, now, sellOracle });
    decision.flattenResult = flat;
  } else if (decision.action === 'BUY' && decision.trade && !state.halted) {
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
      let sent;
      try {
        sent = await withSignerLock(paths.lockFile, () => sendAndWait({
        publicClient: client,
        wallet: walletClientFor(account, cfg.rpcUrls),
        account,
        stopFile: paths.stopFile,
        logFile: paths.logFile,
        agent: 'trading4',
        chainId: cfg.chainId,
        type: 'TRADE',
        request: {
          address: cfg.tradingStrategy,
          abi: tradingAbi,
          functionName: 'executeTrade',
          args: [intentId, decision.trade.tokenIn, decision.trade.tokenOut, decision.trade.amountIn, decision.trade.minAmountOut, decision.trade.poolFee, deadline],
        },
        }));
      } catch (e) {
        if (e?.code === 'LOCK_TIMEOUT' || e?.code === 'LOCK_UNAVAILABLE') {
          appendLog(paths.logFile, { type: 'LOCK_TIMEOUT', agent: 'trading4', detail: e.message });
        }
        throw e;
      }
      decision.txHash = sent.hash;
    }
  }

  if (decision.bar != null && decision.code !== 'BAR_ALREADY_DECIDED') state.lastDecidedBar = decision.bar;
  if (decision.peak != null) state.peakEquity = decision.peak.toString();
  if (decision.equity != null) state.lastEquity = decision.equity.toString();
  if (persist) saveState(statePath, state);
  decision.bars = (state.closes ?? []).length;
  decision.closeSources = state.closeSources ?? [];
  return decision;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseRunnerArgs(argv);
  if (args.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const cfg = loadStandinConfig();
  const paths = envPaths(process.env, cfg.runner, 'trading4');
  const client = publicClientFor(cfg.rpcUrls);
  const account = process.env[paths.keyFileEnv] ? loadAccountFromEnv(process.env, paths.keyFileEnv) : null;
  if (args.live && !account) throw new Error('--live requires VERIYIELD_AGENT_KEY_FILE');
  if (args.live) assertExpectedSigner(account, cfg.activity?.traderSigner, 'trader signer');
  else if (account && cfg.activity?.traderSigner) assertExpectedSigner(account, cfg.activity.traderSigner, 'trader signer');
  const statePath = paths.stateFile;
  if (args.initState) {
    if (args.dryRun) {
      process.stdout.write(JSON.stringify({ type: 'DRY_RUN', detail: 'init-state writes nothing on --dry-run' }) + '\n');
      return 0;
    }
    const { inceptionPath } = await import('./lib/inception.js');
    const snapPath = inceptionPath();
    const stateExisted = Boolean(statePath && existsSync(statePath));
    const snapExisted = existsSync(snapPath);
    if (!args.force && stateExisted) throw new Error('state file already exists; pass --force to overwrite');
    if (!args.force && snapExisted) throw new Error('inception snapshot already exists; pass --force to overwrite');
    const previousState = stateExisted ? readFileSync(statePath) : null;
    const previousSnap = snapExisted ? readFileSync(snapPath) : null;
    const rollback = async () => {
      const { unlinkSync } = await import('node:fs');
      if (previousState) writeFileSync(statePath, previousState);
      else if (statePath && existsSync(statePath)) unlinkSync(statePath);
      if (previousSnap) writeFileSync(snapPath, previousSnap);
      else if (existsSync(snapPath) && !snapExisted) unlinkSync(snapPath);
    };
    try {
      saveState(statePath, { ...emptyState(), initialized: true });
      if (cfg.tradingStrategy && cfg.vault) {
        const { initInception } = await import('./daily-report.mjs');
        await initInception({ cfg, sepolia: client, force: args.force });
      }
      const block = await client.getBlock();
      const filled = await sampleClose(client, cfg, emptyState(), Number(block.timestamp));
      if (filled.barsIncomplete || (filled.closes ?? []).length < (cfg.trading.smaSlow ?? 18)) {
        throw new Error(filled.barsDetail ?? 'bar backfill incomplete');
      }
      // Persist bars only. lastDecidedBar stays unset so the first live cycle decides.
      saveState(statePath, {
        ...emptyState(),
        initialized: true,
        closes: filled.closes,
        closeSources: filled.closeSources,
        closeBars: filled.closeBars,
        lastSampledBar: filled.lastSampledBar,
        lastDecidedBar: null,
      });
    } catch (e) {
      await rollback();
      throw e;
    }
    process.stdout.write(JSON.stringify({ type: 'INIT', bars: (loadState(statePath)?.closes ?? []).length, lastDecidedBar: null }) + '\n');
    if (!args.live) return 0;
  }
  const tick = async () => {
    const result = await runOnce({ cfg, client, live: args.live, account, paths, statePath, initState: args.initState, persist: args.live });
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
