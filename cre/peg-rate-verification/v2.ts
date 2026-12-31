/**
 * Read-only monitor for the Base Sepolia v2 vault (profile `sepoliaV2`, config.sepolia-v2.json).
 *
 * The v2 contracts have the same ABI as v1 (contracts/src: testnet/TestnetVault.sol, OracleDepositHook.sol,
 * GuardianModule.sol, AllocatorGuard.sol, Reporter.sol, VeriYieldRoleManager.sol, VeriYieldTimelock.sol,
 * testnet/TestnetSequencerBypass.sol), so the vault, strategy, governance and flow checks are the existing ones
 * (sepolia.ts, governance.ts, flow.ts, vaultReport.ts) pointed at the v2 addresses and renamed `v2-*`. This file
 * adds what is v2-specific:
 *   - the USDC/USD feed exactly as OracleDepositHook._priceOk / _sequencerOk see it (same 90000 s cutoff =
 *     BaseConstants.STALENESS, depeg band, answeredInRound rule), cross-checked against the hook's own
 *     available_deposit_limit so a drift between this replica and the contract shows up;
 *   - the hook's feed wiring and testnet profile, the role manager's immutables, the vault's role bit masks;
 *   - timelock minDelay (warning while below the 48h/72h the names imply: informational on testnet), role holders,
 *     and the temporary testnet signers;
 *   - a debt-aware reporter freshness check (a strategy with no debt has nothing to report).
 *
 * EVERYTHING is read in ONE Multicall3 aggregate3 call (1 of CRE's 15 reads per run). Each sub-call decodes on its
 * own: a revert only fails the checks that use it. No transaction, no key, no state change.
 */
import { type Abi, type Hex, decodeFunctionResult, encodeFunctionData, keccak256, parseAbi, toHex } from "viem";
import type { SepoliaV2Config } from "./config";
import { decodeFlow, flowCalls, flowChecks } from "./flow";
import { decodeGovernance, governanceCalls, governanceChecks } from "./governance";
import { type Call, type CallResult, aggregatorV3Abi, errorText } from "./multicall";
import { type CheckEntry, rollup, toMarkdown } from "./report";
import { decodeSepolia, sepoliaCalls, sepoliaInputs } from "./sepolia";
import { buildVaultReport } from "./vaultReport";
import type { KeeperReport } from "./keeperRead";
import { type SentinelPolicy, type SentinelResult, type SentinelSnapshot, evaluateSentinel, sentinelMarkdown } from "./sentinel";

// ---------------------------------------------------------------- ABIs (each function exists in contracts/src)

const hookAbi = parseAbi([
  "function priceFeed() view returns (address)",
  "function sequencerFeed() view returns (address)",
  "function TESTNET_PROFILE() view returns (bool)",
  "function pauseUsed() view returns (uint256)",
]);
const seqAbi = parseAbi(["function isTestnetSequencerBypass() view returns (bool)"]);
// IStrategyControl (contracts/src/interfaces/IStrategyControl.sol), implemented by testnet/TestnetDirectAaveStrategy.sol.
const strategyControlAbi = parseAbi(["function isShutdown() view returns (bool)", "function emergencyAdmin() view returns (address)"]);
const roleManagerAbi = parseAbi([
  "function OWNER() view returns (address)",
  "function TIMELOCK_48() view returns (address)",
  "function GUARDIAN_MODULE() view returns (address)",
  "function ALLOCATOR_GUARD() view returns (address)",
  "function REPORTER() view returns (address)",
  "function vault() view returns (address)",
  "function accepted() view returns (bool)",
  "function launchRolesSet() view returns (bool)",
  "function closed() view returns (bool)",
]);
// OpenZeppelin TimelockController + VeriYieldTimelock.floor
const timelockAbi = parseAbi([
  "function getMinDelay() view returns (uint256)",
  "function floor() view returns (uint256)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
]);
const vaultAbi = parseAbi(["function roles(address) view returns (uint256)"]);
const reporterAbi = parseAbi(["function lastReport(address) view returns (uint256)", "function lastVaultReport() view returns (uint256)"]);

// OpenZeppelin AccessControl / TimelockController role ids: DEFAULT_ADMIN_ROLE is zero, the others are keccak256 of
// the constant name. Computed here (not pasted) so no 32-byte literal sits in the repo.
export const ROLE_IDS = {
  ADMIN: `0x${"00".repeat(32)}` as Hex,
  PROPOSER: keccak256(toHex("PROPOSER_ROLE")),
  EXECUTOR: keccak256(toHex("EXECUTOR_ROLE")),
  CANCELLER: keccak256(toHex("CANCELLER_ROLE")),
} as const;
export type RoleName = keyof typeof ROLE_IDS;
export const ROLE_NAMES = Object.keys(ROLE_IDS) as RoleName[];
export const TIMELOCKS = ["tl48", "tl72"] as const;
export type TimelockId = (typeof TIMELOCKS)[number];

const hx = (a: string) => a as `0x${string}`;

// ---------------------------------------------------------------- the v2-only reads

type Ctx = { cfg: SepoliaV2Config };
type Spec = { key: string; target: (c: Ctx) => `0x${string}`; abi: Abi; fn: string; args?: (c: Ctx) => unknown[] };

const tlAddr = (c: Ctx, id: TimelockId) => hx(id === "tl48" ? c.cfg.governance!.timelock48 : c.cfg.governance!.timelock72);
const holderAddr = (c: Ctx, id: TimelockId, h: string) => (h === "self" ? tlAddr(c, id) : hx(h));

