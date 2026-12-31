/**
 * Build a SentinelSnapshot for the live v1 stack and call the shared evaluateSentinel.
 * All reads are pinned to one block so the sequencer timestamp matches that block.
 */
import { evaluateSentinel } from '../../../cre/peg-rate-verification/sentinel.ts';
import { feedAbi, guardianAbi, hookAbi, seqAbi, strategyAbi, vaultAbi } from './abis.js';
import { isLegacyMissingFunction, readConfigs } from './chain.js';

export function sentinelPolicyFromConfig(cfg) {
  const s = cfg.sentinel;
  return {
    chainId: s.chainId,
    depeg: s.depeg,
    capUtilization: s.capUtilization,
    idleCriticalFractionBps: s.idleCriticalFractionBps,
    reporter: s.reporter,
    strategyLoss: s.strategyLoss,
    deallocateMaxLossBps: s.deallocateMaxLossBps,
    pauseMaxSeconds: s.pauseMaxSeconds,
    feed: {
      heartbeatSeconds: s.feedHeartbeatSeconds,
      stalenessMarginSeconds: s.stalenessMarginSeconds,
      lateGraceSeconds: s.feedLateGraceSeconds,
      criticalHeadroomSeconds: s.feedCriticalHeadroomSeconds,
      hookDepegMin: BigInt(s.hookDepegMin),
      hookDepegMax: BigInt(s.hookDepegMax),
    },
    sequencerGraceSeconds: s.sequencerGraceSeconds,
    expectShutdown: false,
  };
}

async function tryRead(fn) {
  try {
    return { ok: true, v: await fn() };
  } catch (e) {
    return { ok: false, e: e instanceof Error ? e.message : String(e), err: e };
  }
}

export async function readSentinelV1(client, cfg, nowSeconds) {
  const errors = {};
  const notApplicable = [];
  const take = (key, r) => {
    if (r.ok) return r.v;
    errors[key] = r.e;
    return null;
  };
  const block = await client.getBlock({ blockTag: 'latest' });
  const blockNumber = block.number;
  const at = { blockNumber };
  const readAt = Number(block.timestamp);
  const feedRound = take('feed.round', await tryRead(() => client.readContract({ address: cfg.usdcUsdFeed, abi: feedAbi, functionName: 'latestRoundData', ...at })));
  const feedDec = take('feed.decimals', await tryRead(() => client.readContract({ address: cfg.usdcUsdFeed, abi: feedAbi, functionName: 'decimals', ...at })));
  const seqRound = take('sequencer.round', await tryRead(() => client.readContract({ address: cfg.sequencerFeed, abi: feedAbi, functionName: 'latestRoundData', ...at })));
  const bypass = take('sequencer.testnetBypass', await tryRead(() => client.readContract({ address: cfg.sequencerFeed, abi: seqAbi, functionName: 'isTestnetSequencerBypass', ...at })));
  const totalAssets = take('vault.totalAssets', await tryRead(() => client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'totalAssets', ...at })));
  const totalIdle = take('vault.totalIdle', await tryRead(() => client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'totalIdle', ...at })));
  const vaultShut = take('vault.isShutdown', await tryRead(() => client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'isShutdown', ...at })));
  const strat = take('strategy.params', await tryRead(() => client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'strategies', args: [cfg.aaveStrategy], ...at })));
  const stratAssets = take('strategy.totalAssets', await tryRead(() => client.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'totalAssets', ...at })));
  const shutRead = await tryRead(() => client.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'isShutdown', ...at }));
  const emergRead = await tryRead(() => client.readContract({ address: cfg.aaveStrategy, abi: strategyAbi, functionName: 'emergencyAdmin', ...at }));
  let stratShut = null;
  let emergency = null;
  if (shutRead.ok) stratShut = shutRead.v;
  else if (isLegacyMissingFunction(shutRead.err ?? shutRead.e)) notApplicable.push('strategy.isShutdown');
  else errors['strategy.isShutdown'] = shutRead.e;
  if (emergRead.ok) emergency = emergRead.v;
  else if (isLegacyMissingFunction(emergRead.err ?? emergRead.e)) notApplicable.push('strategy.emergencyAdmin');
  else errors['strategy.emergencyAdmin'] = emergRead.e;
  const guardian = take('guardian', await tryRead(() => client.readContract({ address: cfg.guardianModule, abi: guardianAbi, functionName: 'guardian', ...at })));
  const hookCap = take('hook.cap', await tryRead(() => client.readContract({ address: cfg.hook, abi: hookAbi, functionName: 'cap', ...at })));
  const launch = take('hook.launchUnpaused', await tryRead(() => client.readContract({ address: cfg.hook, abi: hookAbi, functionName: 'launchUnpaused', ...at })));
  const pausedUntil = take('hook.pausedUntil', await tryRead(() => client.readContract({ address: cfg.hook, abi: hookAbi, functionName: 'pausedUntil', ...at })));
  const pauseUsed = take('hook.pauseUsed', await tryRead(() => client.readContract({ address: cfg.hook, abi: hookAbi, functionName: 'pauseUsed', ...at })));
  const configs = await readConfigs(client, cfg.guard, cfg.aaveStrategy, blockNumber).catch((e) => {
    errors['allocator.configs'] = e.message;
    return null;
  });
  const minIdle = take('allocator.minIdleBps', await tryRead(() => client.readContract({ address: cfg.guard, abi: [{ type: 'function', name: 'minIdleBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }], functionName: 'minIdleBps', ...at })));

  const round = (v) => (v ? { roundId: v[0], answer: v[1], startedAt: v[2], updatedAt: v[3], answeredInRound: v[4] } : null);
  const snapshot = {
    readAt: readAt || nowSeconds,
    readAtSource: 'block',
    blockNumber: block.number?.toString() ?? null,
    addresses: {
      guardianModule: cfg.guardianModule,
      vault: cfg.vault,
      strategy: cfg.aaveStrategy,
      hook: cfg.hook,
      feed: cfg.usdcUsdFeed,
      sequencerFeed: cfg.sequencerFeed,
    },
    guardian,
    feed: { round: round(feedRound), decimals: feedDec == null ? null : Number(feedDec) },
    sequencer: { round: round(seqRound), testnetBypass: bypass },
    vault: { totalAssets, totalIdle, isShutdown: vaultShut },
    strategy: {
      currentDebt: strat ? strat[2] : null,
      maxDebt: strat ? strat[3] : null,
      lastReport: strat ? strat[1] : null,
      totalAssets: stratAssets,
      isShutdown: stratShut,
      emergencyAdmin: emergency,
    },
    hook: { cap: hookCap, launchUnpaused: launch, pausedUntil, pauseUsed },
    allocator: { minIdleBps: minIdle, capAbs: configs?.capAbs ?? null, capBps: configs?.capBps ?? null },
    errors,
    notApplicable,
  };
  const result = evaluateSentinel(snapshot, sentinelPolicyFromConfig(cfg));
  return { snapshot, result, block, notApplicable };
}
