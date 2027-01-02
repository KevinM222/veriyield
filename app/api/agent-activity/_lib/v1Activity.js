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
      const more = await flowTransfers(chain, {
        asset: cfg.asset,
        vault: cfg.tradingStrategy ? (cfg.tradingVault ?? cfg.vault) : cfg.vault,
        strategy: cfg.tradingStrategy ?? cfg.aaveStrategy,
        fromBlock: flowCache.checkpoint + 1n,
        toBlock: head,
      }, cfg);
      if (chain._budgets?.some((b) => b.expired)) throw new Error('SCAN_BUDGET');
      flowCache.flows = [...flowCache.flows, ...more];
      flowCache.checkpoint = head;
    }
    return { dayBlock: flowCache.block, flows: flowCache.flows };
  }
  const dayBlock = await blockAtOrBefore(chain, utcDayStart(nowSec));
  if (!dayBlock) throw new Error('day-start block unavailable');
  const flows = await flowTransfers(chain, {
    asset: cfg.asset,
    vault: cfg.tradingStrategy ? (cfg.tradingVault ?? cfg.vault) : cfg.vault,
    strategy: cfg.tradingStrategy ?? cfg.aaveStrategy,
    fromBlock: dayBlock.number,
    toBlock: head,
  }, cfg);
  if (chain._budgets?.some((b) => b.expired)) throw new Error('SCAN_BUDGET');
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

function clientFrom(transport, cfg, scope = []) {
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
  const fetchFn = async (input, init = {}) => {
    const signals = [...scope.map((b) => b.controller.signal), ...(init.signal ? [init.signal] : [])];
    if (scope.some((b) => b.expired || b.controller.signal.aborted)) {
      throw new DOMException('SCAN_BUDGET', 'AbortError');
    }
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    return globalThis.fetch(input, { ...init, ...(signal ? { signal } : {}) });
  };
  const urls = cfg.rpcUrls.map((u) => http(u, { timeout: 8_000, fetchFn }));
  const pc = createPublicClient({ chain: baseSepolia, transport: urls.length > 1 ? fallback(urls) : urls[0] });

  // Publicnode serves archive logs over large ranges. Keep the primary RPC for state reads.
  const designated =
    cfg.logsRpcUrl ??
    cfg.rpcUrls.find((u) => {
      try { return new URL(u).hostname.endsWith('publicnode.com'); } catch { return false; }
    }) ??
    (cfg.rpcUrls.length > 1 ? cfg.rpcUrls[1] : cfg.rpcUrls[0]);
  const logClient = createPublicClient({
    chain: baseSepolia,
    transport: http(designated, { timeout: 8_000, retryCount: 0, fetchFn }),
    cacheTime: 0,
  });
  const logsWithBudgets = async (args, budgets = []) => {
    for (let attempt = 0; ; attempt++) {
      if (budgets.some((b) => b.expired)) throw new Error('SCAN_BUDGET');
      try {
        return await logClient.getLogs(args);
      } catch (e) {
        if (budgets.some((b) => b.expired)) throw new Error('SCAN_BUDGET');
        if (isRateLimited(e)) {
          if (attempt >= LOG_RATE_LIMIT_RETRIES) throw e;
          await retryDelay(250 * (2 ** attempt), budgets);
          continue;
        }
        // The primary node can still serve small recent log ranges.
        const small = args.fromBlock != null && args.toBlock != null &&
          typeof args.fromBlock === 'bigint' && typeof args.toBlock === 'bigint' &&
          args.toBlock - args.fromBlock + 1n <= 200n;
        if (small && designated !== cfg.rpcUrls[0]) {
          const primary = createPublicClient({ chain: baseSepolia, transport: http(cfg.rpcUrls[0], { timeout: 8_000, retryCount: 0, fetchFn }) });
          return primary.getLogs(args);
        }
        throw e;
      }
    }
  };
  return {
    read: (address, abi, functionName, args, blockNumber) => pc.readContract({ address, abi, functionName, args, ...(blockNumber == null ? {} : { blockNumber }) }),
    getBlock: (args) => pc.getBlock(args ?? { blockTag: 'latest' }),
    getBlockNumber: () => pc.getBlockNumber(),
    getLogs: (args) => logsWithBudgets(args),
    _logsWithBudgets: logsWithBudgets,
    getTransactionReceipt: (args) => pc.getTransactionReceipt(args),
    getTransaction: (args) => pc.getTransaction(args),
    _scoped: (budgets) => clientFrom(transport, cfg, budgets),
    _pc: pc,
  };
}

const LOG_RATE_LIMIT_RETRIES = 2;

function isRateLimited(error) {
  let e = error;
  for (let i = 0; e && i < 8; i++, e = e.cause) {
    if (Number(e.status) === 429 || Number(e.code) === 429 || Number(e.code) === -32005) return true;
    const text = String(e.shortMessage ?? e.details ?? '') + ' ' + String(e.message ?? '').split('\n')[0];
    if (/\b429\b|rate limit|too many requests/i.test(text)) return true;
  }
  return false;
}

function retryDelay(ms, budgets) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (budgets.some((b) => b.expired)) reject(new Error('SCAN_BUDGET'));
      else resolve();
    }, ms);
    for (const b of budgets) {
      b.promise.then(() => {
        if (b.expired) {
          clearTimeout(timer);
          reject(new Error('SCAN_BUDGET'));
        }
      });
    }
  });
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
    if (chain._budgets?.some((b) => b.expired)) {
      errors.push('SCAN_BUDGET');
      break;
    }
    const budget = chain._budgets?.[chain._budgets.length - 1];
    const r = await safe(() => {
      const pending = chain.getLogs({ address, event, fromBlock: start, toBlock: end });
      if (!budget?.promise) return pending;
      return Promise.race([
        pending,
        budget.promise.then(() => { throw new Error('SCAN_BUDGET'); }),
      ]);
    });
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
const SCAN_BUDGET_MS = 9_000;
const SCAN_CONCURRENCY = 3;
export const REQUEST_DEADLINE_MS = 15_000;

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