const FIXED: Spec[] = [
  { key: "hookPriceFeed", target: (c) => hx(c.cfg.vault.hook!), abi: hookAbi, fn: "priceFeed" },
  { key: "hookSequencerFeed", target: (c) => hx(c.cfg.vault.hook!), abi: hookAbi, fn: "sequencerFeed" },
  { key: "hookTestnetProfile", target: (c) => hx(c.cfg.vault.hook!), abi: hookAbi, fn: "TESTNET_PROFILE" },
  { key: "hookPauseUsed", target: (c) => hx(c.cfg.vault.hook!), abi: hookAbi, fn: "pauseUsed" },
  { key: "feedRound", target: (c) => hx(c.cfg.hook.priceFeed), abi: aggregatorV3Abi as Abi, fn: "latestRoundData" },
  { key: "seqRound", target: (c) => hx(c.cfg.hook.sequencerFeed), abi: aggregatorV3Abi as Abi, fn: "latestRoundData" },
  { key: "seqBypass", target: (c) => hx(c.cfg.hook.sequencerFeed), abi: seqAbi, fn: "isTestnetSequencerBypass" },
  { key: "rmOwner", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "OWNER" },
  { key: "rmTimelock48", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "TIMELOCK_48" },
  { key: "rmGuardianModule", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "GUARDIAN_MODULE" },
  { key: "rmAllocatorGuard", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "ALLOCATOR_GUARD" },
  { key: "rmReporter", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "REPORTER" },
  { key: "rmVault", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "vault" },
  { key: "rmAccepted", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "accepted" },
  { key: "rmLaunchRolesSet", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "launchRolesSet" },
  { key: "rmClosed", target: (c) => hx(c.cfg.governance!.roleManager), abi: roleManagerAbi, fn: "closed" },
  { key: "reporterLastReport", target: (c) => hx(c.cfg.governance!.reporter), abi: reporterAbi, fn: "lastReport", args: (c) => [c.cfg.vault.strategy] },
  { key: "reporterLastVaultReport", target: (c) => hx(c.cfg.governance!.reporter), abi: reporterAbi, fn: "lastVaultReport" },
  // Sentinel (Agent 1): strategy shutdown state and who may shut it down (GuardianModule.shutdownStrategy needs it).
  { key: "strategyIsShutdown", target: (c) => hx(c.cfg.vault.strategy!), abi: strategyControlAbi, fn: "isShutdown" },
  { key: "strategyEmergencyAdmin", target: (c) => hx(c.cfg.vault.strategy!), abi: strategyControlAbi, fn: "emergencyAdmin" },
];

const delayKey = (id: TimelockId) => `${id}MinDelay`;
const floorKey = (id: TimelockId) => `${id}Floor`;
export const hasRoleKey = (id: TimelockId, i: number, role: RoleName) => `${id}Has:${i}:${role}`;
export const vaultRoleKey = (i: number) => `vaultRole:${i}`;

/** Order is the multicall order; decode looks results up by key. */
function extraSpecs(cfg: SepoliaV2Config): Spec[] {
  const specs = [...FIXED];
  for (const id of TIMELOCKS) {
    specs.push({ key: delayKey(id), target: (c) => tlAddr(c, id), abi: timelockAbi, fn: "getMinDelay" });
    specs.push({ key: floorKey(id), target: (c) => tlAddr(c, id), abi: timelockAbi, fn: "floor" });
    cfg.holders.timelockRoles.forEach((h, i) => {
      for (const role of ROLE_NAMES) {
        specs.push({
          key: hasRoleKey(id, i, role),
          target: (c) => tlAddr(c, id),
          abi: timelockAbi,
          fn: "hasRole",
          args: (c) => [ROLE_IDS[role], holderAddr(c, id, h.holder)],
        });
      }
    });
  }
  cfg.holders.vaultRoles.forEach((h, i) => {
    specs.push({ key: vaultRoleKey(i), target: (c) => hx(c.cfg.vault.vault), abi: vaultAbi, fn: "roles", args: () => [h.holder] });
  });
  return specs;
}

export type V2Reads = { values: Record<string, unknown>; errors: Record<string, string> };

function decodeExtra(cfg: SepoliaV2Config, results: CallResult[] | null, error?: string): V2Reads {
  const specs = extraSpecs(cfg);
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  if (!results) {
    for (const s of specs) errors[s.key] = `multicall failed: ${error ?? "unknown error"}`;
    return { values, errors };
  }
  specs.forEach((s, i) => {
    const r = results[i];
    try {
      if (!r) throw new Error("missing result");
      if (!r.success) throw new Error(`${s.fn}() reverted`);
      if (r.returnData === "0x") throw new Error(`${s.fn}() returned no data (no contract at address?)`);
      values[s.key] = decodeFunctionResult({ abi: s.abi, functionName: s.fn, data: r.returnData as Hex } as never);
    } catch (e) {
      errors[s.key] = errorText(e);
    }
  });
  return { values, errors };
}

// ---------------------------------------------------------------- one multicall

type Layout = { sepolia: number; gov: number; flow: number; extra: number };

function layoutOf(cfg: SepoliaV2Config): { calls: Call[]; layout: Layout } {
  const a = sepoliaCalls(cfg);
  const g = governanceCalls(cfg);
  const f = flowCalls(cfg);
  const ctx: Ctx = { cfg };
  const e: Call[] = extraSpecs(cfg).map((s) => ({
    target: s.target(ctx),
    callData: encodeFunctionData({ abi: s.abi, functionName: s.fn, args: s.args?.(ctx) ?? [] } as never),
  }));
  return { calls: [...a, ...g, ...f, ...e], layout: { sepolia: a.length, gov: g.length, flow: f.length, extra: e.length } };
}

