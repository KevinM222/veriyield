/**
 * Live Base Sepolia v1 agent activity. Read-only: eth_call, eth_getLogs, receipts.
 * No keys, no box files, no simulated v2 vault.
 */
import { createPublicClient, http, fallback, parseAbi } from 'viem';
import { baseSepolia } from 'viem/chains';
import { ACTIVITY_SCHEMA, parseActivityQuery, selectEntries } from '../../../../cre/peg-rate-verification/agentActivity';
import { evaluateSentinel } from '../../../../cre/peg-rate-verification/sentinel';
import { loadAgentsConfig } from './v1Config';
import { vaultAbi, strategyAbi, guardAbi, keeperAbi, feedAbi, hookAbi, guardianAbi, seqAbi, tradingAbi } from '../../../../scripts/agents/lib/abis.js';
import { isLegacyMissingFunction, readConfigs } from '../../../../scripts/agents/lib/chain.js';
import { equityUsdc, computePnl, formatPnlBlock, gasToUsdc, maxDrawdownFromPeak } from '../../../../scripts/agents/lib/pnl.js';
import { usdcToDecimal, isoFromSeconds, isoFromMs } from '../../../../scripts/agents/lib/units.js';
import { sentinelPolicyFromConfig } from '../../../../scripts/agents/lib/sentinelV1.js';
import { dedupeActions, deriveAgentStatus, isKeeperAction, isRebalancer3bAction, isTradingAction, latestActionTimeSec } from './attribution';

const flowCache = { day: null, block: null, flows: null, checkpoint: null, expires: 0 };

async function cachedDayFlows(chain, cfg, nowSec, head) {
  const nowMs = Date.now();
  const { utcDayStart } = await import('../../../../scripts/agents/lib/pnl.js');
  const { blockAtOrBefore } = await import('../../../../scripts/agents/lib/blocks.js');
  const { vaultStrategyTransfers } = await import('../../../../scripts/agents/lib/logs.js');
  const day = utcDayStart(nowSec);
  if (flowCache.day === day && flowCache.expires > nowMs && flowCache.flows) {
    if (flowCache.checkpoint != null && flowCache.checkpoint < head) {
      const more = await vaultStrategyTransfers(chain, {
        asset: cfg.asset,
        vault: cfg.vault,
        strategy: cfg.tradingStrategy ?? cfg.aaveStrategy,
        fromBlock: flowCache.checkpoint + 1n,
        toBlock: head,
      });
      flowCache.flows = [...flowCache.flows, ...more];
      flowCache.checkpoint = head;
    }
    return { dayBlock: flowCache.block, flows: flowCache.flows };
  }
  const dayBlock = await blockAtOrBefore(chain, utcDayStart(nowSec));
  if (!dayBlock) throw new Error('day-start block unavailable');
  const flows = await vaultStrategyTransfers(chain, {
    asset: cfg.asset,
    vault: cfg.vault,
    strategy: cfg.tradingStrategy ?? cfg.aaveStrategy,
    fromBlock: dayBlock.number,
    toBlock: head,
  });
  flowCache.day = day;
  flowCache.block = dayBlock;
  flowCache.flows = flows;
  flowCache.checkpoint = head;
  flowCache.expires = nowMs + 60_000;
  return { dayBlock, flows };
}

export const ACTIVITY_NOTICE_V1 =
  'Current on-chain state of the live Base Sepolia v1 vault, computed at read time. lastActions come from chain logs and receipts for the configured contracts. This is not a persisted audit history.';

const ALLOC_EVENT = parseAbi(['event AllocationExecuted(address indexed strategy, uint256 oldDebt, uint256 newDebt)'])[0];
const ALLOC_REQ = parseAbi(['event AllocationRequested(address indexed caller, address indexed strategy, uint256 target, uint256 maxLossBps)'])[0];
const KEEPER_REPORTED = parseAbi(['event Reported()'])[0];
const KEEPER_ALLOC = parseAbi(['event Allocated(uint256 oldDebt, uint256 newDebt)'])[0];
const TRADE_EVENT = parseAbi(['event TradeExecuted(bytes32 indexed intentId, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 oracleOut)'])[0];
const FLAT_EVENT = parseAbi(['event PositionFlattened(bytes32 indexed intentId, address indexed tokenIn, uint256 amountIn, uint256 usdcOut)'])[0];

function clientFrom(transport, cfg) {
  if (transport?.publicClient) return transport.publicClient;
  if (transport?.evmCall) {
    return {
      async read(address, abi, functionName, args, blockTag = 'latest') {
        const { encodeFunctionData, decodeFunctionResult } = await import('viem');
        const data = encodeFunctionData({ abi, functionName, args });
        const raw = await transport.evmCall(cfg.chainName, address, data, blockTag);
        return decodeFunctionResult({ abi, functionName, data: raw });
      },
      getBlock: transport.getBlock ?? (async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)), number: 1n })),
      getBlockNumber: transport.getBlockNumber ?? (async () => 1n),
      getLogs: transport.getLogs ?? (async () => { throw new Error('getLogs unavailable'); }),
      getTransactionReceipt: transport.getTransactionReceipt ?? (async () => null),
      getTransaction: transport.getTransaction ?? (async () => null),
    };
  }
  const urls = cfg.rpcUrls.map((u) => http(u, { timeout: 8_000 }));
  const pc = createPublicClient({ chain: baseSepolia, transport: urls.length > 1 ? fallback(urls) : urls[0] });
  return {
    read: (address, abi, functionName, args, blockNumber) => pc.readContract({ address, abi, functionName, args, ...(blockNumber == null ? {} : { blockNumber }) }),
    getBlock: (args) => pc.getBlock(args ?? { blockTag: 'latest' }),
    getBlockNumber: () => pc.getBlockNumber(),
    getLogs: (args) => pc.getLogs(args),
    getTransactionReceipt: (args) => pc.getTransactionReceipt(args),
    getTransaction: (args) => pc.getTransaction(args),
    _pc: pc,
  };
}