function createScanBudget(ms) {
  let timer;
  const controller = new AbortController();
  const budget = {
    expired: false,
    controller,
    promise: null,
    stop: () => {
      clearTimeout(timer);
      if (!controller.signal.aborted) controller.abort(new Error('SCAN_BUDGET'));
    },
  };
  budget.promise = new Promise((resolve) => {
    timer = setTimeout(() => {
      budget.expired = true;
      controller.abort(new Error('SCAN_BUDGET'));
      resolve();
    }, Math.max(0, ms));
  });
  return budget;
}

function budgetChain(chain, budget, { interrupt = false } = {}) {
  const budgets = [...(chain._budgets ?? []), budget];
  const base = chain._scoped ? chain._scoped(budgets) : chain;
  const signals = budgets.map((b) => b.controller?.signal).filter(Boolean);
  const wrapped = {
    ...base,
    _budgets: budgets,
    _abortSignal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
  };
  for (const name of ['read', 'getBlock', 'getBlockNumber', 'getLogs', 'getTransactionReceipt', 'getTransaction']) {
    if (typeof base[name] !== 'function') continue;
    wrapped[name] = (...args) => {
      if (budgets.some((b) => b.expired)) return Promise.reject(new Error('SCAN_BUDGET'));
      const result = name === 'getLogs' && base._logsWithBudgets
        ? base._logsWithBudgets(args[0], budgets)
        : base[name](...args);
      if (!interrupt) return result;
      return Promise.race([
        result,
        budget.promise.then(() => { throw new Error('SCAN_BUDGET'); }),
      ]);
    };
  }
  if (base._logsWithBudgets) wrapped._logsWithBudgets = (args, active) => base._logsWithBudgets(args, active);
  return wrapped;
}

const PNL_MAX_CHUNKS = 200;
const pnlCounters = new WeakMap();

/** Apply one PnL chunk limit across the whole request, and bound each log range. */
function flowClient(client, params, cfg) {
  if (!client) return client;
  const start = BigInt(params.fromBlock);
  const end = BigInt(params.toBlock);
  const size = BigInt(cfg.activity?.logChunkBlocks ?? 9_000);
  const root = client._budgets?.[0] ?? client;
  if (!pnlCounters.has(root)) pnlCounters.set(root, { chunks: 0 });
  const counter = pnlCounters.get(root);
  const configured = Number(cfg.activity?.pnlMaxChunks ?? PNL_MAX_CHUNKS);
  const maxChunks = Number.isFinite(configured) && configured >= 0 ? Math.min(configured, PNL_MAX_CHUNKS) : PNL_MAX_CHUNKS;

  if (end >= start) {
    const needed = ((end - start) / size + 1n) * 2n;
    if (needed + BigInt(counter.chunks) > BigInt(maxChunks)) throw new Error('PNL_CHUNK_CAP');
  }

  const pages = new Map();
  async function queryPage(query, pageFrom, pageTo) {
    const identity = [query.address, query.event?.name, query.args ?? null, String(pageFrom), String(pageTo)];
    const key = JSON.stringify(identity);
    if (!pages.has(key)) {
      if (counter.chunks >= maxChunks) throw new Error('PNL_CHUNK_CAP');
      counter.chunks += 1;
      pages.set(key, Promise.resolve().then(() => client.getLogs({ ...query, fromBlock: pageFrom, toBlock: pageTo })));
    }
    return pages.get(key);
  }

  return {
    ...client,
    async getLogs(query) {
      if (client._budgets?.some((b) => b.expired)) throw new Error('SCAN_BUDGET');
      const from = BigInt(query.fromBlock);
      const to = BigInt(query.toBlock);
      const out = [];
      // Larger configured ranges combine the helper's smaller default pages.
      const grouped = Boolean(client._logsWithBudgets) && size > 9_000n && from >= start;
      const read = (async () => {
        for (let cursor = from; cursor <= to;) {
          let pageFrom = cursor;
          let pageTo = cursor + size - 1n < to ? cursor + size - 1n : to;
          if (grouped) {
            pageFrom = start + ((cursor - start) / size) * size;
            pageTo = pageFrom + size - 1n < end ? pageFrom + size - 1n : end;
          }
          const logs = await queryPage(query, pageFrom, pageTo);
          for (const log of logs ?? []) {
            if (log.blockNumber == null || (BigInt(log.blockNumber) >= from && BigInt(log.blockNumber) <= to)) out.push(log);
          }
          cursor = pageTo + 1n;
        }
        return out;
      })();
      const budget = client._budgets?.[client._budgets.length - 1];
      if (!budget?.promise) return read;
      return Promise.race([
        read,
        budget.promise.then(() => { throw new Error('SCAN_BUDGET'); }),
      ]);
    },
  };
}

async function flowTransfers(client, params, cfg) {
  const { vaultStrategyTransfers } = await import('../../../../scripts/agents/lib/logs.js');
  return vaultStrategyTransfers(flowClient(client, params, cfg), params);
}

/** Estimate blocks from one observed block interval instead of repeated binary searches. */
async function blockClock(chain, head, nowSec) {
  const sampleBlocks = head > 9_000n ? 9_000n : head;
  let secondsPerBlock = 0.2;
  if (sampleBlocks > 0n) {
    const sample = await chain.getBlock({ blockNumber: head - sampleBlocks });
    const observed = (Number(nowSec) - Number(sample.timestamp)) / Number(sampleBlocks);
    if (observed > 0) secondsPerBlock = observed;
  }
  return (timestamp) => {
    const age = Math.max(0, Number(nowSec) - Number(timestamp));
    const delta = BigInt(Math.round(age / secondsPerBlock));
    return head > delta ? head - delta : 0n;
  };
}

async function logsInRange(chain, query) {
  try {
    const logs = await chain.getLogs(query);
    return { logs: logs ?? [], error: null };
  } catch (e) {
    return { logs: [], error: e instanceof Error ? e.message.split('\n')[0] : String(e) };
  }
}

