#!/usr/bin/env node
/**
 * Agent 3B interim rebalancer. Dry-run by default (eth_call / estimateGas).
 * --live sends guard.setTargetDebt. Run after the poke job.
 *
 *   node --experimental-strip-types scripts/agents/agent3b-runner.mjs
 *   node --experimental-strip-types scripts/agents/agent3b-runner.mjs --live
 */
import { encodeFunctionData } from 'viem';
import { loadAgentConfig } from './lib/loadConfig.js';
import { publicClientFor, walletClientFor, readFeed, readConfigs } from './lib/chain.js';
import { vaultAbi, strategyAbi, guardAbi, keeperAbi } from './lib/abis.js';
import { computeTargetDebt, computeSleeveTarget, planAfterPoke } from './lib/target.js';
import { usdcFromDecimal, usdcToDecimal } from './lib/units.js';
import { parseRunnerArgs, stopFilePresent, appendLog, loadAccountFromEnv, checkGasFloor, envPaths } from './lib/runner.js';
import { readSentinelV1 } from './lib/sentinelV1.js';

const HELP = `agent3b-runner — interim Agent 3B rebalancer (Base Sepolia v1)
  default: dry-run (eth_call / estimateGas only)
  --live     send setTargetDebt (requires VERIYIELD_AGENT_KEY_FILE)
  --loop     keep running
  --help
Env: VERIYIELD_AGENT_KEY_FILE, VERIYIELD_AGENT_STOP_FILE, VERIYIELD_AGENT_LOG_FILE
`;

async function readStrategyState(client, cfg, strategy) {
  const [params, estimated, shut, configs, lastMove] = await Promise.all([
    client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'strategies', args: [strategy] }),
    client.readContract({ address: strategy, abi: strategyAbi, functionName: 'estimatedAssets' }).catch(() => null),
    client.readContract({ address: strategy, abi: strategyAbi, functionName: 'isShutdown' }).catch(() => null),
    readConfigs(client, cfg.guard, strategy),
    client.readContract({ address: cfg.guard, abi: guardAbi, functionName: 'lastMove', args: [strategy] }),
  ]);
  return {
    strategy: { activation: params[0], currentDebt: params[2], estimatedAssets: estimated, isShutdown: shut },
    guardPartial: { ...configs, lastMove },
  };
}