async function safe(fn) {
  try {
    return { ok: true, v: await fn() };
  } catch (e) {
    return { ok: false, e: e instanceof Error ? e.message.split('\n')[0] : String(e) };
  }
}

async function logsFor(chain, address, event, fromBlock, toBlock, chunk = 9000n) {
  const out = [];
  const errors = [];
  const step = BigInt(chunk);
  for (let start = fromBlock; start <= toBlock; start += step) {
    const end = start + step - 1n > toBlock ? toBlock : start + step - 1n;
    const r = await safe(() => chain.getLogs({ address, event, fromBlock: start, toBlock: end }));
    if (r.ok) out.push(...r.v);
    else errors.push(r.e);
  }
  return { logs: out, errors };
}

async function txParties(chain, hash, receipt) {
  let from = receipt?.from ?? null;
  let to = receipt?.to ?? null;
  if ((!from || !to) && hash && chain.getTransaction) {
    const tx = await safe(() => chain.getTransaction({ hash }));
    if (tx.ok && tx.v) {
      from = from ?? tx.v.from ?? null;
      to = to ?? tx.v.to ?? null;
    }
  }
  return { from, to };
}

async function actionFromLog(chain, log, type, chainId) {
  const errors = [];
  let time = null;
  const receiptR = await safe(() => chain.getTransactionReceipt({ hash: log.transactionHash }));
  const receipt = receiptR.ok ? receiptR.v : null;
  if (!receiptR.ok) errors.push('receipt ' + (log.transactionHash ?? '') + ': ' + receiptR.e);
  else if (!receipt) errors.push('receipt ' + (log.transactionHash ?? '') + ': missing');
  const parties = await txParties(chain, log.transactionHash, receipt);
  const block = log.blockNumber != null ? await safe(() => chain.getBlock({ blockNumber: log.blockNumber })) : { ok: false, e: 'missing block number' };
  if (block.ok) time = isoFromSeconds(block.v.timestamp);
  else errors.push('block ' + (log.blockNumber ?? '') + ': ' + (block.e ?? 'unreadable'));
  return {
    type,
    time,
    chainId,
    txHash: log.transactionHash ?? null,
    blockNumber: log.blockNumber != null ? log.blockNumber.toString() : null,
    gasUsed: receipt?.gasUsed != null ? receipt.gasUsed.toString() : null,
    from: parties.from,
    to: parties.to,
    caller: log.args?.caller ?? null,
    readErrors: errors,
  };
}


const REPORTER_LAST_REPORT_ABI = parseAbi(['function lastReport(address) view returns (uint256)']);

function actionScanCache() {
  const root = globalThis;
  if (!root.__veriyieldAgentActionScan) root.__veriyieldAgentActionScan = {};
  return root.__veriyieldAgentActionScan;
}

function configFlag(cfg, names) {
  for (const name of names) {
    const parts = name.split('.');
    let cur = cfg;
    for (const part of parts) cur = cur?.[part];
    if (typeof cur === 'boolean') return cur;
  }
  return null;
}

async function blockTimestamp(chain, blockNumber) {
  const block = await chain.getBlock({ blockNumber });
  return Number(block.timestamp);
}

/** Earliest block whose timestamp is still inside the live window, using block timestamps. */
async function windowStartBlock(chain, head, nowSec, windowSeconds) {
  const target = Number(nowSec) - Number(windowSeconds);
  let lo = 0n;
  let hi = head;
  let best = head;
  // Bound the search by an estimate, then binary search.
  try {
    const sampleNumber = head > 100n ? head - 100n : 0n;
    const sampleTs = sampleNumber === head ? nowSec : await blockTimestamp(chain, sampleNumber);
    const spanBlocks = head > sampleNumber ? Number(head - sampleNumber) : 1;
    const observed = spanBlocks > 0 ? (Number(nowSec) - Number(sampleTs)) / spanBlocks : 2;
    const blockSeconds = observed > 0 ? observed : 2;
    const estimate = BigInt(Math.ceil(Number(windowSeconds) / blockSeconds) + 200);
    lo = head > estimate ? head - estimate : 0n;
  } catch {
    lo = 0n;
  }
  for (let i = 0; i < 8; i++) {
    if (lo === 0n) break;
    const ts = await blockTimestamp(chain, lo);
    if (ts <= target) break;
    const span = head - lo;
    lo = lo > span ? lo - span : 0n;
  }
  while (lo <= hi) {
    const mid = (lo + hi) / 2n;
    const ts = await blockTimestamp(chain, mid);
    if (ts >= target) {
      best = mid;
      if (mid === 0n) break;
      hi = mid - 1n;
    } else {
      lo = mid + 1n;
    }
  }
  return best;
}

async function logsInRange(chain, address, event, fromBlock, toBlock) {
  if (fromBlock > toBlock) return { logs: [], error: null };
  try {
    const logs = await chain.getLogs({ address, event, fromBlock, toBlock });
    return { logs: logs ?? [], error: null };
  } catch (e) {
    return { logs: [], error: e instanceof Error ? e.message.split('\n')[0] : String(e) };
  }
}

