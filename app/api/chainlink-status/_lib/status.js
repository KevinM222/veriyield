// Read-only Chainlink status for the dashboard. It runs the SAME check code the CRE workflow runs
// (cre/peg-rate-verification: report builders, decoders, thresholds) over public JSON-RPC, from this
// server. It is an off-chain runner. It is NOT a Chainlink CRE DON run: no CRE capability, no DON
// consensus, nothing deployed. It signs nothing, sends nothing, and needs no key or environment secret.
import { httpTransport, runProfile } from '../../../../cre/peg-rate-verification/live';
import { chainCalls, decodeChain } from '../../../../cre/peg-rate-verification/monitor';
import { encodeAggregate3 } from '../../../../cre/peg-rate-verification/multicall';
import { decodeAggregate3 } from '../../../../cre/peg-rate-verification/multicall';
import { decodeSepolia, sepoliaCalls } from '../../../../cre/peg-rate-verification/sepolia';
import simulation from '../../../../cre/peg-rate-verification/config.simulation.json';
import sepoliaConfig from '../../../../cre/peg-rate-verification/config.sepolia.json';
import sepoliaV2Config from '../../../../cre/peg-rate-verification/config.sepolia-v2.json';
import { hydrateV2Profile, readCandidateManifest } from '../../../../cre/peg-rate-verification/loadV2Config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { degradeView, endpointReasons, factsReadLag, factsReadLagSeconds, probeChain, probeEndpoints } from './rpcSanity';

export const SCHEMA = 'veriyield.chainlink-status/v1';
export const TTL_SECONDS = 120;
export const ERROR_TTL_SECONDS = 30;
export const RUN_TIMEOUT_MS = 20_000;

export const RUNNER = Object.freeze({
  type: 'off-chain-runner',
  creDonRun: false,
  source: 'cre/peg-rate-verification live harness over public RPCs',
  notice:
    'This is an off-chain runner on the VeriYield server that runs the same checks as the CRE workflow. It is not a Chainlink CRE DON run: nothing is deployed to CRE and there is no DON consensus.',
});

const RANK = { ok: 0, warning: 1, critical: 2 };

// The dashboard route always reads at `latest` (never `finalized`, never a pinned block): the head-block sanity check
// (rpcSanity.js) then confirms the RPC head is current before any failure is reported as critical.
export const READ_BLOCK = 'latest';

// Base mainnet only: the USDC/USD and ETH/USD feeds, the sequencer uptime feed and the Aave USDC rate.
function baseConfig() {
  const base = simulation.monitor.chains.find((chain) => chain.id === 'base');
  if (!base) throw new Error('base chain missing from config.simulation.json');
  return {
    cronSchedule: simulation.cronSchedule,
    alerting: simulation.alerting,
    monitor: { ...simulation.monitor, primaryChain: 'base', chains: [base], crossChecks: [] },
  };
}

function sepoliaOnly() {
  return { cronSchedule: simulation.cronSchedule, alerting: simulation.alerting, sepolia: sepoliaConfig.sepolia };
}

// The v2 vault profile (VC-4): the same v2 checks the CRE `sepolia-v2-settings` target runs, in one multicall.
// The Agent 2 keeper block is left out: the panel does not show keeper decisions, so it makes no keeper read.
function loadCandidateFromDisk() {
  const rel = sepoliaV2Config.sepoliaV2.candidateManifest;
  return readCandidateManifest((p) => readFileSync(p, 'utf8'), join(process.cwd(), rel));
}

function sepoliaV2Only(candidateManifest = loadCandidateFromDisk()) {
  const hydrated = hydrateV2Profile(sepoliaV2Config.sepoliaV2, candidateManifest);
  const { keeper: _keeper, ...checksOnly } = hydrated;
  return { cronSchedule: simulation.cronSchedule, alerting: simulation.alerting, sepoliaV2: checksOnly };
}