/** Every v2 read, in one aggregate3 call. */
export const v2Calls = (cfg: SepoliaV2Config): Call[] => layoutOf(cfg).calls;

// ---------------------------------------------------------------- the hook, as the hook sees it

export type FeedRound = { roundId: bigint; answer: bigint; startedAt: bigint; updatedAt: bigint; answeredInRound: bigint };

export type HookVerdict = {
  ok: boolean;
  /** Why the hook would return zero, or "ok". */
  reason: string;
  ageSeconds: number | null;
  /** cutoff - age; negative once the hook rejects. */
  secondsToCutoff: number | null;
};

/** Exact replica of OracleDepositHook._priceOk (contracts/src/OracleDepositHook.sol). `ts` is block.timestamp. */
export function hookPriceVerdict(
  round: FeedRound | null,
  ts: bigint,
  p: { stalenessSeconds: number; depegMin: number; depegMax: number },
): HookVerdict {
  if (!round) return { ok: false, reason: "latestRoundData() unreadable (the hook's try/catch returns false)", ageSeconds: null, secondsToCutoff: null };
  const age = ts >= round.updatedAt ? Number(ts - round.updatedAt) : null;
  const toCutoff = age == null ? null : p.stalenessSeconds - age;
  const fail = (reason: string): HookVerdict => ({ ok: false, reason, ageSeconds: age, secondsToCutoff: toCutoff });
  if (round.answer <= 0n) return fail(`answer ${round.answer} is not positive`);
  if (round.updatedAt === 0n) return fail("updatedAt is 0");
  if (round.updatedAt > ts) return fail(`updatedAt ${round.updatedAt} is in the future (block time ${ts})`);
  if (ts - round.updatedAt > BigInt(p.stalenessSeconds)) return fail(`stale: ${age}s old, the hook's cutoff is ${p.stalenessSeconds}s`);
  if (round.answeredInRound < round.roundId) return fail(`answeredInRound ${round.answeredInRound} is below roundId ${round.roundId}`);
  if (round.answer < BigInt(p.depegMin) || round.answer > BigInt(p.depegMax)) return fail(`answer ${round.answer} is outside the depeg band ${p.depegMin}-${p.depegMax}`);
  return { ok: true, reason: "ok", ageSeconds: age, secondsToCutoff: toCutoff };
}

/** Exact replica of OracleDepositHook._sequencerOk. */
export function hookSequencerVerdict(
  round: { answer: bigint; startedAt: bigint; updatedAt: bigint } | null,
  ts: bigint,
  graceSeconds: number,
): { ok: boolean; reason: string } {
  if (!round) return { ok: false, reason: "latestRoundData() unreadable" };
  if (round.answer !== 0n) return { ok: false, reason: `answer ${round.answer} (1 = sequencer down)` };
  if (round.startedAt === 0n) return { ok: false, reason: "startedAt is 0" };
  if (round.updatedAt === 0n || round.updatedAt > ts) return { ok: false, reason: `updatedAt ${round.updatedAt} is zero or in the future` };
  // `ts` is the same pinned block timestamp as the sequencer read. Allow 120s of skew.
  if (round.startedAt > ts + 120n) return { ok: false, reason: "startedAt is in the future" };
  const upFor = round.startedAt > ts ? 0n : ts - round.startedAt;
  if (upFor <= BigInt(graceSeconds)) return { ok: false, reason: `inside the ${graceSeconds}s grace period after startedAt` };
  return { ok: true, reason: "ok" };
}

// ---------------------------------------------------------------- pure checks

const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const big = (v: unknown): bigint | null => (typeof v === "bigint" ? v : null);
const short = (a: unknown) => (typeof a === "string" ? `${a.slice(0, 8)}…${a.slice(-4)}` : "unreadable");
const dur = (s: number) => {
  const a = Math.abs(s);
  let t: string;
  if (a >= 7200) {
    const h = Math.floor(a / 3600);
    const m = Math.floor((a % 3600) / 60);
    const sec = a % 60;
    t = `${h}h${m ? ` ${m}m` : ""}${sec ? ` ${sec}s` : ""}`;
  } else t = a >= 120 ? `${Math.round(a / 60)}min` : `${a}s`;
  return `${s < 0 ? "-" : ""}${t}`;
};
const firstErr = (r: V2Reads, keys: string[]) => keys.map((k) => (r.errors[k] ? `${k}: ${r.errors[k]}` : "")).find(Boolean) ?? null;
const unreadable = (name: string, severity: CheckEntry["severity"], err: string): CheckEntry => ({ name, status: "fail", severity, detail: `could not read (${err})` });

function roundOf(r: V2Reads, key: string): FeedRound | null {
  const v = r.values[key] as readonly [bigint, bigint, bigint, bigint, bigint] | undefined;
  return v ? { roundId: v[0], answer: v[1], startedAt: v[2], updatedAt: v[3], answeredInRound: v[4] } : null;
}

/** The block time the hook sees: Multicall3's getCurrentBlockTimestamp from the same call, else the wall clock. */
export function blockTime(flow: { values: Record<string, unknown> }, nowSeconds: number): { ts: bigint; source: "block" | "clock" } {
  const t = big(flow.values.blockTimestamp);
  return t != null ? { ts: t, source: "block" } : { ts: BigInt(nowSeconds), source: "clock" };
}