async function collectChunkActions(chain, specs, fromBlock, toBlock, cfg, match) {
  const found = [];
  const errors = [];
  for (const spec of specs) {
    const got = await logsInRange(chain, spec.address, spec.event, fromBlock, toBlock);
    if (got.error) errors.push(got.error);
    for (const log of got.logs) found.push({ log, type: spec.type });
  }
  found.sort((a, b) => Number((b.log.blockNumber ?? 0n) - (a.log.blockNumber ?? 0n)));
  const actions = [];
  for (const item of found) {
    const action = await actionFromLog(chain, item.log, item.type, cfg.chainId);
    const readErrors = action.readErrors ?? [];
    delete action.readErrors;
    errors.push(...readErrors);
    if (match(action)) actions.push(action);
  }
  return { actions: dedupeActions(actions), errors };
}

/**
 * Scan backward from head in chunk-sized ranges and stop at the first matching action.
 * The scan is capped at windowStart, which is derived from block timestamps.
 */
async function scanLatestAction(chain, {
  specs,
  match,
  cfg,
  head,
  windowStart,
  chunk,
  cacheKey,
  hintBlock = null,
}) {
  const cache = actionScanCache();
  const cached = cache[cacheKey];
  const errors = [];
  let complete = true;
  let reason = null;

  if (cached?.block != null && cached.block <= head && cached.block >= windowStart && cached.action) {
    const forward = await collectChunkActions(chain, specs, cached.block, head, cfg, match);
    errors.push(...forward.errors);
    if (forward.errors.length === 0 && forward.actions.length > 0) {
      const latest = forward.actions[0];
      cache[cacheKey] = { block: BigInt(latest.blockNumber), action: latest };
      return { actions: forward.actions.slice(0, 10), complete: true, reason: null, errors };
    }
    if (forward.errors.length === 0) {
      return { actions: [cached.action], complete: true, reason: null, errors };
    }
    errors.length = 0;
  }

  const ranges = [];
  if (hintBlock != null && hintBlock >= windowStart && hintBlock <= head) {
    const hintFrom = hintBlock > chunk ? hintBlock - chunk : 0n;
    const start = hintFrom > windowStart ? hintFrom : windowStart;
    ranges.push({ from: start, to: head, hinted: true });
  }
  ranges.push({ from: windowStart, to: head, hinted: false });

  for (const range of ranges) {
    let end = range.to;
    let covered = false;
    let hitError = false;
    while (end >= range.from) {
      let start = end >= chunk - 1n ? end - chunk + 1n : 0n;
      if (start < range.from) start = range.from;
      const chunkResult = await collectChunkActions(chain, specs, start, end, cfg, match);
      if (chunkResult.errors.length > 0) {
        errors.push(...chunkResult.errors);
        hitError = true;
        break;
      }
      if (chunkResult.actions.length > 0) {
        const latest = chunkResult.actions[0];
        if (latest.blockNumber != null) cache[cacheKey] = { block: BigInt(latest.blockNumber), action: latest };
        return { actions: chunkResult.actions.slice(0, 10), complete: true, reason: null, errors };
      }
      if (start <= range.from) {
        covered = true;
        break;
      }
      end = start - 1n;
    }
    if (range.hinted && !hitError) {
      // Hint neighborhood had no attributed action. Fall through to the full backward scan.
      continue;
    }
    if (hitError) {
      complete = false;
      reason = 'log scan failed before covering the live window';
      return { actions: [], complete, reason, errors };
    }
    if (covered) {
      return { actions: [], complete: true, reason: null, errors };
    }
  }
  return { actions: [], complete: false, reason: 'scan ended before covering the live window', errors };
}

async function keeperHintBlock(chain, cfg, head, nowSec, windowSeconds) {
  if (!cfg.reporter || !cfg.aaveStrategy) return null;
  const read = await safe(() => chain.read(cfg.reporter, REPORTER_LAST_REPORT_ABI, 'lastReport', [cfg.aaveStrategy]));
  if (!read.ok || read.v == null) return null;
  const ts = Number(read.v);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  if (Number(nowSec) - ts > Number(windowSeconds)) return null;
  try {
    const block = await windowStartBlock(chain, head, ts, 0);
    return block;
  } catch {
    return null;
  }
}