async function collectChunkActions(chain, specs, fromBlock, toBlock, cfg, match) {
  const found = [];
  const errors = [];
  if (fromBlock > toBlock) return { actions: [], errors };
  const sameAddress = specs.every((s) => String(s.address).toLowerCase() === String(specs[0].address).toLowerCase());
  if (chain._pc && sameAddress && specs.length > 1) {
    // One request for all events emitted by the same contract, through the existing RPC fallback.
    const got = await logsInRange(chain, { address: specs[0].address, events: specs.map((s) => s.event), fromBlock, toBlock });
    if (got.error) errors.push(got.error);
    for (const log of got.logs) {
      const spec = specs.find((s) => s.event.name === log.eventName);
      if (spec) found.push({ log, type: spec.type });
      else errors.push('unexpected log event ' + String(log.eventName ?? ''));
    }
  } else {
    const results = await Promise.all(specs.map((spec) => logsInRange(chain, { address: spec.address, event: spec.event, fromBlock, toBlock })));
    results.forEach((got, i) => {
      if (got.error) errors.push(got.error);
      for (const log of got.logs) found.push({ log, type: specs[i].type });
    });
  }
  found.sort((a, b) => {
    const diff = BigInt(b.log.blockNumber ?? 0) - BigInt(a.log.blockNumber ?? 0);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });

  // Read each transaction receipt and block once, even when one transaction emits several events.
  const receipts = new Map();
  const blocks = new Map();
  const transactions = new Map();
  const memo = (map, key, fn) => {
    const k = String(key);
    if (!map.has(k)) map.set(k, fn());
    return map.get(k);
  };
  const cachedChain = {
    ...chain,
    getTransactionReceipt: (args) => memo(receipts, args.hash, () => chain.getTransactionReceipt(args)),
    getBlock: (args) => memo(blocks, args.blockNumber, () => chain.getBlock(args)),
    getTransaction: chain.getTransaction ? (args) => memo(transactions, args.hash, () => chain.getTransaction(args)) : undefined,
  };
  const actions = [];
  for (const item of found) {
    const action = await actionFromLog(cachedChain, item.log, item.type, cfg.chainId);
    const readErrors = action.readErrors ?? [];
    delete action.readErrors;
    errors.push(...readErrors);
    if (match(action)) actions.push(action);
  }
  return { actions: dedupeActions(actions), errors };
}

