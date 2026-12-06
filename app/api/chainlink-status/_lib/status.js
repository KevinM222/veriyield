// Read-only Chainlink status for the dashboard. It runs the SAME check code the CRE workflow runs
// (cre/peg-rate-verification: report builders, decoders, thresholds) over public JSON-RPC, from this
// server. It is an off-chain runner. It is NOT a Chainlink CRE DON run: no CRE capability, no DON
// consensus, nothing deployed. It signs nothing, sends nothing, and needs no key or environment secret.
import { httpTransport, runProfile } from '../../../../cre/peg-rate-verification/live';
import { chainCalls, decodeChain } from '../../../../cre/peg-rate-verification/monitor';
import { decodeAggregate3 } from '../../../../cre/peg-rate-verification/multicall';
import { decodeSepolia, sepoliaCalls } from '../../../../cre/peg-rate-verification/sepolia';
import simulation from '../../../../cre/peg-rate-verification/config.simulation.json';
import sepoliaConfig from '../../../../cre/peg-rate-verification/config.sepolia.json';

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

// Remember the raw multicall answers so round timestamps can be decoded with the shared decoders,
// without a second RPC read.
function recording(inner) {
  const seen = new Map();
  const transport = {
    ...inner,
    async evmCall(chainName, to, data, block) {
      const out = await inner.evmCall(chainName, to, data, block);
      if (!seen.has(chainName)) seen.set(chainName, { block, out });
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
  const got = seen.get(cfg.chainName);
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

function view(label, network, chainId, readBlock, report, rounds) {
  const passed = report.checks.filter((c) => c.status === 'pass').length;
  return {
    label,
    network,
    chainId,
    readBlock,
    severity: report.severity,
    summary: report.summary,
    passed,
    total: report.checks.length,
    failedChecks: report.failedChecks,
    checks: report.checks.map((c) => ({ name: c.name, status: c.status, severity: c.severity, detail: c.detail })),
    rounds,
  };
}

/**
 * Run both profiles once. `transport` and `nowSeconds` are injectable for tests; the route passes the real
 * public-RPC transport. Never throws for a chain problem: a failed read becomes a failed check.
 */
export async function collectStatus({ transport, nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
  const inner = transport ?? httpTransport({ timeoutMs: 6000, attemptsPerUrl: 1 });
  const { transport: rec, seen } = recording(inner);
  const opts = { now: () => nowSeconds };
  const [base, sepolia] = await Promise.all([
    runProfile('monitor', baseConfig(), rec, opts),
    runProfile('sepolia', sepoliaOnly(), rec, opts),
  ]);
  const profiles = {
    base: view('Base mainnet', 'base', 8453, 'finalized', base.report, baseRounds(seen, nowSeconds)),
    sepolia: view('Base Sepolia vault', 'base-sepolia', 84532, sepoliaConfig.sepolia.readBlock ?? 'finalized', sepolia.report, sepoliaRounds(seen, nowSeconds)),
  };
  const severity = Object.values(profiles).reduce((worst, p) => (RANK[p.severity] > RANK[worst] ? p.severity : worst), 'ok');
  const passed = Object.values(profiles).reduce((n, p) => n + p.passed, 0);
  const total = Object.values(profiles).reduce((n, p) => n + p.total, 0);
  const failedChecks = Object.entries(profiles).flatMap(([id, p]) => p.checks.filter((c) => c.status !== 'pass').map((c) => ({ profile: id, name: c.name, severity: c.severity })));
  return {
    ok: true,
    schema: SCHEMA,
    runner: RUNNER,
    severity,
    summary: `${severity === 'ok' ? 'PASS' : 'FAIL'}: ${passed}/${total} checks passed`,
    passed,
    total,
    failedChecks,
    checkedAt: new Date(nowSeconds * 1000).toISOString(),
    checkedAtUnix: nowSeconds,
    cacheTtlSeconds: severity === 'critical' ? ERROR_TTL_SECONDS : TTL_SECONDS,
    profiles,
  };
}