// Remember the raw multicall answers so round timestamps can be decoded with the shared decoders,
// without a second RPC read.
function recording(inner) {
  const seen = new Map();
  const transport = {
    ...inner,
    async evmCall(chainName, to, data, _block) {
      const block = READ_BLOCK;
      const out = await inner.evmCall(chainName, to, data, block);
      if (!seen.has(chainName)) seen.set(chainName, { block, out });
      // Base Sepolia carries two profiles (v1 vault, v2 vault) on one chain, so also key by the exact request.
      seen.set(`${chainName}|${data}`, { block, out });
      return out;
    },
  };
  return { transport, seen };
}

const num = (v) => (v == null ? null : Number(v));
const price = (answer, decimals) => (answer == null || decimals == null ? null : Number(answer) / 10 ** Number(decimals));

function baseRounds(seen, nowSeconds) {
  const chain = baseConfig().monitor.chains[0];
  const got = seen.get(chain.chainName);
  if (!got) return [];
  try {
    const readings = decodeChain(chain, decodeAggregate3(got.out, chainCalls(chain).length));
    const rounds = [];
    chain.feeds.forEach((feed, i) => {
      const r = readings.feeds[i];
      if (!r || !r.ok) return;
      const updatedAt = num(r.updatedAt);
      rounds.push({
        id: `base:${feed.pair.toLowerCase().replace('/', '-')}`,
        pair: feed.pair,
        price: price(r.answer, r.decimals),
        updatedAt,
        ageSeconds: updatedAt == null ? null : Math.max(0, nowSeconds - updatedAt),
      });
    });
    const seq = readings.sequencer;
    if (seq && seq.ok) {
      rounds.push({ id: 'base:sequencer', pair: 'L2 sequencer uptime', status: seq.answer === 0n ? 'up' : 'down', startedAt: num(seq.startedAt) });
    }
    return rounds;
  } catch {
    return [];
  }
}

function sepoliaRounds(seen, nowSeconds) {
  const cfg = sepoliaOnly().sepolia;
  const got = seen.get(`${cfg.chainName}|${encodeAggregate3(sepoliaCalls(cfg))}`);
  if (!got) return [];
  try {
    const d = decodeSepolia(decodeAggregate3(got.out, sepoliaCalls(cfg).length));
    if (d.feed.error || d.feed.updatedAt == null) return [];
    const updatedAt = num(d.feed.updatedAt);
    return [{ id: 'sepolia:usdc-usd', pair: 'USDC/USD', price: price(d.feed.answer, d.feed.decimals), updatedAt, ageSeconds: Math.max(0, nowSeconds - updatedAt) }];
  } catch {
    return [];
  }
}

// The v2 feed round as the OracleDepositHook sees it (from the report's facts, no second read).
function sepoliaV2Rounds(report) {
  const f = report.facts && report.facts.feed;
  if (!f || f.updatedAt == null) return [];
  const updatedAt = num(f.updatedAt);
  return [
    {
      id: 'sepolia-v2:usdc-usd',
      pair: 'USDC/USD (v2 hook feed)',
      price: f.price ?? null,
      updatedAt,
      ageSeconds: f.ageSeconds ?? null,
      hookAccepts: f.hookAccepts ?? null,
      reason: f.reason ?? null,
      secondsToHookCutoff: f.secondsToCutoff ?? null,
    },
  ];
}

// Checks flagged `informational` (testnet-only findings such as the 60 s timelock delay) are listed under
// `informational` but are not counted in passed/total, severity or failedChecks. Profiles without any behave as before.
function view(label, network, chainId, readBlock, report, rounds, extra = {}) {
  const counted = report.checks.filter((c) => !c.informational);
  const passed = counted.filter((c) => c.status === 'pass').length;
  return {
    label,
    network,
    chainId,
    readBlock,
    severity: report.severity,
    summary: report.summary,
    passed,
    total: counted.length,
    failedChecks: report.failedChecks,
    checks: report.checks.map((c) => ({ name: c.name, status: c.status, severity: c.severity, detail: c.detail, ...(c.informational ? { informational: true } : {}) })),
    informational: report.checks.filter((c) => c.informational).map((c) => ({ name: c.name, status: c.status, detail: c.detail })),
    rounds,
    ...extra,
  };
}