export type V2Inputs = { cfg: SepoliaV2Config; extra: V2Reads; gov: { values: Record<string, unknown>; errors: Record<string, string> }; flow: { values: Record<string, unknown> }; nowSeconds: number };

/** The checks that only exist for v2. Names are final (prefixed `v2-`). */
export function v2OnlyChecks({ cfg, extra: r, gov, flow, nowSeconds }: V2Inputs): { checks: CheckEntry[]; facts: Record<string, unknown> } {
  const out: CheckEntry[] = [];
  const h = cfg.hook;
  const { ts, source } = blockTime(flow, nowSeconds);
  const staleness = cfg.feedHeartbeatSeconds + cfg.stalenessMarginSeconds;
  const round = roundOf(r, "feedRound");
  const feedErr = r.errors.feedRound;
  const verdict = hookPriceVerdict(round, ts, { stalenessSeconds: staleness, depegMin: h.depegMin, depegMax: h.depegMax });
  const sRound = r.values.seqRound as readonly [bigint, bigint, bigint, bigint, bigint] | undefined;
  const seq = hookSequencerVerdict(sRound ? { answer: sRound[1], startedAt: sRound[2], updatedAt: sRound[3] } : null, ts, h.sequencerGraceSeconds);
  const price = round ? Number(round.answer) / 1e8 : null;

  // 1. hook wiring: the contract reads the feed and sequencer we monitor, and the testnet profile is as configured.
  {
    const problems: string[] = [];
    const want: [string, string, string][] = [
      ["hook.priceFeed()", "hookPriceFeed", h.priceFeed],
      ["hook.sequencerFeed()", "hookSequencerFeed", h.sequencerFeed],
    ];
    for (const [label, key, expected] of want) {
      if (r.errors[key]) problems.push(`${label}: ${r.errors[key]}`);
      else if (!same(r.values[key], expected)) problems.push(`${label} is ${short(r.values[key])}, expected ${short(expected)}`);
    }
    if (r.errors.hookTestnetProfile) problems.push(`hook.TESTNET_PROFILE(): ${r.errors.hookTestnetProfile}`);
    else if (r.values.hookTestnetProfile !== h.expectTestnetProfile) problems.push(`hook.TESTNET_PROFILE() is ${String(r.values.hookTestnetProfile)}, expected ${h.expectTestnetProfile}`);
    if (h.expectTestnetProfile) {
      if (r.errors.seqBypass) problems.push(`sequencer isTestnetSequencerBypass(): ${r.errors.seqBypass}`);
      else if (r.values.seqBypass !== true) problems.push("sequencer feed is not the testnet bypass (isTestnetSequencerBypass() is not true)");
    }
    out.push({
      name: "v2-hook-feed-wiring",
      status: problems.length ? "fail" : "pass",
      severity: "critical",
      detail: problems.length ? problems.join("; ") : `hook reads the monitored USDC/USD feed ${short(h.priceFeed)} and sequencer bypass ${short(h.sequencerFeed)}; TESTNET_PROFILE ${h.expectTestnetProfile}`,
    });
  }

  // 2. the price as the hook sees it
  if (feedErr || !round) {
    out.push(unreadable("v2-hook-price-ok", "critical", feedErr ?? "missing value"));
    out.push(unreadable("v2-hook-feed-late", "warning", feedErr ?? "missing value"));
  } else {
    out.push({
      name: "v2-hook-price-ok",
      status: verdict.ok ? "pass" : "fail",
      severity: "critical",
      detail: verdict.ok
        ? `the hook accepts the feed: price ${price?.toFixed(6)}, updated ${verdict.ageSeconds}s before ${source === "block" ? "the read block" : "now"}, ${dur(verdict.secondsToCutoff ?? 0)} left before the ${staleness}s cutoff (heartbeat ${cfg.feedHeartbeatSeconds}s + margin ${cfg.stalenessMarginSeconds}s)`
        : `the hook would return a ZERO deposit limit: ${verdict.reason}`,
    });
    const late = verdict.ageSeconds != null && verdict.ageSeconds > cfg.feedHeartbeatSeconds + h.feedLateGraceSeconds;
    out.push({
      name: "v2-hook-feed-late",
      status: late ? "fail" : "pass",
      severity: "warning",
      detail: late
        ? `feed is ${verdict.ageSeconds! - cfg.feedHeartbeatSeconds}s past its ${cfg.feedHeartbeatSeconds}s heartbeat; deposits stop in ${dur(verdict.secondsToCutoff ?? 0)} (cutoff ${staleness}s)`
        : `feed is ${verdict.ageSeconds ?? "n/a"}s old (heartbeat ${cfg.feedHeartbeatSeconds}s, warn ${h.feedLateGraceSeconds}s past it, cutoff ${staleness}s)`,
    });
  }
  const seqErr = r.errors.seqRound;
  out.push(
    seqErr
      ? unreadable("v2-hook-sequencer-ok", "critical", seqErr)
      : { name: "v2-hook-sequencer-ok", status: seq.ok ? "pass" : "fail", severity: "critical", detail: seq.ok ? `sequencer feed up for more than the ${h.sequencerGraceSeconds}s grace period (testnet bypass)` : `the hook would return a ZERO deposit limit: ${seq.reason}` },
  );

  // 3. replica vs the contract's own answer
  {
    const launch = gov.values.hookLaunchUnpaused;
    const until = big(gov.values.hookPausedUntil);
    const cap = big(gov.values.hookCap);
    const assets = big(gov.values.vaultTotalAssets);
    const limit = big(gov.values.hookDepositLimit);
    const err = firstErr({ values: {}, errors: gov.errors }, ["hookLaunchUnpaused", "hookPausedUntil", "hookCap", "vaultTotalAssets", "hookDepositLimit"]);
    if (err || launch === undefined || until == null || cap == null || assets == null || limit == null || (feedErr && !round) || seqErr) {
      out.push(unreadable("v2-hook-deposit-verdict", "critical", err ?? feedErr ?? seqErr ?? "missing value"));
    } else {
      const open = launch === true && (until === 0n || ts >= until) && seq.ok && verdict.ok && cap > assets;
      const expected = open ? cap - assets : 0n;
      const match = limit === expected;
      out.push({
        name: "v2-hook-deposit-verdict",
        status: match ? "pass" : "fail",
        severity: "critical",
        detail: match
          ? `hook.available_deposit_limit() is ${limit}, as the replica of its price, sequencer, pause and cap rules predicts (${open ? "deposits open" : "deposits closed"})`
          : `hook.available_deposit_limit() is ${limit} but the replica of its rules predicts ${expected}: the hook's rules changed or this monitor's replica is wrong (feed ${verdict.ok ? "ok" : verdict.reason}, sequencer ${seq.ok ? "ok" : seq.reason}, launchUnpaused ${String(launch)}, pausedUntil ${until}, cap ${cap}, totalAssets ${assets})`,
      });
    }
  }

  // 4. role manager immutables + vault role masks
  {
    const p: string[] = [];
    const g = cfg.governance!;
    const items: [string, string, string][] = [
      ["roleManager.OWNER()", "rmOwner", g.timelock72],
      ["roleManager.TIMELOCK_48()", "rmTimelock48", g.timelock48],
      ["roleManager.GUARDIAN_MODULE()", "rmGuardianModule", g.guardianModule],
      ["roleManager.ALLOCATOR_GUARD()", "rmAllocatorGuard", g.allocatorGuard],
      ["roleManager.REPORTER()", "rmReporter", g.reporter],
      ["roleManager.vault()", "rmVault", cfg.vault.vault],
    ];
    for (const [label, key, want] of items) {
      if (r.errors[key]) p.push(`${label}: ${r.errors[key]}`);
      else if (!same(r.values[key], want)) p.push(`${label} is ${short(r.values[key])}, expected ${short(want)}`);
    }
    for (const [label, key] of [["accepted()", "rmAccepted"], ["launchRolesSet()", "rmLaunchRolesSet"], ["closed()", "rmClosed"]] as const) {
      if (r.errors[key]) p.push(`roleManager.${label}: ${r.errors[key]}`);
      else if (r.values[key] !== true) p.push(`roleManager.${label} is ${String(r.values[key])}, expected true`);
    }
    out.push({ name: "v2-role-manager-wiring", status: p.length ? "fail" : "pass", severity: "critical", detail: p.length ? p.join("; ") : "role manager is owned by TL72 and points at this vault, TL48, guardian module, allocator guard and reporter; accepted, launch roles set, closed" });

    const vp: string[] = [];
    const rows: string[] = [];
    cfg.holders.vaultRoles.forEach((hr, i) => {
      const key = vaultRoleKey(i);
      if (r.errors[key]) vp.push(`${hr.label}: ${r.errors[key]}`);
      else {
        const got = big(r.values[key]);
        rows.push(`${hr.label} ${got}`);
        if (got !== BigInt(hr.mask)) vp.push(`${hr.label} (${short(hr.holder)}) holds role mask ${got}, expected ${hr.mask}`);
      }
    });
    out.push({ name: "v2-vault-roles", status: vp.length ? "fail" : "pass", severity: "critical", detail: vp.length ? vp.join("; ") : `vault role masks match VaultRoles.sol: ${rows.join(", ")}` });
  }

  // 5. timelock delay (informational on testnet), role holders, temporary signers
  const delays: Record<string, { minDelay: number | null; floor: number | null; expected: number }> = {};
  {
    const probs: string[] = [];
    const okRows: string[] = [];
    for (const id of TIMELOCKS) {
      const want = id === "tl48" ? cfg.timelocks.expectedMinDelay48Seconds : cfg.timelocks.expectedMinDelay72Seconds;
      const d = big(r.values[delayKey(id)]);
      const f = big(r.values[floorKey(id)]);
      delays[id] = { minDelay: d == null ? null : Number(d), floor: f == null ? null : Number(f), expected: want };
      const err = firstErr(r, [delayKey(id)]);
      if (err || d == null) probs.push(`${id === "tl48" ? "TL48" : "TL72"} getMinDelay() unreadable: ${err ?? "missing value"}`);
      else if (d < BigInt(want)) probs.push(`${id === "tl48" ? "TL48" : "TL72"} minDelay is ${dur(Number(d))} on-chain (floor ${f == null ? "n/a" : dur(Number(f))}), below the ${dur(want)} its name implies`);
      else okRows.push(`${id === "tl48" ? "TL48" : "TL72"} ${dur(Number(d))}`);
    }
    out.push({
      name: "v2-timelock-min-delay",
      status: probs.length ? "fail" : "pass",
      severity: "warning",
      informational: true,
      detail: probs.length ? `[informational] ${probs.join("; ")}. Informational on testnet (short delays are used for testing); must be raised before anything like this goes to mainnet` : `timelock delays meet the names: ${okRows.join(", ")}`,
    });
  }
  {
    const crit: string[] = [];
    const warn: string[] = [];
    let okCount = 0;
    for (const id of TIMELOCKS) {
      const name = id === "tl48" ? "TL48" : "TL72";
      cfg.holders.timelockRoles.forEach((hr, i) => {
        const held: RoleName[] = [];
        for (const role of ROLE_NAMES) {
          const key = hasRoleKey(id, i, role);
          if (r.errors[key]) {
            crit.push(`${name} ${hr.label} ${role}: ${r.errors[key]}`);
            continue;
          }
          if (r.values[key] === true) held.push(role);
          const should = hr.expected.includes(role);
          const has = r.values[key] === true;
          if (hr.temporary) {
            if (has && !should) crit.push(`${name}: ${hr.label} holds ${role} (not an expected role)`);
          } else if (has !== should) {
            crit.push(`${name}: ${hr.label} ${has ? "holds" : "is missing"} ${role}`);
          }
        }
        if (hr.temporary && held.length) warn.push(`${name}: ${hr.label} holds ${held.join("+")}`);
        okCount += 1;
      });
    }
    out.push({
      name: "v2-timelock-roles",
      status: crit.length ? "fail" : "pass",
      severity: "critical",
      detail: crit.length ? crit.join("; ") : `role holders match on TL48 and TL72 (${okCount} holder entries): timelock self-administered, guardian module can cancel, deployer holds nothing, temporary keys hold no unexpected role`,
    });
    out.push({
      name: "v2-temp-signers",
      status: warn.length ? "fail" : "pass",
      severity: "warning",
      informational: true,
      detail: warn.length ? `[informational] ${warn.join("; ")}. Informational on testnet: temporary keys are expected until Kevin's wallets replace them (REVOKE_TEMP_SIGNERS_RUNBOOK)` : "no temporary testnet signer holds a timelock role",
    });
  }

  // 6. reporter freshness, debt-aware
  let reporterFacts: Record<string, unknown> = {};
  {
    const sp = gov.values.vaultStrategy as readonly [bigint, bigint, bigint, bigint] | undefined;
    const err = gov.errors.vaultStrategy ?? r.errors.reporterLastReport ?? r.errors.reporterLastVaultReport;
    if (err || !sp) {
      out.push(unreadable("v2-reporter-freshness", "warning", err ?? "missing value"));
    } else {
      const [, last, debt] = sp;
      const age = ts >= last ? Number(ts - last) : null;
      const rep = big(r.values.reporterLastReport);
      reporterFacts = { strategyDebt: debt.toString(), vaultLastReport: Number(last), vaultLastReportAgeSeconds: age, reporterLastReport: rep == null ? null : Number(rep) };
      const repNote = `Reporter.lastReport(strategy) ${rep === 0n ? "never" : rep == null ? "n/a" : `${Number(ts - rep)}s ago`}`;
      let status: "pass" | "fail" = "pass";
      let detail: string;
      if (debt === 0n) detail = `strategy holds no debt, so there is nothing to report; vault last_report ${age == null ? "n/a" : `${age}s`} ago, ${repNote}`;
      else if (last === 0n || age == null) {
        status = "fail";
        detail = `strategy has debt ${debt} but last_report is ${last === 0n ? "zero" : "in the future"}`;
      } else if (age > cfg.governance!.maxReportAgeSeconds) {
        status = "fail";
        detail = `strategy debt ${debt} last reported ${age}s ago (max ${cfg.governance!.maxReportAgeSeconds}s): Aave interest is not being booked; call Reporter.reportStrategy (${repNote})`;
      } else detail = `strategy debt ${debt} last reported ${age}s ago (max ${cfg.governance!.maxReportAgeSeconds}s; ${repNote})`;
      out.push({ name: "v2-reporter-freshness", status, severity: "warning", detail });
    }
  }

  const facts: Record<string, unknown> = {
    readBlockTimestamp: Number(ts),
    readBlockTimestampSource: source,
    blockNumber: flow.values.blockNumber == null ? null : String(flow.values.blockNumber),
    feed: round
      ? {
          price,
          answer: round.answer.toString(),
          updatedAt: Number(round.updatedAt),
          ageSeconds: verdict.ageSeconds,
          cutoffSeconds: staleness,
          secondsToCutoff: verdict.secondsToCutoff,
          hookAccepts: verdict.ok,
          reason: verdict.reason,
        }
      : null,
    sequencer: sRound ? { ok: seq.ok, reason: seq.reason } : null,
    hook: {
      depositLimit: big(gov.values.hookDepositLimit)?.toString() ?? null,
      cap: big(gov.values.hookCap)?.toString() ?? null,
      launchUnpaused: gov.values.hookLaunchUnpaused ?? null,
      pausedUntil: big(gov.values.hookPausedUntil)?.toString() ?? null,
    },
    timelocks: delays,
    reporter: reporterFacts,
  };
  return { checks: out, facts };
}