async function runOnce({ cfg, client, live, account, paths }) {
  const now = Math.floor(Date.now() / 1000);
  if (stopFilePresent(paths.stopFile)) {
    const ev = { type: 'STOP', agent: 'rebalancer3b', detail: 'stop file present' };
    appendLog(paths.logFile, ev);
    return ev;
  }

  const sentinel = await readSentinelV1(client, cfg, now);
  const [totalAssets, totalIdle, vaultShut, epochMoveBps, cooldown, minIdleBps, movedThisEpoch, epochStart, usdcFeed, preview] = await Promise.all([
    client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'totalAssets' }),
    client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'totalIdle' }),
    client.readContract({ address: cfg.vault, abi: vaultAbi, functionName: 'isShutdown' }),
    client.readContract({ address: cfg.guard, abi: guardAbi, functionName: 'epochMoveBps' }),
    client.readContract({ address: cfg.guard, abi: guardAbi, functionName: 'cooldown' }),
    client.readContract({ address: cfg.guard, abi: guardAbi, functionName: 'minIdleBps' }),
    client.readContract({ address: cfg.guard, abi: guardAbi, functionName: 'movedThisEpoch' }),
    client.readContract({ address: cfg.guard, abi: guardAbi, functionName: 'epochStart' }),
    readFeed(client, cfg.usdcUsdFeed),
    client.readContract({ address: cfg.keeper, abi: keeperAbi, functionName: 'preview' }),
  ]);

  const poke = planAfterPoke({ pokeCanAllocate: preview[1], pokeCanReport: preview[0] });
  const signer = account?.address ?? null;
  const isAllocator = signer ? await client.readContract({ address: cfg.guard, abi: guardAbi, functionName: 'allocators', args: [signer] }) : false;

  const vault = { totalAssets, totalIdle, isShutdown: vaultShut };
  const usdcRules = { maxAgeSeconds: cfg.sentinel.feedHeartbeatSeconds + cfg.sentinel.stalenessMarginSeconds, pegMin: 98_000_000n, pegMax: 102_000_000n };
  const policyBase = { ...cfg.rebalancer, idleBufferBps: 0, proposalBlockedFromTier: 'WARNING' };

  const decisions = [];
  if (poke.skip) {
    decisions.push({ strategy: cfg.aaveStrategy, role: 'aave', ...poke, action: 'hold' });
  }

  const strategies = [{ address: cfg.aaveStrategy, role: 'aave' }];
  if (cfg.tradingStrategy) strategies.push({ address: cfg.tradingStrategy, role: 'trading' });

  for (const s of strategies) {
    if (s.role === 'aave' && poke.skip) continue;
    const st = await readStrategyState(client, cfg, s.address);
    const snapshot = {
      now: Number((await client.getBlock()).timestamp),
      sentinelTier: sentinel.result.tier,
      vault,
      strategy: st.strategy,
      guard: { ...st.guardPartial, epochMoveBps, cooldown, minIdleBps, movedThisEpoch, epochStart },
      usdcFeed: { roundId: usdcFeed.roundId, answer: usdcFeed.answer, updatedAt: usdcFeed.updatedAt, answeredInRound: usdcFeed.answeredInRound },
      usdcRules,
    };
    const policy = { ...policyBase, targetDebtBps: Number(st.guardPartial.capBps) };
    let plan;
    if (s.role === 'trading') {
      plan = computeSleeveTarget(snapshot, usdcFromDecimal(cfg.rebalancer.tradingSleeveUsdc), policy);
    } else {
      plan = computeTargetDebt(snapshot, policy);
    }
    decisions.push({ strategy: s.address, role: s.role, ...plan, targetDebt: plan.targetDebt?.toString() ?? null, currentDebt: plan.currentDebt?.toString() ?? st.strategy.currentDebt.toString(), maxLossBps: plan.maxLossBps?.toString() ?? null });
  }

  const summary = {
    type: 'PLAN',
    agent: 'rebalancer3b',
    live,
    sentinelTier: sentinel.result.tier,
    signer,
    isAllocator,
    pokeCanAllocate: preview[1],
    decisions,
  };
  appendLog(paths.logFile, summary);

  if (!live) {
    for (const d of decisions) {
      if (d.action !== 'setTargetDebt') continue;
      const data = encodeFunctionData({ abi: guardAbi, functionName: 'setTargetDebt', args: [d.strategy, BigInt(d.targetDebt), BigInt(d.maxLossBps)] });
      try {
        await client.call({ to: cfg.guard, data, account: signer ?? undefined });
        d.simulated = true;
      } catch (e) {
        d.simulated = false;
        d.simError = e instanceof Error ? e.message.split('\n')[0] : String(e);
      }
    }
    return summary;
  }

  if (!account) throw new Error(' --live requires VERIYIELD_AGENT_KEY_FILE');
  if (!isAllocator) {
    const ev = { type: 'SKIP', agent: 'rebalancer3b', code: 'NOT_ALLOCATOR', detail: 'allocators(signer) is false' };
    appendLog(paths.logFile, ev);
    return ev;
  }
  const gas = await checkGasFloor(client, account.address, cfg.runner.gasFloorWei);
  if (!gas.ok) {
    const ev = { type: 'SKIP', agent: 'rebalancer3b', code: 'GAS_FLOOR', detail: 'native balance below gas floor' };
    appendLog(paths.logFile, ev);
    return ev;
  }
  const wallet = walletClientFor(account, cfg.rpcUrls);
  const sent = [];
  for (const d of decisions) {
    if (d.action !== 'setTargetDebt') continue;
    const hash = await wallet.writeContract({
      address: cfg.guard,
      abi: guardAbi,
      functionName: 'setTargetDebt',
      args: [d.strategy, BigInt(d.targetDebt), BigInt(d.maxLossBps)],
    });
    sent.push({ strategy: d.strategy, txHash: hash, targetDebt: usdcToDecimal(BigInt(d.targetDebt)) });
    appendLog(paths.logFile, { type: 'SET_TARGET_DEBT', agent: 'rebalancer3b', chainId: cfg.chainId, txHash: hash, strategy: d.strategy });
  }
  return { ...summary, sent };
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
  const account = args.live ? loadAccountFromEnv(process.env, paths.keyFileEnv) : (process.env[paths.keyFileEnv] ? loadAccountFromEnv(process.env, paths.keyFileEnv) : null);
  const tick = async () => {
    const result = await runOnce({ cfg, client, live: args.live, account, paths });
    process.stdout.write(JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) + '\n');
    return result;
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

const isDirect = process.argv[1] && process.argv[1].endsWith('agent3b-runner.mjs');
if (isDirect) {
  main().then((c) => process.exit(c)).catch((e) => {
    process.stderr.write(String(e?.message ?? e) + '\n');
    process.exit(1);
  });
}
