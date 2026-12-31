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

  const keeperReported = await logsFor(chain, cfg.keeper, KEEPER_REPORTED, fromBlock, head, logChunk);
  const keeperAllocLogs = await logsFor(chain, cfg.keeper, KEEPER_ALLOC, fromBlock, head, logChunk);
  const guardExec = await logsFor(chain, cfg.guard, ALLOC_EVENT, fromBlock, head, logChunk);
  const guardReq = await logsFor(chain, cfg.guard, ALLOC_REQ, fromBlock, head, logChunk);
  const keeperLogErrors = [...keeperReported.errors, ...keeperAllocLogs.errors];
  const rebLogErrors = [...guardExec.errors, ...guardReq.errors];
  // Receipt and block read errors are appended after actions are built.
  const keeperLogs = [
    ...keeperReported.logs.map((l) => ({ log: l, type: 'poke.report' })),
    ...keeperAllocLogs.logs.map((l) => ({ log: l, type: 'poke.allocate' })),
  ];
  const rebLogs = [
    ...guardExec.logs.map((l) => ({ log: l, type: 'setTargetDebt' })),
    ...guardReq.logs.map((l) => ({ log: l, type: 'allocationRequested' })),
  ];

  const keeperActions = [];
  const keeperReadErrors = [];
  for (const x of keeperLogs.slice(-20)) {
    const action = await actionFromLog(chain, x.log, x.type, cfg.chainId);
    keeperReadErrors.push(...(action.readErrors ?? []));
    delete action.readErrors;
    if (isKeeperAction({ txTo: action.to, keeper: cfg.keeper })) keeperActions.push(action);
  }
  const rebActions = [];
  const rebReadErrors = [];
  for (const x of rebLogs.slice(-20)) {
    const action = await actionFromLog(chain, x.log, x.type === 'allocationRequested' ? 'setTargetDebt' : x.type, cfg.chainId);
    rebReadErrors.push(...(action.readErrors ?? []));
    delete action.readErrors;
    if (isRebalancer3bAction({
      txFrom: action.from,
      txTo: action.to,
      eventCaller: action.caller,
      signer: signer3b,
      guard: cfg.guard,
      keeper: cfg.keeper,
    })) rebActions.push(action);
  }
  keeperLogErrors.push(...keeperReadErrors);
  rebLogErrors.push(...rebReadErrors);
  const keeperLast = dedupeActions(keeperActions).slice(-10);
  const rebLast = dedupeActions(rebActions).slice(-10);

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
        lastActionAtSec: latestActionTimeSec(keeperLast),
        nowSec,
        liveWindowSeconds: 2 * (cfg.activity?.keeperCadenceSeconds ?? 43_200),
      }),
      lastActions: keeperLast,
      limits: {
        reportIntervalSeconds: 43200,
        minIdleBps: minIdle.ok ? Number(minIdle.v) : null,
        epochMoveBps: epochMove.ok ? Number(epochMove.v) : null,
        cooldown: cooldown.ok ? Number(cooldown.v) : null,
        isAllocator: keeperAlloc.ok ? keeperAlloc.v : null,
      },
      preview: preview.ok ? { canReport: preview.v[0], canAllocate: preview.v[1], currentDebt: usdcToDecimal(preview.v[2]), targetDebt: usdcToDecimal(preview.v[3]) } : null,
      partial: keeperLogErrors.length > 0,
      errors: keeperLogErrors,
    },
    rebalancer3b: {
      chainId: cfg.chainId,
      heartbeat,
      status: deriveAgentStatus({
        paused: Boolean(vaultShut.ok && vaultShut.v),
        authorized: Boolean(signer3b && rebAlloc.ok && rebAlloc.v),
        lastActionAtSec: latestActionTimeSec(rebLast),
        nowSec,
        liveWindowSeconds: cfg.activity?.rebalancerLiveWindowSeconds ?? 86_400,
      }),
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
      partial: rebLogErrors.length > 0,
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