// The endpoints are probed in parallel with the reads, so which endpoint served the reads is only known afterwards.
function resolveUsed(inner, chainName, eps) {
  const used = typeof inner.usedEndpoint === 'function' ? inner.usedEndpoint(chainName) : null;
  return { ...eps, endpoints: eps.endpoints.map((e) => ({ ...e, used: e.endpoint === used })), usedEndpointLagging: eps.endpoints.some((e) => e.status === 'lagging' && e.endpoint === used) };
}

const BASE_BLOCK_SECONDS = 2;
function maxLag(...xs) {
  const known = xs.filter((x) => typeof x === 'number');
  return known.length ? Math.max(0, ...known) : null;
}
/** null = the lag could not be measured. */
function chainLag(probe, eps) {
  if (probe.status !== 'skipped' && typeof probe.headLagSeconds !== 'number') return null;
  const used = eps.endpoints.find((x) => x.used && x.status === 'lagging');
  return maxLag(probe.headLagSeconds, typeof probe.readBlocksBehind === 'number' ? probe.readBlocksBehind * BASE_BLOCK_SECONDS : null, used ? used.lagSeconds : null) ?? 0;
}

/**
 * Run the profiles once (Base mainnet, Base Sepolia v1 vault, Base Sepolia v2 vault). `transport` and `nowSeconds` are injectable for tests; the route passes the real
 * public-RPC transport. Never throws for a chain problem: a failed read becomes a failed check.
 */