/**
 * `expectShutdown` true: the watched vault is the current v2 deployment, shut
 * down on 16 Dec 2026 (first shut block 72,539,597). The shutdown checks pass
 * only while it stays shut. false: shutdown is a critical failure.
 */
function applyShutdownExpectation(cfg: SepoliaV2Config, checks: CheckEntry[], isShutdown: boolean | null): CheckEntry[] {
  if (!cfg.expectShutdown) return checks;
  return checks.map((c) => {
    if (c.name === "v2-vault-not-shutdown") {
      const ok = isShutdown === true;
      return {
        ...c,
        status: ok ? "pass" : "fail",
        detail: isShutdown == null ? c.detail : `vault isShutdown() is ${isShutdown} (shutdown expected until cutover)`,
      };
    }
    if (c.name === "v2-shutdown-flags") {
      const recorded = /^shutdown recorded:/.test(c.detail);
      const unreadable = /unreadable/.test(c.detail);
      if (unreadable) return c;
      return {
        ...c,
        status: recorded ? "pass" : "fail",
        detail: recorded ? `${c.detail} (shutdown expected until cutover)` : `no shutdown recorded, but expectShutdown is true until cutover`,
      };
    }
    return c;
  });
}

// ---------------------------------------------------------------- the report

const DROP = (name: string) => /^sepolia-usdc-/.test(name) || name === "reporter-freshness";