function makeLimiter(limit, budget) {
  let active = 0;
  const waiting = [];
  return async (fn) => {
    if (active >= limit) {
      await new Promise((resolve) => waiting.push(resolve));
    } else {
      active += 1;
    }
    try {
      if (budget.expired) throw new Error('SCAN_BUDGET');
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

function rangeAround(center, chunk, head, windowStart) {
  const half = chunk / 2n;
  let from = center > half ? center - half : 0n;
  let to = from + chunk - 1n;
  if (to > head) {
    to = head;
    from = to >= chunk - 1n ? to - chunk + 1n : 0n;
  }
  if (from < windowStart) from = windowStart;
  return { from, to };
}

async function scanLatestAction(chain, {
  specs, match, cfg, head, windowStart, chunk, cacheKey,
  hintBlock = null, budget, limit, progress, windowCutoff = null, nowSec = null,
}) {
  const cache = actionScanCache();
  let cached = cache[cacheKey];
  const withinWindow = (action) => {
    if (windowCutoff == null || !action?.time) return true;
    return Date.parse(action.time) / 1000 >= Number(windowCutoff);
  };
  if (cacheKey === 'keeper' && cached && !cached.empty) {
    if (cached.block > head || !cached.action || !withinWindow(cached.action) ||
        (cached.expiresAt != null && nowSec != null && Number(nowSec) > cached.expiresAt)) {
      cached = null;
    } else if (!match(cached.action)) {
      cached = null;
    }
  }
  const readChunk = async (range) => {
    const result = await limit(() => collectChunkActions(chain, specs, range.from, range.to, cfg, match));
    if (!budget.expired && result.actions.some(withinWindow)) {
      progress.actions = dedupeActions([...progress.actions, ...result.actions.filter(withinWindow)])
        .sort((a, b) => Number(BigInt(b.blockNumber ?? 0) - BigInt(a.blockNumber ?? 0)))
        .slice(0, 10);
    }
    return result;
  };
  const remember = (actions, cacheBlock = null) => {
    const latest = actions[0];
    if (!budget.expired && latest?.blockNumber != null) {
      const entry = { block: cacheBlock ?? BigInt(latest.blockNumber), action: latest, actions, head };
      if (cacheKey === 'keeper' && latest.time && windowCutoff != null && nowSec != null) {
        // Keep the last found action only until it leaves the keeper's live window.
        entry.expiresAt = Date.parse(latest.time) / 1000 + (Number(nowSec) - Number(windowCutoff));
      }
      cache[cacheKey] = entry;
    }
  };
  const success = (actions) => ({ actions, complete: true, reason: null, errors: [] });

  if (cached && cached.head <= head && (cached.empty || ((cached.block >= windowStart || cacheKey === 'keeper') && cached.action))) {
    // Warm scan: only blocks newer than the previously scanned head.
    let end = head;
    let failed = false;
    const lower = cached.empty ? cached.head + 1n : cached.head;
    const newer = [];
    while (end >= lower) {
      const ranges = [];
      let cursor = end;
      while (cursor >= lower && ranges.length < SCAN_CONCURRENCY) {
        const from = cursor >= chunk - 1n && cursor - chunk + 1n > lower ? cursor - chunk + 1n : lower;
        ranges.push({ from, to: cursor });
        cursor = from - 1n;
      }
      const results = await Promise.all(ranges.map(readChunk));
      for (const r of results) {
        if (r.errors.length) { failed = true; break; }
        if (r.actions.length) { newer.push(...r.actions); break; }
      }
      if (failed || newer.length) break;
      end = ranges[ranges.length - 1].from - 1n;
    }
    if (!failed) {
      if (newer.length) {
        remember(newer);
        return success(newer.slice(0, 10));
      }
      if (cached.empty) {
        // An empty result covered the window at the previous head. Recheck only if needed below.
        if (cached.head >= windowStart) {
          if (!budget.expired) cache[cacheKey] = { ...cached, head };
          return success([]);
        }
      } else {
        if (!budget.expired) cache[cacheKey] = { ...cached, head };
        return success(cached.actions ?? [cached.action]);
      }
    }
  }

  // The Reporter timestamp is only a hint. Always scan newest first from head
  // through the hint chunk, then continue backward if no action was found.
  const errors = [];
  const inHintPhase = hintBlock != null && hintBlock >= windowStart && hintBlock <= head;
  const lower = inHintPhase ? rangeAround(hintBlock, chunk, head, windowStart).from : windowStart;

  const scanDown = async (end, stop) => {
    let cursorEnd = end;
    while (cursorEnd >= stop) {
      const ranges = [];
      let cursor = cursorEnd;
      while (cursor >= stop && ranges.length < SCAN_CONCURRENCY) {
        const from = cursor >= chunk - 1n && cursor - chunk + 1n > stop ? cursor - chunk + 1n : stop;
        ranges.push({ from, to: cursor });
        if (from === 0n) break;
        cursor = from - 1n;
      }
      const results = await Promise.allSettled(ranges.map(readChunk));
      for (const settled of results) {
        if (settled.status === 'rejected') {
          errors.push(budget.expired ? 'SCAN_BUDGET' : String(settled.reason?.message ?? settled.reason));
        } else if (settled.value.errors.length) {
          errors.push(...settled.value.errors);
        } else {
          const actions = settled.value.actions.filter(withinWindow);
          if (actions.length) {
            remember(actions);
            return success(actions.slice(0, 10));
          }
        }
        if (errors.length) {
          return {
            actions: [...progress.actions],
            complete: false,
            reason: budget.expired ? 'SCAN_BUDGET' : 'log scan failed before covering the live window',
            errors,
          };
        }
      }
      const last = ranges[ranges.length - 1];
      if (last.from <= stop) break;
      cursorEnd = last.from - 1n;
    }
    return null;
  };

  if (inHintPhase) {
    const found = await scanDown(head, lower);
    if (found) return found;
    if (lower > windowStart) {
      const fallback = await scanDown(lower - 1n, windowStart);
      if (fallback) return fallback;
    }
  } else {
    const found = await scanDown(head, windowStart);
    if (found) return found;
  }

  // The initial lower bound is estimated. Verify it against the actual block
  // timestamp and extend backward until the full live window is covered.
  if (windowCutoff != null) {
    let boundary = windowStart;
    while (boundary > 0n) {
      const block = await safe(() => chain.getBlock({ blockNumber: boundary }));
      if (!block.ok) {
        return {
          actions: [...progress.actions],
          complete: false,
          reason: budget.expired ? 'SCAN_BUDGET' : 'live-window start block unavailable: ' + block.e,
          errors: [block.e],
        };
      }
      if (Number(block.v.timestamp) < Number(windowCutoff)) break;
      const to = boundary - 1n;
      const from = to >= chunk - 1n ? to - chunk + 1n : 0n;
      const found = await scanDown(to, from);
      if (found) return found;
      boundary = from;
    }
  }
  if (!budget.expired) {
    cache[cacheKey] = { empty: true, head, block: head, actions: [], action: null };
  }
  return success([]);
}

async function keeperHintTime(chain, cfg, nowSec, windowSeconds) {
  const reporter = cfg.reporter ?? '0x57be0545518ea564dee1e359719e7541fd701c3a';
  const strategy = cfg.aaveStrategy ?? '0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd';
  const read = await safe(() => chain.read(reporter, REPORTER_LAST_REPORT_ABI, 'lastReport', [strategy]));
  if (!read.ok || read.v == null) return null;
  const ts = Number(read.v);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  if (Number(nowSec) - ts > Number(windowSeconds) || ts > Number(nowSec)) return null;
  return ts;
}

async function scanAgentActivity({ chain: baseChain, cfg, head, nowSec, logChunk, signer3b, requestStartedAt, skip = {}, requestDeadlineMs = REQUEST_DEADLINE_MS }) {
  const keeperWindowSeconds = 2 * (cfg.activity?.keeperCadenceSeconds ?? 43_200);
  const rebalancerWindowSeconds = cfg.activity?.rebalancerLiveWindowSeconds ?? 86_400;
  const requested = Number(cfg.activity?.scanBudgetMs ?? SCAN_BUDGET_MS);
  const budgetMs = Math.min(
    Number.isFinite(requested) && requested >= 0 ? requested : SCAN_BUDGET_MS,
    Math.max(0, requestDeadlineMs - (Date.now() - requestStartedAt)),
  );
  const budget = createScanBudget(budgetMs);
  const chain = budgetChain(baseChain, budget);
  // One shared limit keeps the combined keeper and rebalancer scans within a small RPC load.
  const limit = makeLimiter(SCAN_CONCURRENCY, budget);
  const progress = { keeper: { actions: [] }, rebalancer3b: { actions: [] } };
  const results = { keeper: null, rebalancer3b: null };

  const timedOut = (key) => ({
    actions: [...progress[key].actions],
    complete: false,
    reason: 'SCAN_BUDGET',
    errors: [],
  });

  const run = async () => {
    const skipped = () => ({ actions: [], complete: true, reason: null, errors: [], skipped: true });
    for (const key of ['keeper', 'rebalancer3b']) {
      if (skip[key]) results[key] = skipped();
    }
    if (skip.keeper && skip.rebalancer3b) return;
    const clock = await blockClock(chain, head, nowSec);
    const keeperWindowStart = clock(nowSec - keeperWindowSeconds - 10);
    const rebalancerWindowStart = clock(nowSec - rebalancerWindowSeconds - 10);
    const cachedKeeper = actionScanCache().keeper;
    const warmKeeper = Boolean(
      cachedKeeper?.action && cachedKeeper.head <= head &&
      cachedKeeper.action.time &&
      Date.parse(cachedKeeper.action.time) / 1000 >= nowSec - keeperWindowSeconds &&
      isKeeperAction({ txTo: cachedKeeper.action.to, keeper: cfg.keeper })
    );
    const hintTime = warmKeeper || skip.keeper ? null : await keeperHintTime(chain, cfg, nowSec, keeperWindowSeconds);
    const keeperTask = skip.keeper ? Promise.resolve() : scanLatestAction(chain, {
      specs: [
        { address: cfg.keeper, event: KEEPER_REPORTED, type: 'poke.report' },
        { address: cfg.keeper, event: KEEPER_ALLOC, type: 'poke.allocate' },
      ],
      match: (action) => isKeeperAction({ txTo: action.to, keeper: cfg.keeper }),
      cfg, head, windowStart: keeperWindowStart, chunk: logChunk, cacheKey: 'keeper',
      hintBlock: hintTime != null ? clock(hintTime) : null,
      windowCutoff: nowSec - keeperWindowSeconds, nowSec,
      budget, limit, progress: progress.keeper,
    }).then((r) => { if (!budget.expired) results.keeper = r; });

    const rebTask = skip.rebalancer3b ? Promise.resolve() : scanLatestAction(chain, {
      specs: [
        { address: cfg.guard, event: ALLOC_EVENT, type: 'setTargetDebt' },
        { address: cfg.guard, event: ALLOC_REQ, type: 'setTargetDebt' },
      ],
      match: (action) => isRebalancer3bAction({
        txFrom: action.from, txTo: action.to, eventCaller: action.caller,
        signer: signer3b, guard: cfg.guard, keeper: cfg.keeper,
      }),
      cfg, head, windowStart: rebalancerWindowStart, chunk: logChunk, cacheKey: 'rebalancer3b',
      budget, limit, progress: progress.rebalancer3b,
    }).then((r) => { if (!budget.expired) results.rebalancer3b = r; });

    await Promise.all([keeperTask, rebTask]);
  };

  try {
    await Promise.race([run(), budget.promise]);
  } catch (e) {
    const message = e instanceof Error ? e.message.split('\n')[0] : String(e);
    for (const key of ['keeper', 'rebalancer3b']) {
      if (!results[key]) {
        results[key] = budget.expired ? timedOut(key) : {
          actions: [...progress[key].actions], complete: false,
          reason: 'live-window start block unavailable: ' + message,
          errors: [message],
        };
      }
    }
  } finally {
    budget.stop();
  }
  return {
    keeperScan: results.keeper ?? timedOut('keeper'),
    rebScan: results.rebalancer3b ?? timedOut('rebalancer3b'),
    keeperWindowSeconds,
    rebalancerWindowSeconds,
  };
}

export function requestDeadline(cfg) {
  const value = Number(cfg?.activity?.requestDeadlineMs ?? REQUEST_DEADLINE_MS);
  return Number.isFinite(value) && value >= 0 ? Math.min(value, REQUEST_DEADLINE_MS) : REQUEST_DEADLINE_MS;
}

export function timedOutActivity({ cfg = loadAgentsConfig(), nowMs = Date.now(), snapshot = null } = {}) {
  const paused = Boolean(snapshot?.paused);
  const disabled = {
    keeper: configFlag(cfg, ['keeperEnabled', 'activity.keeperEnabled', 'keeper.enabled']) === false,
    rebalancer3b: configFlag(cfg, ['rebalancerEnabled', 'activity.rebalancerEnabled', 'rebalancer.enabled']) === false,
  };
  const agents = {};
  for (const key of ['sentinel', 'keeper', 'rebalancer3b', 'trading4']) {
    const previous = snapshot?.agents?.[key];
    if (previous) {
      agents[key] = previous;
      continue;
    }
    const tradingOff = key === 'trading4' && !cfg.tradingStrategy;
    const fixed = paused ? 'paused' : disabled[key] || tradingOff ? 'off' : null;
    agents[key] = {
      chainId: cfg.chainId,
      heartbeat: null,
      status: fixed ?? 'unknown',
      statusReason: fixed ? null : 'SCAN_BUDGET',
      lastActions: [],
      limits: {},
      partial: !fixed,
      errors: fixed ? [] : ['SCAN_BUDGET'],
    };
  }
  const trading = agents.trading4;
  const tradingOff = !cfg.tradingStrategy;
  agents.trading4 = {
    ...trading,
    status: tradingOff ? 'off' : (snapshot?.tradingAuthFailed ? 'unknown' : trading.status),
    statusReason: tradingOff ? null : (snapshot?.tradingAuthFailed ? 'authorization read failed' : trading.statusReason),
    pnl: { ...(trading.pnl ?? {}), dailyPnl: null, dailyPnlUsdc: null, dailyPnlPct: null, dailyPnlReason: 'SCAN_BUDGET' },
    dailyPnlReason: 'SCAN_BUDGET',
    partial: tradingOff ? Boolean(trading.partial) : true,
    errors: tradingOff ? (trading.errors ?? []) : [...new Set([...(trading.errors ?? []), 'SCAN_BUDGET', ...(snapshot?.tradingAuthFailed ? ['authorization read failed'] : [])])],
  };
  if (snapshot?.keeperAuthFailed && agents.keeper && !paused && !disabled.keeper) {
    agents.keeper = { ...agents.keeper, status: 'unknown', partial: true, statusReason: 'authorization read failed', errors: [...new Set([...(agents.keeper.errors ?? []), 'authorization read failed'])] };
  }
  if (snapshot?.rebalancerAuthFailed && agents.rebalancer3b && !paused && !disabled.rebalancer3b) {
    agents.rebalancer3b = { ...agents.rebalancer3b, status: 'unknown', partial: true, statusReason: 'authorization read failed', errors: [...new Set([...(agents.rebalancer3b.errors ?? []), 'authorization read failed'])] };
  }
  return {
    schema: ACTIVITY_SCHEMA,
    readAtMs: nowMs,
    chainId: cfg.chainId,
    vault: String(cfg.vault ?? '').toLowerCase(),
    sentinel: null,
    agents,
    entries: [],
    errors: ['SCAN_BUDGET'],
    partial: true,
    reads: { vault: false, keeper: false, guard: false },
    blockNumber: snapshot?.blockNumber ?? null,
    facts: { totalAssets: null, totalIdle: null },
    historyWindow: activityHistoryWindow(cfg, null),
  };
}

function activityHistoryWindow(cfg, head) {
  const keeperSeconds = 2 * (cfg.activity?.keeperCadenceSeconds ?? 43_200);
  const rebSeconds = cfg.activity?.rebalancerLiveWindowSeconds ?? 86_400;
  const tradingBlocks = BigInt(cfg.activity?.logLookbackBlocks ?? 50_000);
  return {
    kind: 'agent-live-windows',
    // The legacy fields describe the trading agent's block lookback only.
    blocks: tradingBlocks.toString(),
    fromBlock: head == null ? null : (head > tradingBlocks ? head - tradingBlocks : 0n).toString(),
    keeperSeconds,
    rebalancer3bSeconds: rebSeconds,
    tradingBlocks: tradingBlocks.toString(),
    note: 'Keeper searches up to ' + keeperSeconds + ' seconds and Rebalancer 3B up to ' + rebSeconds +
      ' seconds by block timestamp, stopping at the latest attributed action. Trading uses the last ' +
      tradingBlocks + ' blocks. PnL flow scans are separate.',
  };
}

export async function collectV1Activity({ cfg = loadAgentsConfig(), transport, nowMs = Date.now(), startedAt = Date.now(), snapshotState = null } = {}) {
  const deadlineMs = requestDeadline(cfg);
  const budget = createScanBudget(Math.max(0, deadlineMs - (Date.now() - startedAt)));
  // Per-request snapshot. A previous request's agent statuses must not be reused.
  const state = { snapshot: null, snapshotState };
  try {
    const chain = budgetChain(clientFrom(transport, cfg), budget, { interrupt: true });
    return await Promise.race([
      collectWithinDeadline({ cfg, nowMs, chain, budget, state, startedAt, deadlineMs }),
      budget.promise.then(() => new Promise((resolve) => {
        // Let interrupted reads settle into a structured partial response first.
        setTimeout(resolve, 100);
      })).then(() => state.result ?? timedOutActivity({ cfg, nowMs, snapshot: state.snapshot })),
    ]);
  } finally {
    budget.stop();
  }
}

async function collectWithinDeadline({ cfg, nowMs, chain, budget: requestBudget, state, startedAt: requestStartedAt, deadlineMs }) {
  const errors = [];
  const blockR = await safe(() => chain.getBlock({ blockTag: 'latest' }));
  if (!blockR.ok) {
    if (requestBudget.expired) return timedOutActivity({ cfg, nowMs, snapshot: state.snapshot });
    throw new Error('block read failed');
  }
  const nowSec = Number(blockR.v.timestamp);
  const heartbeat = isoFromSeconds(nowSec);
  const head = blockR.v.number ?? (await chain.getBlockNumber());
  const pin = head;
  const lookback = BigInt(cfg.activity.logLookbackBlocks ?? 50_000);
  const logChunk = BigInt(cfg.activity.logChunkBlocks ?? 9_000);
  const fromBlock = head > lookback ? head - lookback : 0n;
  const historyWindow = activityHistoryWindow(cfg, head);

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

  const paused = Boolean(vaultShut.ok && vaultShut.v);
  const keeperEnabled = configFlag(cfg, ['keeperEnabled', 'activity.keeperEnabled', 'keeper.enabled']) ?? true;
  const rebalancerEnabled = configFlag(cfg, ['rebalancerEnabled', 'activity.rebalancerEnabled', 'rebalancer.enabled']) ?? true;
  const tradingAuth = cfg.tradingStrategy && trader
    ? await safe(() => chain.read(cfg.tradingStrategy, tradingAbi, 'isTrader', [trader], pin))
    : { ok: true, v: false };
  const snapshotNow = {
    paused,
    blockNumber: String(head),
    tradingAuthFailed: Boolean(cfg.tradingStrategy) && !tradingAuth.ok,
    keeperAuthFailed: !keeperAlloc.ok || (!preview.ok && Boolean(keeperAlloc.v)),
    rebalancerAuthFailed: Boolean(signer3b && !rebAlloc.ok),
  };
  state.snapshot = snapshotNow;
  if (state.snapshotState) state.snapshotState.activitySnapshot = snapshotNow;
  const skip = {
    keeper: paused || !keeperEnabled || (keeperAlloc.ok && !keeperAlloc.v),
    rebalancer3b: paused || !rebalancerEnabled || !signer3b || (rebAlloc.ok && !rebAlloc.v),
  };
  const { keeperScan, rebScan, keeperWindowSeconds, rebalancerWindowSeconds } = await scanAgentActivity({
    chain, cfg, head, nowSec, logChunk, signer3b, requestStartedAt, skip,
    // Leave part of the overall deadline for the PnL scan.
    requestDeadlineMs: Math.max(0, deadlineMs - Math.min(3_000, Math.floor(deadlineMs / 5))),
  });
  state.snapshot.agents = Object.fromEntries(
    [['keeper', keeperScan], ['rebalancer3b', rebScan]].map(([key, scan]) => [key, {
      chainId: cfg.chainId,
      heartbeat,
      status: paused ? 'paused' : skip[key] ? 'off' : (!scan.complete ? 'unknown' :
        deriveAgentStatus({
          paused: false,
          authorized: true,
          lastActionAtSec: latestActionTimeSec(scan.actions),
          nowSec,
          liveWindowSeconds: key === 'keeper' ? keeperWindowSeconds : rebalancerWindowSeconds,
          scanComplete: scan.complete,
          holdingWhenNoAction: key === 'rebalancer3b',
        })),
      statusReason: scan.reason ?? null,
      lastActions: scan.actions,
      limits: {},
      partial: !scan.complete,
      errors: scan.errors,
    }])
  );
  for (const [key, failed] of [
    ['keeper', snapshotNow.keeperAuthFailed],
    ['rebalancer3b', snapshotNow.rebalancerAuthFailed],
  ]) {
    if (!failed || paused || skip[key]) continue;
    const agent = state.snapshot.agents[key];
    state.snapshot.agents[key] = {
      ...agent,
      status: 'unknown',
      statusReason: 'authorization read failed',
      partial: true,
      errors: [...new Set([...agent.errors, 'authorization read failed'])],
    };
  }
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
      const { loadInception, sinceStartFromSnapshot, inceptionSubjectError, NO_INCEPTION } = await import('../../../../scripts/agents/lib/inception.js');
      const loaded = loadInception();
      const subjectError = loaded ? inceptionSubjectError(loaded, { ...cfg, tradingStrategy: null }) : NO_INCEPTION;
      const inception = subjectError ? null : loaded;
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
      computed.sinceStartReason = subjectError ?? NO_INCEPTION;
      if (inception?.block != null) {
        const { vaultStrategyTransfers } = await import('../../../../scripts/agents/lib/logs.js');
        const after = await flowTransfers(chain, {
          asset: cfg.asset,
          vault: cfg.vault,
          strategy: cfg.aaveStrategy,
          fromBlock: BigInt(inception.block) + 1n,
          toBlock: head,
        }, cfg);
        const since = sinceStartFromSnapshot({ equityNow: assetsNow.v, snapshot: inception, flowsAfter: after, gasUsdc: 0n });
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
        sinceStartReason: 'READ_FAILED',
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
    const requestedTradeBudget = Number(cfg.activity?.scanBudgetMs ?? SCAN_BUDGET_MS);
    const tradeBudget = createScanBudget(Number.isFinite(requestedTradeBudget) && requestedTradeBudget >= 0 ? requestedTradeBudget : SCAN_BUDGET_MS);
    const tradeChain = budgetChain(chain, tradeBudget, { interrupt: true });
    const pos = await safe(() => chain.read(cfg.tradingStrategy, tradingAbi, 'getPositionState', undefined, pin));
    if (!pos.ok) snapshotNow.tradingAuthFailed = true;
    const lim = await safe(() => chain.read(cfg.tradingStrategy, tradingAbi, 'limits', undefined, pin));
    const shut = await safe(() => chain.read(cfg.tradingStrategy, tradingAbi, 'isShutdown', undefined, pin));
    const tradeLogs = await logsFor(tradeChain, cfg.tradingStrategy, TRADE_EVENT, fromBlock, head, logChunk);
    const flatLogs = await logsFor(tradeChain, cfg.tradingStrategy, FLAT_EVENT, fromBlock, head, logChunk);
    const tradeLogErrors = [...tradeLogs.errors, ...flatLogs.errors];
    const lastActions = [];
    for (const l of [...tradeLogs.logs, ...flatLogs.logs].slice(-20)) {
      const action = await actionFromLog(tradeChain, l, l.eventName === 'PositionFlattened' ? 'flattenToUSDC' : 'executeTrade', cfg.chainId);
      tradeLogErrors.push(...(action.readErrors ?? []));
      delete action.readErrors;
      // Without the sender and target the log cannot be attributed, so it cannot be ruled out as a trade.
      if (!action.from || !action.to) tradeLogErrors.push('sender or target unavailable for ' + (action.txHash ?? 'log'));
      if (isTradingAction({ txFrom: action.from, txTo: action.to, trader, strategy: cfg.tradingStrategy })) lastActions.push(action);
    }
    // Snapshot before PnL reads add their own errors; only log and attribution reads decide scan completeness.
    const tradeScanErrors = [...tradeLogErrors];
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
        const rec = await safe(() => tradeChain.getTransactionReceipt({ hash: a.txHash }));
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
        const dayBlock = await blockAtOrBefore(tradeChain, utcDayStart(nowSec));
        if (!dayBlock) flowsIncomplete = true;
        else {
          const scanned = await flowTransfers(tradeChain, {
            asset: cfg.asset,
            vault: cfg.tradingVault ?? cfg.vault,
            strategy: cfg.tradingStrategy,
            fromBlock: dayBlock.number,
            toBlock: head,
          }, cfg);
          flows.push(...scanned);
        }
      } catch (e) {
        flowsIncomplete = true;
        tradeLogErrors.push('flows incomplete: ' + (e instanceof Error ? e.message.split('\n')[0] : String(e)));
      }
      const { loadInception, sinceStartFromSnapshot, inceptionSubjectError, NO_INCEPTION, GAS_UNKNOWN, FLOWS_INCOMPLETE } = await import('../../../../scripts/agents/lib/inception.js');
      const loaded = loadInception();
      const subjectError = loaded ? inceptionSubjectError(loaded, cfg) : NO_INCEPTION;
      const inception = subjectError ? null : loaded;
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
      computed.sinceStartReason = !loaded
        ? NO_INCEPTION
        : subjectError
          ? subjectError
          : gasUnknown
            ? GAS_UNKNOWN
            : flowsIncomplete
              ? FLOWS_INCOMPLETE
              : null;
      if (inception?.block != null && !flowsIncomplete && chain._pc) {
        try {
          const { vaultStrategyTransfers } = await import('../../../../scripts/agents/lib/logs.js');
          const { gasSince } = await import('../../../../scripts/agents/lib/gas.js');
          const { GAS_INCOMPLETE } = await import('../../../../scripts/agents/lib/inception.js');
          const gasScan = await gasSince(tradeChain, cfg, BigInt(inception.block) + 1n, head);
          if (!gasScan.ok) {
            computed.sinceStart = null;
            computed.sinceStartReason = GAS_INCOMPLETE;
            tradeLogErrors.push('since-start gas incomplete: ' + (gasScan.error ?? 'receipt missing'));
          } else {
            const after = await flowTransfers(tradeChain, {
              asset: cfg.asset,
              vault: cfg.tradingVault ?? cfg.vault,
              strategy: cfg.tradingStrategy,
              fromBlock: BigInt(inception.block) + 1n,
              toBlock: head,
            }, cfg);
            const sinceGas = gasToUsdc(gasScan.gasWei, ethRound.v[1], feedRound.v[1]);
            const since = sinceStartFromSnapshot({ equityNow: eq, snapshot: inception, flowsAfter: after, gasUsdc: sinceGas });
            computed.sinceStart = since.sinceStart;
            computed.sinceStartReason = since.reason;
          }
        } catch (e) {
          computed.sinceStart = null;
          computed.sinceStartReason = 'GAS_INCOMPLETE';
          tradeLogErrors.push('since-start gas incomplete: ' + (e instanceof Error ? e.message.split('\n')[0] : String(e)));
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
    const tradingAuthFailed = Boolean(cfg.tradingStrategy) && (!tradingAuth.ok || !pos.ok);
    const tradingAuthorized = Boolean(cfg.tradingStrategy) && tradingAuth.ok && Boolean(tradingAuth.v) && pos.ok;
    // Funded means the strategy holds USDC or WETH (getPositionState balances, already read above).
    const tradingFunded = pos.ok && (BigInt(pos.v.idleUsdc ?? pos.v[0] ?? 0n) > 0n || BigInt(pos.v.heldWeth ?? pos.v[1] ?? 0n) > 0n);
    const tradingShutdownReadFailed = !shut.ok;
    const tradingScanComplete = tradeScanErrors.length === 0;
    let tradingStatus;
    let tradingStatusReason = null;
    if (tradingAuthFailed) {
      tradingStatus = 'unknown';
      tradingStatusReason = 'authorization read failed';
    } else if (tradingShutdownReadFailed && !tradingPaused) {
      tradingStatus = 'unknown';
      tradingStatusReason = 'shutdown read failed';
    } else {
      tradingStatus = deriveAgentStatus({
        paused: tradingPaused,
        // An unfunded strategy is off, even if it traded earlier in the window.
        authorized: tradingAuthorized && tradingFunded,
        lastActionAtSec: latestActionTimeSec(lastActions),
        nowSec,
        liveWindowSeconds: 2 * (cfg.activity?.tradingCadenceSeconds ?? 14_400),
        scanComplete: tradingScanComplete,
        // Funded and authorized with no action in the window means the trader is holding, like 3B.
        holdingWhenNoAction: tradingFunded && tradingAuthorized,
      });
      if (tradingStatus === 'unknown') tradingStatusReason = 'scan did not cover the live window';
    }
    trading = {
      chainId: cfg.chainId,
      heartbeat,
      statusReason: tradingStatusReason,
      status: tradingStatus,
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
      partial: Boolean(trading.logErrors?.length) || !tradingScanComplete || (tradingShutdownReadFailed && !tradingPaused),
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
    tradeBudget.stop();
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

  for (const [key, agent, scan] of [
    ['keeper', agents.keeper, keeperScan],
    ['rebalancer3b', agents.rebalancer3b, rebScan],
  ]) {
    const enabled = key === 'keeper' ? keeperEnabled : rebalancerEnabled;
    const authFailed = key === 'keeper'
      ? (!keeperAlloc.ok || (!preview.ok && Boolean(keeperAlloc.ok && keeperAlloc.v)))
      : Boolean(signer3b && !rebAlloc.ok);
    const fixed = paused ? 'paused' : !enabled ? 'off' : skip[key] ? 'off' : null;

    if (fixed) {
      agent.status = fixed;
      agent.statusReason = null;
      continue;
    }
    if (!scan.complete || scan.errors.length) {
      agent.status = 'unknown';
      agent.partial = true;
      agent.statusReason = scan.reason ?? 'scan did not cover the live window';
    }
    if (authFailed) {
      agent.status = 'unknown';
      agent.partial = true;
      const error = 'authorization read failed';
      agent.statusReason = requestBudget.expired ? 'SCAN_BUDGET' : error;
      agent.errors = [...agent.errors, error];
    }
  }

  const pnlCap = [...(trading.errors ?? []), ...(trading.logErrors ?? [])].some((e) => String(e).includes('PNL_CHUNK_CAP'));
  if ((requestBudget.expired && (!trading.pnl || trading.pnl.dailyPnlUsdc == null || trading.partial)) || pnlCap ||
      (requestBudget.expired && trading.partial)) {
    const reason = requestBudget.expired ? 'SCAN_BUDGET' : 'PNL_CHUNK_CAP';
    trading.pnl = {
      equityUsdc: null,
      sinceStartPnlUsdc: null,
      ...(trading.pnl ?? {}),
      dailyPnl: null,
      dailyPnlUsdc: null,
      dailyPnlPct: null,
      dailyPnlReason: reason,
    };
    trading.dailyPnlReason = reason;
    trading.partial = true;
    trading.errors = [...new Set([...(trading.errors ?? []), reason])];
  }
  if (requestBudget.expired) {
    trading.partial = true;
    trading.errors = [...new Set([...(trading.errors ?? []), 'SCAN_BUDGET'])];
  }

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

  const result = {
    schema: ACTIVITY_SCHEMA,
    readAtMs: nowMs,
    chainId: cfg.chainId,
    vault: cfg.vault.toLowerCase(),
    sentinel,
    agents,
    entries,
    errors: [...errors, ...keeperLogErrors, ...rebLogErrors, ...(trading.errors ?? [])],
    partial: requestBudget.expired || agents.keeper.partial || agents.rebalancer3b.partial ||
      keeperLogErrors.length + rebLogErrors.length + (trading.errors?.length ?? 0) > 0 || keeperScan.complete === false || rebScan.complete === false,
    reads: { vault: vaultAssets.ok, keeper: preview.ok, guard: configs.ok },
    blockNumber: snapshot.blockNumber,
    facts: {
      totalAssets: vaultAssets.ok ? usdcToDecimal(vaultAssets.v) : null,
      totalIdle: vaultIdle.ok ? usdcToDecimal(vaultIdle.v) : null,
    },
    historyWindow,
  };
  state.result = result;
  state.snapshot = { ...state.snapshot, agents };
  return result;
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