export async function collectV1Activity({ cfg = loadAgentsConfig(), transport, nowMs = Date.now() } = {}) {
  const chain = clientFrom(transport, cfg);
  const errors = [];
  const blockR = await safe(() => chain.getBlock({ blockTag: 'latest' }));
  if (!blockR.ok) throw new Error('block read failed');
  const nowSec = Number(blockR.v.timestamp);
  const heartbeat = isoFromSeconds(nowSec);
  const head = blockR.v.number ?? (await chain.getBlockNumber());
  const pin = head;
  const lookback = BigInt(cfg.activity.logLookbackBlocks ?? 50_000);
  const logChunk = BigInt(cfg.activity.logChunkBlocks ?? 9_000);
  const fromBlock = head > lookback ? head - lookback : 0n;
  const historyWindow = { kind: 'recent-history', blocks: lookback.toString(), fromBlock: fromBlock.toString(), note: 'lastActions use this recent window; PnL flow scans are separate' };

  const vaultAssets = await safe(() => chain.read(cfg.vault, vaultAbi, 'totalAssets', undefined, pin));
  const vaultIdle = await safe(() => chain.read(cfg.vault, vaultAbi, 'totalIdle', undefined, pin));
  const vaultShut = await safe(() => chain.read(cfg.vault, vaultAbi, 'isShutdown', undefined, pin));
  const aaveParams = await safe(() => chain.read(cfg.vault, vaultAbi, 'strategies', [cfg.aaveStrategy], pin));
  const feedRound = await safe(() => chain.read(cfg.usdcUsdFeed, feedAbi, 'latestRoundData', undefined, pin));
  const feedDec = await safe(() => chain.read(cfg.usdcUsdFeed, feedAbi, 'decimals', undefined, pin));
  const ethRound = await safe(() => chain.read(cfg.ethUsdFeed, feedAbi, 'latestRoundData', undefined, pin));
  const ethDec = await safe(() => chain.read(cfg.ethUsdFeed, feedAbi, 'decimals', undefined, pin));
  const seqRound = await safe(() => chain.read(cfg.sequencerFeed, feedAbi, 'latestRoundData', undefined, pin));
  const bypass = await safe(() => chain.read(cfg.sequencerFeed, seqAbi, 'isTestnetSequencerBypass', undefined, pin));
  const hookCap = await safe(() => chain.read(cfg.hook, hookAbi, 'cap', undefined, pin));
  const launch = await safe(() => chain.read(cfg.hook, hookAbi, 'launchUnpaused', undefined, pin));
  const pausedUntil = await safe(() => chain.read(cfg.hook, hookAbi, 'pausedUntil', undefined, pin));
  const pauseUsed = await safe(() => chain.read(cfg.hook, hookAbi, 'pauseUsed', undefined, pin));
  const guardian = await safe(() => chain.read(cfg.guardianModule, guardianAbi, 'guardian', undefined, pin));
  const stratAssets = await safe(() => chain.read(cfg.aaveStrategy, strategyAbi, 'totalAssets', undefined, pin));
  const stratShut = await safe(() => chain.read(cfg.aaveStrategy, strategyAbi, 'isShutdown', undefined, pin));
  const emergency = await safe(() => chain.read(cfg.aaveStrategy, strategyAbi, 'emergencyAdmin', undefined, pin));
  const minIdle = await safe(() => chain.read(cfg.guard, guardAbi, 'minIdleBps', undefined, pin));
  const epochMove = await safe(() => chain.read(cfg.guard, guardAbi, 'epochMoveBps', undefined, pin));
  const cooldown = await safe(() => chain.read(cfg.guard, guardAbi, 'cooldown', undefined, pin));
  const configs = await safe(async () => {
    if (chain._pc) return readConfigs(chain._pc, cfg.guard, cfg.aaveStrategy, pin);
    try {
      const r = await chain.read(cfg.guard, guardAbi, 'configs', [cfg.aaveStrategy]);
      return { approved: r[0], capAbs: r[1], capBps: r[2], maxLossBps: r[3] ?? null };
    } catch {
      const abi3 = [{ type: 'function', name: 'configs', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }] }];
      const r = await chain.read(cfg.guard, abi3, 'configs', [cfg.aaveStrategy]);
      return { approved: r[0], capAbs: r[1], capBps: r[2], maxLossBps: null };
    }
  });
  const preview = await safe(() => chain.read(cfg.keeper, keeperAbi, 'preview', undefined, pin));
  const keeperAlloc = await safe(() => chain.read(cfg.guard, guardAbi, 'allocators', [cfg.keeper], pin));
  const signer3b = cfg.activity?.rebalancerSigner ?? null;
  const trader = cfg.activity?.traderSigner ?? null;
  const rebAlloc = signer3b ? await safe(() => chain.read(cfg.guard, guardAbi, 'allocators', [signer3b], pin)) : { ok: true, v: false };
  const notApplicable = [];
  const stratShutValue = stratShut.ok ? stratShut.v : null;
  const emergencyValue = emergency.ok ? emergency.v : null;
  if (!stratShut.ok && isLegacyMissingFunction(stratShut.e)) notApplicable.push('strategy.isShutdown');
  if (!emergency.ok && isLegacyMissingFunction(emergency.e)) notApplicable.push('strategy.emergencyAdmin');

  if (!vaultAssets.ok) errors.push('vault');
  const round = (v) => (v ? { roundId: v[0], answer: v[1], startedAt: v[2], updatedAt: v[3], answeredInRound: v[4] } : null);
  const snapshot = {
    readAt: nowSec,
    readAtSource: 'block',
    blockNumber: head?.toString?.() ?? null,
    addresses: { guardianModule: cfg.guardianModule, vault: cfg.vault, strategy: cfg.aaveStrategy, hook: cfg.hook, feed: cfg.usdcUsdFeed, sequencerFeed: cfg.sequencerFeed },
    guardian: guardian.ok ? guardian.v : null,
    feed: { round: round(feedRound.ok ? feedRound.v : null), decimals: feedDec.ok ? Number(feedDec.v) : null },
    sequencer: { round: round(seqRound.ok ? seqRound.v : null), testnetBypass: bypass.ok ? bypass.v : null },
    vault: { totalAssets: vaultAssets.ok ? vaultAssets.v : null, totalIdle: vaultIdle.ok ? vaultIdle.v : null, isShutdown: vaultShut.ok ? vaultShut.v : null },
    strategy: {
      currentDebt: aaveParams.ok ? aaveParams.v[2] : null,
      maxDebt: aaveParams.ok ? aaveParams.v[3] : null,
      lastReport: aaveParams.ok ? aaveParams.v[1] : null,
      totalAssets: stratAssets.ok ? stratAssets.v : null,
      isShutdown: stratShutValue,
      emergencyAdmin: emergencyValue,
    },
    hook: {
      cap: hookCap.ok ? hookCap.v : null,
      launchUnpaused: launch.ok ? launch.v : null,
      pausedUntil: pausedUntil.ok ? pausedUntil.v : null,
      pauseUsed: pauseUsed.ok ? pauseUsed.v : null,
    },
    allocator: {
      minIdleBps: minIdle.ok ? minIdle.v : null,
      capAbs: configs.ok ? configs.v.capAbs : null,
      capBps: configs.ok ? configs.v.capBps : null,
    },
    errors: {
      ...(!stratShut.ok && !isLegacyMissingFunction(stratShut.e) ? { 'strategy.isShutdown': stratShut.e } : {}),
      ...(!emergency.ok && !isLegacyMissingFunction(emergency.e) ? { 'strategy.emergencyAdmin': emergency.e } : {}),
    },
    notApplicable,
  };
  const sentinel = evaluateSentinel(snapshot, sentinelPolicyFromConfig(cfg));

  const keeperWindowSeconds = 2 * (cfg.activity?.keeperCadenceSeconds ?? 43_200);
  const rebalancerWindowSeconds = cfg.activity?.rebalancerLiveWindowSeconds ?? 86_400;
  let keeperWindowStart = fromBlock;
  let rebalancerWindowStart = fromBlock;
  let keeperWindowError = null;
  let rebalancerWindowError = null;
  try {
    keeperWindowStart = await windowStartBlock(chain, head, nowSec, keeperWindowSeconds);
  } catch (e) {
    keeperWindowError = e instanceof Error ? e.message.split('\n')[0] : String(e);
  }
  try {
    rebalancerWindowStart = await windowStartBlock(chain, head, nowSec, rebalancerWindowSeconds);
  } catch (e) {
    rebalancerWindowError = e instanceof Error ? e.message.split('\n')[0] : String(e);
  }

  const hintBlock = keeperWindowError ? null : await keeperHintBlock(chain, cfg, head, nowSec, keeperWindowSeconds);
  const keeperScan = keeperWindowError
    ? { actions: [], complete: false, reason: 'live-window start block unavailable: ' + keeperWindowError, errors: [keeperWindowError] }
    : await scanLatestAction(chain, {
        specs: [
          { address: cfg.keeper, event: KEEPER_REPORTED, type: 'poke.report' },
          { address: cfg.keeper, event: KEEPER_ALLOC, type: 'poke.allocate' },
        ],
        match: (action) => isKeeperAction({ txTo: action.to, keeper: cfg.keeper }),
        cfg,
        head,
        windowStart: keeperWindowStart,
        chunk: logChunk,
        cacheKey: 'keeper',
        hintBlock,
      });
  const rebScan = rebalancerWindowError
    ? { actions: [], complete: false, reason: 'live-window start block unavailable: ' + rebalancerWindowError, errors: [rebalancerWindowError] }
    : await scanLatestAction(chain, {
        specs: [
          { address: cfg.guard, event: ALLOC_EVENT, type: 'setTargetDebt' },
          { address: cfg.guard, event: ALLOC_REQ, type: 'setTargetDebt' },
        ],
        match: (action) => isRebalancer3bAction({
          txFrom: action.from,
          txTo: action.to,
          eventCaller: action.caller,
          signer: signer3b,
          guard: cfg.guard,
          keeper: cfg.keeper,
        }),
        cfg,
        head,
        windowStart: rebalancerWindowStart,
        chunk: logChunk,
        cacheKey: 'rebalancer3b',
      });
  const keeperLogErrors = [...keeperScan.errors];
  const rebLogErrors = [...rebScan.errors];
  const keeperLast = keeperScan.actions;
  const rebLast = rebScan.actions;

  let trading = {
    chainId: cfg.chainId,
    heartbeat,
    status: 'off',
    lastActions: [],
    limits: null,
    pnl: null,
    strategy: cfg.tradingStrategy,
    notice: 'VeriYieldBoundedTradingStrategy is not deployed; address is config-driven and currently null.',
    partial: false,
    errors: [],
    dailyPnlReason: 'trading strategy is not deployed',
    historyWindow: null,
  };

  if (!cfg.tradingStrategy) {
    const aaveErrors = [];
    let pnl = null;
    try {
      const assetsNow = await safe(() => chain.read(cfg.aaveStrategy, strategyAbi, 'totalAssets', undefined, pin));
      if (!assetsNow.ok) throw new Error(assetsNow.e);
      const scanned = await cachedDayFlows(chain, cfg, nowSec, head);
      const dayAssets = await safe(() => chain.read(cfg.aaveStrategy, strategyAbi, 'totalAssets', undefined, scanned.dayBlock.number));
      if (!dayAssets.ok) throw new Error(dayAssets.e);
      const { loadInception, sinceStartFromSnapshot, NO_INCEPTION } = await import('../../../../scripts/agents/lib/inception.js');
      const inception = loadInception();
      const computed = computePnl({
        equityNow: assetsNow.v,
        startEquity: dayAssets.v,
        flows: [],
        gasUsdc: 0n,
        dayStartEquity: dayAssets.v,
        dayFlows: scanned.flows,
        dayGasUsdc: 0n,
      });
      computed.sinceStart = null;
      computed.sinceStartReason = NO_INCEPTION;
      if (inception?.block != null) {
        const { vaultStrategyTransfers } = await import('../../../../scripts/agents/lib/logs.js');
        const after = await vaultStrategyTransfers(chain, {
          asset: cfg.asset,
          vault: cfg.vault,
          strategy: cfg.aaveStrategy,
          fromBlock: BigInt(inception.block) + 1n,
          toBlock: head,
        });
        const since = sinceStartFromSnapshot({ equityNow: assetsNow.v, snapshot: inception, flowsAfter: after });
        computed.sinceStart = since.sinceStart;
        computed.sinceStartReason = since.reason;
      }
      pnl = formatPnlBlock(computed, {
        price: ethRound.ok ? (Number(ethRound.v[1]) / 1e8).toFixed(8) : null,
        feed: cfg.ethUsdFeed,
        updatedAtIso: ethRound.ok ? isoFromSeconds(ethRound.v[3]) : null,
        ageSeconds: ethRound.ok ? nowSec - Number(ethRound.v[3]) : null,
      });
      pnl.sinceStartReason = computed.sinceStartReason;
      pnl.subject = 'v1-aave';
    } catch (e) {
      aaveErrors.push(e instanceof Error ? e.message.split('\n')[0] : String(e));
      pnl = {
        equityUsdc: null,
        dailyPnlUsdc: null,
        sinceStartPnlUsdc: null,
        dailyPnlReason: 'flows incomplete, PnL null',
        sinceStartReason: 'NO_INCEPTION_SNAPSHOT',
        subject: 'v1-aave',
      };
    }
    trading.pnl = pnl;
    trading.dailyPnlReason = pnl?.dailyPnlReason ?? trading.dailyPnlReason;
    trading.errors = aaveErrors;
    trading.partial = aaveErrors.length > 0;
    trading.notice = 'Trading strategy is not deployed. pnl is the v1 Aave strategy, net of vault transfers. Since-start stays null without an inception snapshot.';
  }

  if (cfg.tradingStrategy) {
    const pos = await safe(() => chain.read(cfg.tradingStrategy, tradingAbi, 'getPositionState'));
    const lim = await safe(() => chain.read(cfg.tradingStrategy, tradingAbi, 'limits'));
    const shut = await safe(() => chain.read(cfg.tradingStrategy, tradingAbi, 'isShutdown'));
    const tradeLogs = await logsFor(chain, cfg.tradingStrategy, TRADE_EVENT, fromBlock, head, logChunk);
    const flatLogs = await logsFor(chain, cfg.tradingStrategy, FLAT_EVENT, fromBlock, head, logChunk);
    const tradeLogErrors = [...tradeLogs.errors, ...flatLogs.errors];
    const lastActions = [];
    for (const l of [...tradeLogs.logs, ...flatLogs.logs].slice(-20)) {
      const action = await actionFromLog(chain, l, l.eventName === 'PositionFlattened' ? 'flattenToUSDC' : 'executeTrade', cfg.chainId);
      tradeLogErrors.push(...(action.readErrors ?? []));
      delete action.readErrors;
      if (isTradingAction({ txFrom: action.from, txTo: action.to, trader, strategy: cfg.tradingStrategy })) lastActions.push(action);
    }
    const dedupedTrades = dedupeActions(lastActions);
    lastActions.length = 0;
    lastActions.push(...dedupedTrades.slice(-10));
    trading.logErrors = tradeLogErrors;
    let pnl = null;
    if (pos.ok && ethRound.ok && feedRound.ok) {
      const idle = pos.v.idleUsdc ?? pos.v[0];
      const weth = pos.v.heldWeth ?? pos.v[1];
      const eq = equityUsdc({ usdcUnits: idle, wethWei: weth, ethUsdAnswer: ethRound.v[1], usdcUsdAnswer: feedRound.v[1] });
      let gasWei = 0n;
      let gasUnknown = false;
      for (const a of lastActions) {
        if (!a.txHash) continue;
        const rec = await safe(() => chain.getTransactionReceipt({ hash: a.txHash }));
        if (rec.ok && rec.v) gasWei += rec.v.gasUsed * (rec.v.effectiveGasPrice ?? 0n);
        else {
          gasUnknown = true;
          tradeLogErrors.push('receipt ' + a.txHash + ': ' + (rec.e ?? 'missing'));
        }
      }
      const gas = gasUnknown ? null : gasToUsdc(gasWei, ethRound.v[1], feedRound.v[1]);
      const flows = [];
      let flowsIncomplete = false;
      try {
        const { vaultStrategyTransfers } = await import('../../../../scripts/agents/lib/logs.js');
        const { blockAtOrBefore } = await import('../../../../scripts/agents/lib/blocks.js');
        const { utcDayStart } = await import('../../../../scripts/agents/lib/pnl.js');
        const dayBlock = chain._pc ? await blockAtOrBefore(chain._pc, utcDayStart(nowSec)) : null;
        if (!dayBlock) flowsIncomplete = true;
        else {
          const scanned = await vaultStrategyTransfers(chain._pc, {
            asset: cfg.asset,
            vault: cfg.vault,
            strategy: cfg.tradingStrategy,
            fromBlock: dayBlock.number,
            toBlock: head,
          });
          flows.push(...scanned);
        }
      } catch (e) {
        flowsIncomplete = true;
        tradeLogErrors.push('flows incomplete: ' + (e instanceof Error ? e.message.split('\n')[0] : String(e)));
      }
      const { loadInception, sinceStartFromSnapshot, NO_INCEPTION } = await import('../../../../scripts/agents/lib/inception.js');
      const inception = loadInception();
      const computed = computePnl({
        equityNow: eq,
        startEquity: inception?.equity != null ? BigInt(inception.equity) : eq,
        flows: [],
        gasUsdc: gas ?? 0n,
        dayStartEquity: null,
        dailyReason: flowsIncomplete ? 'flows incomplete, PnL null' : 'day-start equity is not read on this route; daily PnL is reported by the daily report',
      });
      computed.sinceStart = null;
      computed.sinceStartPct = null;
      computed.sinceStartReason = NO_INCEPTION;
      if (inception?.block != null && !flowsIncomplete && !gasUnknown && chain._pc) {
        try {
          const { vaultStrategyTransfers } = await import('../../../../scripts/agents/lib/logs.js');
          const after = await vaultStrategyTransfers(chain._pc, {
            asset: cfg.asset,
            vault: cfg.vault,
            strategy: cfg.tradingStrategy,
            fromBlock: BigInt(inception.block) + 1n,
            toBlock: head,
          });
          const since = sinceStartFromSnapshot({ equityNow: eq, snapshot: inception, flowsAfter: after, gasUsdc: gas });
          computed.sinceStart = since.sinceStart;
          computed.sinceStartReason = since.reason;
        } catch (e) {
          computed.sinceStart = null;
          computed.sinceStartReason = 'flows incomplete, PnL null';
          tradeLogErrors.push('since-start flows incomplete: ' + (e instanceof Error ? e.message.split('\n')[0] : String(e)));
        }
      }
      if (flowsIncomplete || gasUnknown) {
        computed.daily = null;
        computed.dailyReason = flowsIncomplete ? 'flows incomplete, PnL null' : 'gas unknown: receipt missing';
      }
      computed.maxDrawdownBps = Number(maxDrawdownFromPeak([eq, eq]).maxDrawdownBps);
      const mark = {
        price: (Number(ethRound.v[1]) / 1e8).toFixed(8),
        feed: cfg.ethUsdFeed,
        updatedAtIso: isoFromSeconds(ethRound.v[3]),
        ageSeconds: nowSec - Number(ethRound.v[3]),
      };
      pnl = formatPnlBlock(computed, mark);
    }
    const tradingPaused = Boolean(shut.ok && shut.v) || Boolean(pos.ok && (pos.v.breakerTripped ?? pos.v[6])) || Boolean(vaultShut.ok && vaultShut.v);
    const tradingAuthorized = Boolean(cfg.tradingStrategy) && pos.ok && Boolean(trader);
    trading = {
      chainId: cfg.chainId,
      heartbeat,
      status: deriveAgentStatus({
        paused: tradingPaused,
        authorized: tradingAuthorized,
        lastActionAtSec: latestActionTimeSec(lastActions),
        nowSec,
        liveWindowSeconds: 2 * (cfg.activity?.tradingCadenceSeconds ?? 14_400),
      }),
      lastActions,
      limits: lim.ok
        ? {
            maxTradeAbs: usdcToDecimal(lim.v[0]),
            turnoverAbs: usdcToDecimal(lim.v[1]),
            maxExposureBps: Number(lim.v[2]),
            cooldown: Number(lim.v[3]),
            maxSlippageBps: Number(lim.v[4]),
            maxDrawdownBps: Number(lim.v[5]),
          }
        : null,
      pnl,
      strategy: cfg.tradingStrategy,
      partial: Boolean(trading.logErrors?.length),
      errors: trading.logErrors ?? [],
      position: pos.ok
        ? {
            idleUsdc: usdcToDecimal(pos.v.idleUsdc ?? pos.v[0]),
            heldWeth: (pos.v.heldWeth ?? pos.v[1]).toString(),
            oracleNav: usdcToDecimal(pos.v.oracleNav ?? pos.v[2]),
            breakerTripped: Boolean(pos.v.breakerTripped ?? pos.v[6]),
          }
        : null,
    };
  }

  const agents = {
    sentinel: {
      chainId: cfg.chainId,
      heartbeat,
      status: vaultShut.ok && vaultShut.v ? 'paused' : vaultAssets.ok ? 'live' : 'off',
      lastActions: [],
      limits: {
        depegWarningBps: cfg.sentinel.depeg.warningBps,
        feedStaleSeconds: cfg.sentinel.feedHeartbeatSeconds + cfg.sentinel.stalenessMarginSeconds,
      },
      tier: sentinel.tier,
      notApplicable,
      partial: false,
      errors: [],
    },
    keeper: {
      chainId: cfg.chainId,
      heartbeat,
      status: deriveAgentStatus({
        paused: Boolean(vaultShut.ok && vaultShut.v),
        authorized: Boolean(preview.ok && keeperAlloc.ok && keeperAlloc.v),
        enabled: configFlag(cfg, ['keeperEnabled', 'activity.keeperEnabled', 'keeper.enabled']) ?? true,
        lastActionAtSec: latestActionTimeSec(keeperLast),
        nowSec,
        liveWindowSeconds: keeperWindowSeconds,
        scanComplete: keeperScan.complete,
        holdingWhenNoAction: false,
      }),
      statusReason: keeperScan.complete ? null : (keeperScan.reason ?? 'scan did not cover the live window'),
      lastActions: keeperLast,
      limits: {
        reportIntervalSeconds: 43200,
        minIdleBps: minIdle.ok ? Number(minIdle.v) : null,
        epochMoveBps: epochMove.ok ? Number(epochMove.v) : null,
        cooldown: cooldown.ok ? Number(cooldown.v) : null,
        isAllocator: keeperAlloc.ok ? keeperAlloc.v : null,
      },
      preview: preview.ok ? { canReport: preview.v[0], canAllocate: preview.v[1], currentDebt: usdcToDecimal(preview.v[2]), targetDebt: usdcToDecimal(preview.v[3]) } : null,
      partial: keeperLogErrors.length > 0 || keeperScan.complete === false,
      errors: keeperLogErrors,
    },
    rebalancer3b: {
      chainId: cfg.chainId,
      heartbeat,
      status: deriveAgentStatus({
        paused: Boolean(vaultShut.ok && vaultShut.v),
        authorized: Boolean(signer3b && rebAlloc.ok && rebAlloc.v),
        enabled: configFlag(cfg, ['rebalancerEnabled', 'activity.rebalancerEnabled', 'rebalancer.enabled']) ?? true,
        lastActionAtSec: latestActionTimeSec(rebLast),
        nowSec,
        liveWindowSeconds: rebalancerWindowSeconds,
        scanComplete: rebScan.complete,
        holdingWhenNoAction: true,
      }),
      statusReason: rebScan.complete ? null : (rebScan.reason ?? 'scan did not cover the live window'),
      lastActions: rebLast,
      signer: signer3b,
      isAllocator: rebAlloc.ok ? rebAlloc.v : null,
      limits: configs.ok
        ? {
            capAbs: usdcToDecimal(configs.v.capAbs),
            capBps: Number(configs.v.capBps),
            minIdleBps: minIdle.ok ? Number(minIdle.v) : null,
            epochMoveBps: epochMove.ok ? Number(epochMove.v) : null,
            cooldown: cooldown.ok ? Number(cooldown.v) : null,
            maxLossBps: configs.v.maxLossBps == null ? 10 : Number(configs.v.maxLossBps),
          }
        : null,
      partial: rebLogErrors.length > 0 || rebScan.complete === false,
      errors: rebLogErrors,
    },
    trading4: trading,
  };

  const entries = [];
  const ts = nowMs;
  entries.push({
    id: 'agent-1-sentinel:TIER_' + sentinel.tier + ':' + (snapshot.blockNumber ?? 'noblock') + ':assess',
    seq: null,
    timestamp: ts,
    source: 'chainlink',
    category: 'risk_tier',
    title: 'Sentinel risk tier ' + sentinel.tier,
    outcome: sentinel.tier === 'CRITICAL' ? 'critical' : sentinel.tier === 'WARNING' ? 'warning' : sentinel.tier === 'WATCH' ? 'info' : 'ok',
    reasoning: sentinel.summary,
    agentId: 'agent-1-sentinel',
    intentId: null,
    correlationId: null,
    mode: 'live',
    chainId: cfg.chainId,
    network: 'eip155:' + cfg.chainId,
    address: cfg.vault.toLowerCase(),
    actor: null,
    txHash: null,
    prevHash: null,
    hash: null,
    chainlink: { severity: sentinel.tier === 'CRITICAL' ? 'critical' : sentinel.tier === 'WARNING' ? 'warning' : 'ok', tier: sentinel.tier, passed: null, total: null, schemaRef: 'veriyield.sentinel/v1' },
    decision: { code: 'TIER_' + sentinel.tier, action: null, blockNumber: snapshot.blockNumber, sent: false, requiresHumanSignature: false },
  });
  const pushAction = (a, agentId, category, title, actor) => {
    entries.push({
      id: agentId + ':' + a.type + ':' + (a.txHash ?? 'none'),
      seq: null,
      timestamp: a.time ? Date.parse(a.time) : ts,
      source: 'chainlink',
      category,
      title,
      outcome: 'ok',
      reasoning: 'On-chain action ' + a.type,
      agentId,
      intentId: null,
      correlationId: null,
      mode: 'live',
      chainId: cfg.chainId,
      network: 'eip155:' + cfg.chainId,
      address: cfg.vault.toLowerCase(),
      actor,
      txHash: a.txHash,
      prevHash: null,
      hash: null,
      chainlink: { severity: 'ok', tier: sentinel.tier, passed: null, total: null, schemaRef: 'veriyield.activity/v1' },
      decision: { code: a.type, action: a.type, blockNumber: a.blockNumber, sent: true, requiresHumanSignature: false },
    });
  };
  for (const a of keeperLast) pushAction(a, 'agent-2-keeper', 'keeper_action', 'Keeper ' + a.type, cfg.keeper.toLowerCase());
  for (const a of rebLast) pushAction(a, 'agent-3b-rebalancer', 'rebalancer_action', 'Rebalancer ' + a.type, (signer3b ?? cfg.guard).toLowerCase());
  for (const a of trading.lastActions ?? []) pushAction(a, 'agent-4-trading', 'trading_action', 'Trading ' + a.type, (trader ?? cfg.tradingStrategy ?? cfg.vault).toLowerCase());

  return {
    schema: ACTIVITY_SCHEMA,
    readAtMs: nowMs,
    chainId: cfg.chainId,
    vault: cfg.vault.toLowerCase(),
    sentinel,
    agents,
    entries,
    errors: [...errors, ...keeperLogErrors, ...rebLogErrors, ...(trading.errors ?? [])],
    partial: keeperLogErrors.length + rebLogErrors.length + (trading.errors?.length ?? 0) > 0,
    reads: { vault: vaultAssets.ok, keeper: preview.ok, guard: configs.ok },
    blockNumber: snapshot.blockNumber,
    facts: {
      totalAssets: vaultAssets.ok ? usdcToDecimal(vaultAssets.v) : null,
      totalIdle: vaultIdle.ok ? usdcToDecimal(vaultIdle.v) : null,
    },
    historyWindow,
  };
}

export function buildV1ActivityResponse(run, query, { nowMs, stale, runner }) {
  const { entries, nextCursor } = selectEntries(run.entries, query);
  return {
    ok: true,
    schema: ACTIVITY_SCHEMA,
    updatedAt: isoFromMs(run.readAtMs),
    stale: stale === true || run.partial === true,
    partial: run.partial === true || stale === true,
    persisted: false,
    notice: ACTIVITY_NOTICE_V1,
    runner,
    enforcement: { mode: 'none', runtimeSeenAt: null },
    read: {
      chainId: run.chainId,
      network: 'eip155:' + run.chainId,
      label: 'Base Sepolia v1 vault',
      vault: run.vault,
      sentinelTier: run.sentinel?.tier ?? null,
      monitor: null,
      reads: run.reads,
      blockNumbers: { check: run.blockNumber, keeper: run.blockNumber, rebalancer: run.blockNumber },
      totalAssets: run.facts.totalAssets,
      totalIdle: run.facts.totalIdle,
    },
    agents: run.agents,
    historyWindow: run.historyWindow ?? null,
    entries,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

export { parseActivityQuery };