export type V2Report = ReturnType<typeof rollup> & {
  checks: CheckEntry[];
  /** Failing informational checks: shown, never counted in the verdict (see CheckEntry.informational). */
  informational: { name: string; detail: string }[];
  markdown: string;
  facts: Record<string, unknown>;
  vault: Record<string, unknown>;
  /** Agent 1 (Risk & Depeg Sentinel) verdict, when the config has a "sentinel" block. Never changes ok/severity. */
  sentinel?: SentinelResult & { markdown: string };
  /** Agent 2 (Keeper / Reporter) decision, when the config has a "keeper" block (second read; main.ts / live.ts). Never changes ok/severity. */
  keeper?: KeeperReport;
};

/**
 * `results` is the decoded aggregate3 reply for `v2Calls(cfg)`, or null when the whole read failed (then every
 * check fails with `error`).
 */
/** Informational note: the redeploy candidate is not a live broadcast yet. Checks still run. */
/** Informational note: Agent 3B's adapter is not deployed and execute stays off. */
export function rebalancerExecutePendingCheck(cfg: SepoliaV2Config): CheckEntry {
  return {
    name: "v2-3b-execute-pending",
    status: "pass",
    severity: "warning",
    informational: true,
    detail: `Agent 3B adapter is not deployed and executeEnabled is ${cfg.rebalancerExecute?.executeEnabled === true}; reports stay simulation, sent false`,
  };
}