export async function collectStatus({ transport, nowSeconds = Math.floor(Date.now() / 1000), candidateManifest } = {}) {
  const inner = transport ?? httpTransport({ timeoutMs: 6000, attemptsPerUrl: 1 });
  const { transport: rec, seen } = recording(inner);
  const opts = { now: () => nowSeconds };
  const baseChain = baseConfig().monitor.chains[0];
  const sep = sepoliaConfig.sepolia;
  // The head probes use the raw transport so they never become the "first seen" read the round decoders use.
  const [base, sepolia, sepoliaV2, baseProbe, sepoliaProbe, baseEps, sepoliaEps] = await Promise.all([
    runProfile('monitor', baseConfig(), rec, opts),
    runProfile('sepolia', sepoliaOnly(), rec, opts),
    runProfile('sepoliaV2', sepoliaV2Only(candidateManifest), rec, opts),
    probeChain(inner, baseChain.chainName, baseChain.multicall3, nowSeconds),
    probeChain(inner, sep.chainName, sep.multicall3, nowSeconds),
    // Cross-RPC: the latest head of every endpoint already configured for the chain. Judged after the reads, once the
    // endpoint that served them is known.
    probeEndpoints(inner, baseChain.chainName, null),
    probeEndpoints(inner, sep.chainName, null),
  ]);
  const baseEndpoints = resolveUsed(inner, baseChain.chainName, baseEps);
  const sepoliaEndpoints = resolveUsed(inner, sep.chainName, sepoliaEps);
  const baseReasons = [...baseProbe.reasons, ...endpointReasons(baseChain.chainName, baseEndpoints)];
  const sepoliaReasons = [...sepoliaProbe.reasons, ...endpointReasons(sep.chainName, sepoliaEndpoints)];
  const v2 = hydrateV2Profile(sepoliaV2Config.sepoliaV2, candidateManifest === undefined ? loadCandidateFromDisk() : candidateManifest);
  const rawProfiles = {
    base: view('Base mainnet', 'base', 8453, READ_BLOCK, base.report, baseRounds(seen, nowSeconds)),
    sepolia: view('Base Sepolia vault', 'base-sepolia', 84532, READ_BLOCK, sepolia.report, sepoliaRounds(seen, nowSeconds)),
    sepoliaV2: view('Base Sepolia v2 vault', 'base-sepolia', 84532, READ_BLOCK, sepoliaV2.report, sepoliaV2Rounds(sepoliaV2.report), {
      // v2 facts straight from the report (feed, sequencer, hook verdict, timelocks, reporter, vault) and the contracts watched.
      facts: sepoliaV2.report.facts ?? null,
      vault: sepoliaV2.report.vault ?? null,
      contracts: { vault: v2.vault.vault, hook: v2.vault.hook, timelock48: v2.governance.timelock48, timelock72: v2.governance.timelock72, usdcUsdFeed: v2.usdcUsdFeed },
    }),
  };
  // Head-block sanity: a read that may be stale marks only the freshness failures that lag could explain as
  // unverified. Price, depeg and other failures keep their severity, so a sanity problem never hides a real critical.
  // Measured lag per chain = the largest of: head behind the wall clock, the eth_call read behind the head (Base blocks
  // are 2 s), and the used endpoint behind the freshest endpoint. Unknown when the head probe could not run.
  const probes = [
    { ...baseProbe, rpcEndpoints: baseEndpoints },
    { ...sepoliaProbe, rpcEndpoints: sepoliaEndpoints },
  ];
  const profiles = {
    base: degradeView(rawProfiles.base, baseReasons, chainLag(baseProbe, baseEndpoints)),
    sepolia: degradeView(rawProfiles.sepolia, sepoliaReasons, chainLag(sepoliaProbe, sepoliaEndpoints)),
    sepoliaV2: degradeView(rawProfiles.sepoliaV2, [...sepoliaReasons, ...factsReadLag(sepoliaV2.report.facts, nowSeconds)], maxLag(chainLag(sepoliaProbe, sepoliaEndpoints), factsReadLagSeconds(sepoliaV2.report.facts, nowSeconds))),
  };
  const degraded = Object.entries(profiles).filter(([, p]) => p.status === 'degraded').map(([id]) => id);
  const sanityFlagged = Object.entries(profiles).filter(([, p]) => p.degraded).map(([id]) => id);
  const laggingEndpoints = probes.flatMap((p) => p.rpcEndpoints.laggingEndpoints.map((e) => `${p.chainName}: ${e}`));
  const dataQuality = { status: degraded.length || sanityFlagged.length ? 'degraded' : 'ok', readBlock: READ_BLOCK, degradedProfiles: degraded, sanityFlaggedProfiles: sanityFlagged, laggingEndpoints, chains: probes };
  const severity = Object.values(profiles).reduce((worst, p) => (RANK[p.severity] > RANK[worst] ? p.severity : worst), 'ok');
  const passed = Object.values(profiles).reduce((n, p) => n + p.passed, 0);
  const total = Object.values(profiles).reduce((n, p) => n + p.total, 0);
  const failedChecks = Object.entries(profiles).flatMap(([id, p]) => p.checks.filter((c) => c.status !== 'pass' && !c.informational).map((c) => ({ profile: id, name: c.name, severity: c.severity })));
  const informational = Object.entries(profiles).flatMap(([id, p]) => p.informational.map((c) => ({ profile: id, ...c })));
  return {
    ok: true,
    schema: SCHEMA,
    runner: RUNNER,
    severity,
    summary: `${severity === 'ok' ? 'PASS' : severity === 'warning' && degraded.length ? 'DEGRADED' : 'FAIL'}: ${passed}/${total} checks passed${degraded.length ? ` (stale RPC data on ${degraded.join(', ')}: unverified, not critical)` : ''}`,
    passed,
    total,
    failedChecks,
    informational,
    checkedAt: new Date(nowSeconds * 1000).toISOString(),
    checkedAtUnix: nowSeconds,
    cacheTtlSeconds: severity === 'critical' || degraded.length ? ERROR_TTL_SECONDS : TTL_SECONDS,
    dataQuality,
    profiles,
  };
}