export function candidatePendingCheck(cfg: SepoliaV2Config): CheckEntry {
  return {
    name: "v2-candidate-pending",
    status: "pass",
    severity: "warning",
    informational: true,
    detail: `candidate manifest ${cfg.candidateManifest} is missing or not a live broadcast; checks still run against the current v2 deployment ${cfg.manifest}`,
  };
}

export function buildV2Report(cfg: SepoliaV2Config, results: CallResult[] | null, error: string | undefined, nowSeconds: number): V2Report {
  const { layout } = layoutOf(cfg);
  const part = (start: number, len: number) => (results ? results.slice(start, start + len) : null);
  const a0 = 0;
  const g0 = layout.sepolia;
  const f0 = g0 + layout.gov;
  const e0 = f0 + layout.flow;
  const decoded = decodeSepolia(part(a0, layout.sepolia), error);
  const gov = decodeGovernance(part(g0, layout.gov), error);
  const flow = decodeFlow(part(f0, layout.flow), error);
  const extra = decodeExtra(cfg, part(e0, layout.extra), error);

  const base = buildVaultReport({ ...sepoliaInputs(cfg, decoded, nowSeconds), extraChecks: [...governanceChecks(cfg, gov, nowSeconds), ...flowChecks(cfg, flow, nowSeconds)] });
  const reused = base.checks.filter((c) => !DROP(c.name)).map((c) => ({ ...c, name: `v2-${c.name}` }));
  const own = v2OnlyChecks({ cfg, extra, gov, flow, nowSeconds });
  const pending = cfg.candidateLive === false ? [candidatePendingCheck(cfg)] : [];
  const executePending = cfg.rebalancerExecute && cfg.rebalancerExecute.adapter == null ? [rebalancerExecutePendingCheck(cfg)] : [];
  const checks = applyShutdownExpectation(cfg, [...reused, ...own.checks, ...pending, ...executePending], base.vault.isShutdown);
  // Informational checks are listed but do not decide ok / severity / alert (testnet-only settings).
  const counted = checks.filter((c) => !c.informational);
  const info = checks.filter((c) => c.informational && c.status === "fail");
  const base0 = rollup(counted);
  const r = info.length ? { ...base0, summary: `${base0.summary} (+${info.length} informational: ${info.map((c) => c.name).join(", ")})` } : base0;
  const out: V2Report = {
    ...r,
    checks,
    informational: info.map((c) => ({ name: c.name, detail: c.detail })),
    markdown: toMarkdown("VeriYield Base Sepolia v2 vault", checks, r),
    facts: { ...own.facts, candidateManifest: cfg.candidateManifest, candidateLive: cfg.candidateLive !== false },
    vault: { totalAssets: base.vault.totals.totalAssets, totalSupply: base.vault.totals.totalSupply, sharePrice: base.vault.totals.sharePrice, isShutdown: base.vault.isShutdown },
  };
  if (cfg.sentinel) {
    const verdict = evaluateSentinel(sentinelSnapshotV2(cfg, { decoded, gov, flow, extra }, results ? undefined : (error ?? "multicall failed"), nowSeconds), sentinelPolicyV2(cfg));
    out.sentinel = { ...verdict, markdown: sentinelMarkdown(verdict) };
  }
  return out;
}

// ---------------------------------------------------------------- Agent 1: sentinel adapter

/** The sentinel policy for this profile: the "sentinel" block plus the feed timing the hook itself uses. */
export function sentinelPolicyV2(cfg: SepoliaV2Config): SentinelPolicy {
  if (!cfg.sentinel) throw new Error("config has no sentinel block");
  return {
    ...cfg.sentinel,
    feed: {
      heartbeatSeconds: cfg.feedHeartbeatSeconds,
      stalenessMarginSeconds: cfg.stalenessMarginSeconds,
      lateGraceSeconds: cfg.hook.feedLateGraceSeconds,
      criticalHeadroomSeconds: cfg.feedCriticalHeadroomSeconds ?? 900,
      hookDepegMin: BigInt(cfg.hook.depegMin),
      hookDepegMax: BigInt(cfg.hook.depegMax),
    },
    sequencerGraceSeconds: cfg.hook.sequencerGraceSeconds,
    expectShutdown: cfg.expectShutdown,
  };
}

type Reads = { values: Record<string, unknown>; errors: Record<string, string | undefined> };
export type V2Decoded = { decoded: ReturnType<typeof decodeSepolia>; gov: Reads; flow: { values: Record<string, unknown> }; extra: Reads };

/** Map the one v2 multicall onto the sentinel's snapshot. Unreadable values become null plus an entry in "errors". */
export function sentinelSnapshotV2(cfg: SepoliaV2Config, d: V2Decoded, readError: string | undefined, nowSeconds: number): SentinelSnapshot {
  const errors: Record<string, string> = {};
  const pick = <T>(path: string, src: Reads, key: string, guard: (v: unknown) => v is T): T | null => {
    const e = src.errors[key];
    if (e) {
      if (!readError) errors[path] = e;
      return null;
    }
    const v = src.values[key];
    if (v === undefined) return null;
    if (!guard(v)) {
      errors[path] = "unexpected value";
      return null;
    }
    return v;
  };
  const isBig = (v: unknown): v is bigint => typeof v === "bigint";
  const isBool = (v: unknown): v is boolean => typeof v === "boolean";
  const isStr = (v: unknown): v is string => typeof v === "string";
  const isArr = (v: unknown): v is readonly unknown[] => Array.isArray(v);
  const sep: Reads = { values: d.decoded.values as Record<string, unknown>, errors: d.decoded.errors as Record<string, string | undefined> };
  const round = (key: string, path: string) => {
    const v = pick(path, d.extra, key, isArr) as readonly bigint[] | null;
    return v ? { roundId: v[0]!, answer: v[1]!, startedAt: v[2]!, updatedAt: v[3]!, answeredInRound: v[4]! } : null;
  };
  const { ts, source } = blockTime(d.flow, nowSeconds);
  const strat = pick("strategy.params", d.gov, "vaultStrategy", isArr) as readonly bigint[] | null;
  const agCfg = pick("allocator.configs", d.gov, "agConfig", isArr) as readonly [boolean, bigint, bigint] | null;
  const g = cfg.governance!;
  const snap: SentinelSnapshot = {
    readAt: Number(ts),
    readAtSource: source,
    blockNumber: d.flow.values.blockNumber == null ? null : String(d.flow.values.blockNumber),
    addresses: { guardianModule: g.guardianModule, vault: cfg.vault.vault, strategy: cfg.vault.strategy!, hook: cfg.vault.hook!, feed: cfg.hook.priceFeed, sequencerFeed: cfg.hook.sequencerFeed },
    guardian: pick("guardianModule.guardian", d.gov, "gmGuardian", isStr),
    feed: { round: round("feedRound", "feed.round"), decimals: d.decoded.feed.decimals },
    sequencer: { round: round("seqRound", "sequencer.round"), testnetBypass: pick("sequencer.testnetBypass", d.extra, "seqBypass", isBool) },
    vault: {
      totalAssets: pick("vault.totalAssets", sep, "totalAssets", isBig),
      totalIdle: pick("vault.totalIdle", d.gov, "vaultTotalIdle", isBig),
      isShutdown: pick("vault.isShutdown", sep, "isShutdown", isBool),
    },
    strategy: {
      currentDebt: strat ? strat[2]! : null,
      maxDebt: strat ? strat[3]! : null,
      lastReport: strat ? strat[1]! : null,
      totalAssets: pick("strategy.totalAssets", sep, "strategyAssets", isBig),
      isShutdown: pick("strategy.isShutdown", d.extra, "strategyIsShutdown", isBool),
      emergencyAdmin: pick("strategy.emergencyAdmin", d.extra, "strategyEmergencyAdmin", isStr),
    },
    hook: {
      cap: pick("hook.cap", d.gov, "hookCap", isBig),
      launchUnpaused: pick("hook.launchUnpaused", d.gov, "hookLaunchUnpaused", isBool),
      pausedUntil: pick("hook.pausedUntil", d.gov, "hookPausedUntil", isBig),
      pauseUsed: pick("hook.pauseUsed", d.extra, "hookPauseUsed", isBig),
    },
    allocator: {
      minIdleBps: pick("allocator.minIdleBps", d.gov, "agMinIdleBps", isBig),
      capAbs: agCfg ? agCfg[1] : null,
      capBps: agCfg ? agCfg[2] : null,
    },
    errors,
  };
  if (readError) snap.readError = readError;
  else if (snap.feed.round && d.decoded.feed.decimals == null) errors["feed.decimals"] = d.decoded.feed.error ?? "unreadable";
  return snap;
}
