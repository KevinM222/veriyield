/**
 * Read-only governance coverage for the Base Sepolia vault: deposit hook, guardian module,
 * allocator guard, reporter and role manager. One extra Multicall3 aggregate3 read (31 sub-calls).
 *
 * Every function below exists in contracts/src (OracleDepositHook.sol, GuardianModule.sol,
 * AllocatorGuard.sol, Reporter.sol, testnet/TestnetVault.sol) and was confirmed live via eth_call
 * on https://sepolia.base.org. Nothing here can change state.
 */
import { type Hex, decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { GovernanceConfig, SepoliaConfig } from "./config";
import { type Call, type CallResult, errorText } from "./multicall";
import type { CheckEntry } from "./report";

const hookAbi = parseAbi([
  "function VAULT() view returns (address)",
  "function GUARDIAN_MODULE() view returns (address)",
  "function TIMELOCK() view returns (address)",
  "function cap() view returns (uint256)",
  "function launchUnpaused() view returns (bool)",
  "function pausedUntil() view returns (uint256)",
  "function available_deposit_limit(address) view returns (uint256)",
]);
const guardianAbi = parseAbi([
  "function VAULT() view returns (address)",
  "function TIMELOCK_48() view returns (address)",
  "function TIMELOCK_72() view returns (address)",
  "function guardian() view returns (address)",
  "function hook() view returns (address)",
  "function hookSet() view returns (bool)",
  "function closed() view returns (bool)",
  "function twoKeyShutdown() view returns (bool)",
  "function shutdownAt() view returns (uint256)",
  "function shutdownConfirmed() view returns (bool)",
]);
const allocAbi = parseAbi([
  "function VAULT() view returns (address)",
  "function GUARDIAN_MODULE() view returns (address)",
  "function TIMELOCK() view returns (address)",
  "function allocators(address) view returns (bool)",
  "function configs(address) view returns (bool approved, uint256 capAbs, uint256 capBps)",
  "function epochMoveBps() view returns (uint256)",
  "function cooldown() view returns (uint256)",
  "function minIdleBps() view returns (uint256)",
]);
const reporterAbi = parseAbi(["function VAULT() view returns (address)"]);
const vaultAbi = parseAbi([
  "function strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)",
  "function deposit_hook() view returns (address)",
  "function role_manager() view returns (address)",
  "function totalAssets() view returns (uint256)",
  "function totalIdle() view returns (uint256)",
]);

const ZERO = "0x0000000000000000000000000000000000000000" as const;

type Spec = { key: string; target: (c: Ctx) => `0x${string}`; abi: ReturnType<typeof parseAbi>; fn: string; args?: (c: Ctx) => unknown[] };
type Ctx = { cfg: SepoliaConfig; g: GovernanceConfig };
const hook = (c: Ctx) => c.cfg.vault.hook as `0x${string}`;
const gm = (c: Ctx) => c.g.guardianModule as `0x${string}`;
const ag = (c: Ctx) => c.g.allocatorGuard as `0x${string}`;
const vault = (c: Ctx) => c.cfg.vault.vault as `0x${string}`;
const strat = (c: Ctx) => c.cfg.vault.strategy as `0x${string}`;

/** Order is the multicall order; decodeGovernance looks results up by key. */
const SPECS: Spec[] = [
  { key: "hookVault", target: hook, abi: hookAbi, fn: "VAULT" },
  { key: "hookGuardianModule", target: hook, abi: hookAbi, fn: "GUARDIAN_MODULE" },
  { key: "hookTimelock", target: hook, abi: hookAbi, fn: "TIMELOCK" },
  { key: "hookCap", target: hook, abi: hookAbi, fn: "cap" },
  { key: "hookLaunchUnpaused", target: hook, abi: hookAbi, fn: "launchUnpaused" },
  { key: "hookPausedUntil", target: hook, abi: hookAbi, fn: "pausedUntil" },
  { key: "hookDepositLimit", target: hook, abi: hookAbi, fn: "available_deposit_limit", args: () => [ZERO] },
  { key: "gmVault", target: gm, abi: guardianAbi, fn: "VAULT" },
  { key: "gmTimelock48", target: gm, abi: guardianAbi, fn: "TIMELOCK_48" },
  { key: "gmTimelock72", target: gm, abi: guardianAbi, fn: "TIMELOCK_72" },
  { key: "gmGuardian", target: gm, abi: guardianAbi, fn: "guardian" },
  { key: "gmHook", target: gm, abi: guardianAbi, fn: "hook" },
  { key: "gmHookSet", target: gm, abi: guardianAbi, fn: "hookSet" },
  { key: "gmClosed", target: gm, abi: guardianAbi, fn: "closed" },
  { key: "gmTwoKey", target: gm, abi: guardianAbi, fn: "twoKeyShutdown" },
  { key: "gmShutdownAt", target: gm, abi: guardianAbi, fn: "shutdownAt" },
  { key: "gmShutdownConfirmed", target: gm, abi: guardianAbi, fn: "shutdownConfirmed" },
  { key: "agVault", target: ag, abi: allocAbi, fn: "VAULT" },
  { key: "agGuardianModule", target: ag, abi: allocAbi, fn: "GUARDIAN_MODULE" },
  { key: "agTimelock", target: ag, abi: allocAbi, fn: "TIMELOCK" },
  { key: "agAllocator", target: ag, abi: allocAbi, fn: "allocators", args: (c) => [c.g.allocator] },
  { key: "agConfig", target: ag, abi: allocAbi, fn: "configs", args: (c) => [strat(c)] },
  { key: "agEpochMoveBps", target: ag, abi: allocAbi, fn: "epochMoveBps" },
  { key: "agCooldown", target: ag, abi: allocAbi, fn: "cooldown" },
  { key: "agMinIdleBps", target: ag, abi: allocAbi, fn: "minIdleBps" },
  { key: "reporterVault", target: (c) => c.g.reporter as `0x${string}`, abi: reporterAbi, fn: "VAULT" },
  { key: "vaultStrategy", target: vault, abi: vaultAbi, fn: "strategies", args: (c) => [strat(c)] },
  { key: "vaultDepositHook", target: vault, abi: vaultAbi, fn: "deposit_hook" },
  { key: "vaultRoleManager", target: vault, abi: vaultAbi, fn: "role_manager" },
  { key: "vaultTotalAssets", target: vault, abi: vaultAbi, fn: "totalAssets" },
  { key: "vaultTotalIdle", target: vault, abi: vaultAbi, fn: "totalIdle" },
];

export const GOVERNANCE_KEYS = SPECS.map((s) => s.key);

/** Governance checks need these optional config fields. */
export function governanceContext(cfg: SepoliaConfig): Ctx | null {
  const g = cfg.governance;
  if (!g || !cfg.vault.hook || !cfg.vault.strategy) return null;
  return { cfg, g };
}

export function governanceCalls(cfg: SepoliaConfig): Call[] {
  const c = governanceContext(cfg);
  if (!c) return [];
  return SPECS.map((s) => ({
    target: s.target(c),
    callData: encodeFunctionData({ abi: s.abi, functionName: s.fn, args: s.args?.(c) ?? [] } as never),
  }));
}

export type GovernanceReads = { values: Record<string, unknown>; errors: Record<string, string> };

/** Decode each sub-result on its own; `results === null` means the whole multicall failed. */
export function decodeGovernance(results: CallResult[] | null, error?: string): GovernanceReads {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  if (!results) {
    for (const k of GOVERNANCE_KEYS) errors[k] = `multicall failed: ${error ?? "unknown error"}`;
    return { values, errors };
  }
  SPECS.forEach((s, i) => {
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

// ---------------------------------------------------------------- pure checks

const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const big = (v: unknown): bigint | null => (typeof v === "bigint" ? v : null);
const short = (a: unknown) => (typeof a === "string" ? `${a.slice(0, 8)}…${a.slice(-4)}` : "unreadable");

type Item = { label: string; read: string[]; ok: (r: GovernanceReads) => boolean; got: (r: GovernanceReads) => unknown; want: string };

function wiringCheck(name: string, okText: string, items: Item[], r: GovernanceReads): CheckEntry {
  const problems: string[] = [];
  for (const it of items) {
    const err = it.read.map((k) => r.errors[k]).find(Boolean);
    if (err) problems.push(`${it.label}: ${err}`);
    else if (!it.ok(r)) problems.push(`${it.label} is ${short(it.got(r))}, expected ${short(it.want)}`);
  }
  return { name, status: problems.length ? "fail" : "pass", severity: "critical", detail: problems.length ? problems.join("; ") : okText };
}

const addrItem = (label: string, key: string, want: string): Item => ({
  label,
  read: [key],
  ok: (r) => same(r.values[key], want),
  got: (r) => r.values[key],
  want,
});

export function governanceChecks(cfg: SepoliaConfig, r: GovernanceReads, nowSeconds: number): CheckEntry[] {
  const c = governanceContext(cfg);
  if (!c) return [];
  const g = c.g;
  const v = cfg.vault;
  const out: CheckEntry[] = [];

  out.push(
    wiringCheck(
      "hook-wiring",
      "deposit hook points at the vault, guardian module and 48h timelock; vault uses this hook",
      [
        addrItem("hook.VAULT()", "hookVault", v.vault),
        addrItem("hook.GUARDIAN_MODULE()", "hookGuardianModule", g.guardianModule),
        addrItem("hook.TIMELOCK()", "hookTimelock", g.timelock48),
        addrItem("vault.deposit_hook()", "vaultDepositHook", v.hook!),
      ],
      r,
    ),
  );
  out.push(
    wiringCheck(
      "guardian-wiring",
      "guardian module is closed, has the expected guardian, hook, vault and timelocks",
      [
        addrItem("guardianModule.VAULT()", "gmVault", v.vault),
        addrItem("guardianModule.guardian()", "gmGuardian", g.guardian),
        addrItem("guardianModule.hook()", "gmHook", v.hook!),
        addrItem("guardianModule.TIMELOCK_48()", "gmTimelock48", g.timelock48),
        addrItem("guardianModule.TIMELOCK_72()", "gmTimelock72", g.timelock72),
        { label: "guardianModule.hookSet()", read: ["gmHookSet"], ok: (x) => x.values.gmHookSet === true, got: (x) => String(x.values.gmHookSet), want: "true" },
        { label: "guardianModule.closed()", read: ["gmClosed"], ok: (x) => x.values.gmClosed === true, got: (x) => String(x.values.gmClosed), want: "true" },
      ],
      r,
    ),
  );
  out.push(
    wiringCheck(
      "allocator-wiring",
      "allocator guard points at the vault, guardian module and 72h timelock; allocator is enabled; strategy is active on the vault",
      [
        addrItem("allocatorGuard.VAULT()", "agVault", v.vault),
        addrItem("allocatorGuard.GUARDIAN_MODULE()", "agGuardianModule", g.guardianModule),
        addrItem("allocatorGuard.TIMELOCK()", "agTimelock", g.timelock72),
        { label: "allocatorGuard.allocators(allocator)", read: ["agAllocator"], ok: (x) => x.values.agAllocator === true, got: (x) => String(x.values.agAllocator), want: "true" },
        {
          label: "vault.strategies(strategy).activation",
          read: ["vaultStrategy"],
          ok: (x) => (big((x.values.vaultStrategy as readonly unknown[] | undefined)?.[0]) ?? 0n) > 0n,
          got: () => "0 (inactive)",
          want: "non-zero",
        },
      ],
      r,
    ),
  );
  out.push(
    wiringCheck(
      "reporter-roles-wiring",
      "reporter points at the vault; vault role manager matches the manifest",
      [addrItem("reporter.VAULT()", "reporterVault", v.vault), addrItem("vault.role_manager()", "vaultRoleManager", g.roleManager)],
      r,
    ),
  );

  // --- deposits paused / open
  {
    const launch = r.values.hookLaunchUnpaused;
    const until = big(r.values.hookPausedUntil);
    const err = r.errors.hookLaunchUnpaused ?? r.errors.hookPausedUntil;
    let status: "pass" | "fail" = "pass";
    let detail: string;
    if (err) {
      status = "fail";
      detail = `pause state unreadable: ${err}`;
    } else if (launch !== true) {
      status = "fail";
      detail = "hook.launchUnpaused() is false: deposits have not been opened by the timelock";
    } else if (until !== null && until !== 0n && BigInt(nowSeconds) < until) {
      status = "fail";
      detail = `guardian pause active until ${until} (${until - BigInt(nowSeconds)}s left)`;
    } else {
      detail = "deposits are open (launchUnpaused true, no active guardian pause)";
    }
    out.push({ name: "deposits-paused", status, severity: "critical", detail });
  }

  // --- shutdown flags
  {
    const at = big(r.values.gmShutdownAt);
    const confirmed = r.values.gmShutdownConfirmed;
    const err = r.errors.gmShutdownAt ?? r.errors.gmShutdownConfirmed;
    const twoKey = r.values.gmTwoKey === true ? "two-key shutdown mode ON" : "two-key shutdown mode off";
    let status: "pass" | "fail" = "pass";
    let detail = `no shutdown recorded (shutdownAt 0, shutdownConfirmed false; ${twoKey})`;
    if (err) {
      status = "fail";
      detail = `shutdown flags unreadable: ${err}`;
    } else if ((at ?? 0n) !== 0n || confirmed === true) {
      status = "fail";
      detail = `shutdown recorded: shutdownAt ${at}, shutdownConfirmed ${String(confirmed)} (${twoKey})`;
    }
    out.push({ name: "shutdown-flags", status, severity: "critical", detail });
  }

  // --- deposit capacity (cap, utilization, hook-reported limit)
  {
    const cap = big(r.values.hookCap);
    const assets = big(r.values.vaultTotalAssets);
    const limit = big(r.values.hookDepositLimit);
    const err = r.errors.hookCap ?? r.errors.vaultTotalAssets ?? r.errors.hookDepositLimit;
    let status: "pass" | "fail" = "pass";
    let detail: string;
    if (err || cap === null || assets === null || limit === null) {
      status = "fail";
      detail = `deposit capacity unreadable: ${err ?? "missing value"}`;
    } else if (cap === 0n) {
      status = "fail";
      detail = "hook.cap() is 0";
    } else {
      const util = Number((assets * 1_000_000n) / cap) / 100; // bps with 0.01 resolution
      const base = `cap ${cap}, totalAssets ${assets}, utilization ${util.toFixed(2)} bps, hook deposit limit ${limit}`;
      if (limit === 0n) {
        status = "fail";
        detail = `${base}: hook reports ZERO deposit capacity (cap reached, paused, or the hook's price/sequencer check is failing)`;
      } else if (util >= g.capUtilizationWarnBps) {
        status = "fail";
        detail = `${base}: at or above ${g.capUtilizationWarnBps} bps of the cap`;
      } else {
        detail = `${base} (warn at ${g.capUtilizationWarnBps} bps)`;
      }
    }
    out.push({ name: "deposit-capacity", status, severity: "warning", detail });
  }

  // --- allocator parameters never looser than the pinned expectation
  {
    const e = g.allocatorExpected;
    const cfgTuple = r.values.agConfig as readonly [boolean, bigint, bigint] | undefined;
    const epoch = big(r.values.agEpochMoveBps);
    const cooldown = big(r.values.agCooldown);
    const minIdle = big(r.values.agMinIdleBps);
    const err = r.errors.agConfig ?? r.errors.agEpochMoveBps ?? r.errors.agCooldown ?? r.errors.agMinIdleBps;
    const problems: string[] = [];
    if (err || !cfgTuple || epoch === null || cooldown === null || minIdle === null) {
      problems.push(`allocator parameters unreadable: ${err ?? "missing value"}`);
    } else {
      const [approved, capAbs, capBps] = cfgTuple;
      if (!approved) problems.push("strategy is not approved in the allocator guard");
      if (capAbs > BigInt(e.capAbs)) problems.push(`capAbs ${capAbs} is looser than expected ${e.capAbs}`);
      if (capBps > BigInt(e.capBps)) problems.push(`capBps ${capBps} is looser than expected ${e.capBps}`);
      if (epoch > BigInt(e.epochMoveBps)) problems.push(`epochMoveBps ${epoch} is looser than expected ${e.epochMoveBps}`);
      if (cooldown < BigInt(e.cooldown)) problems.push(`cooldown ${cooldown}s is shorter than expected ${e.cooldown}s`);
      if (minIdle < BigInt(e.minIdleBps)) problems.push(`minIdleBps ${minIdle} is lower than expected ${e.minIdleBps}`);
    }
    out.push({
      name: "allocator-params",
      status: problems.length ? "fail" : "pass",
      severity: "critical",
      detail: problems.length
        ? problems.join("; ")
        : `strategy approved; capAbs ${cfgTuple![1]}, capBps ${cfgTuple![2]}, epochMoveBps ${epoch}, cooldown ${cooldown}s, minIdleBps ${minIdle} (none looser than pinned limits)`,
    });
  }

  // --- the vault's actual position is inside the allocator caps
  {
    const cfgTuple = r.values.agConfig as readonly [boolean, bigint, bigint] | undefined;
    const sp = r.values.vaultStrategy as readonly [bigint, bigint, bigint, bigint] | undefined;
    const assets = big(r.values.vaultTotalAssets);
    const err = r.errors.agConfig ?? r.errors.vaultStrategy ?? r.errors.vaultTotalAssets;
    let status: "pass" | "fail" = "pass";
    let detail: string;
    if (err || !cfgTuple || !sp || assets === null) {
      status = "fail";
      detail = `allocation unreadable: ${err ?? "missing value"}`;
    } else {
      const debt = sp[2];
      const [, capAbs, capBps] = cfgTuple;
      const shareBps = assets === 0n ? 0 : Number((debt * 100_000_000n) / assets) / 10_000;
      const problems: string[] = [];
      if (debt > capAbs) problems.push(`debt ${debt} above capAbs ${capAbs}`);
      if (debt * 10_000n > capBps * assets) problems.push(`debt is ${shareBps.toFixed(2)} bps of totalAssets, above capBps ${capBps}`);
      if (debt > sp[3]) problems.push(`debt ${debt} above vault max_debt ${sp[3]}`);
      if (problems.length) {
        status = "fail";
        detail = problems.join("; ");
      } else {
        detail = `strategy debt ${debt} is ${shareBps.toFixed(2)} bps of totalAssets (capBps ${capBps}), capAbs ${capAbs}, vault max_debt ${sp[3]}`;
      }
    }
    out.push({ name: "allocator-caps", status, severity: "critical", detail });
  }

  // --- idle floor actually satisfied
  {
    const idle = big(r.values.vaultTotalIdle);
    const assets = big(r.values.vaultTotalAssets);
    const floor = big(r.values.agMinIdleBps);
    const err = r.errors.vaultTotalIdle ?? r.errors.vaultTotalAssets ?? r.errors.agMinIdleBps;
    let status: "pass" | "fail" = "pass";
    let detail: string;
    if (err || idle === null || assets === null || floor === null) {
      status = "fail";
      detail = `idle floor unreadable: ${err ?? "missing value"}`;
    } else if (assets === 0n) {
      detail = "vault is empty: idle floor not applicable";
    } else {
      const idleBps = Number((idle * 100_000_000n) / assets) / 10_000;
      if (idle * 10_000n < floor * assets) {
        status = "fail";
        detail = `idle ${idle} is ${idleBps.toFixed(2)} bps of totalAssets, below the allocator guard's minIdleBps ${floor}: withdrawals may be constrained`;
      } else {
        detail = `idle ${idle} is ${idleBps.toFixed(2)} bps of totalAssets (floor ${floor} bps)`;
      }
    }
    out.push({ name: "allocator-idle-floor", status, severity: "warning", detail });
  }

  // --- reporter freshness (vault's own last_report for the strategy)
  {
    const sp = r.values.vaultStrategy as readonly [bigint, bigint, bigint, bigint] | undefined;
    let status: "pass" | "fail" = "pass";
    let detail: string;
    if (r.errors.vaultStrategy || !sp) {
      status = "fail";
      detail = `strategy report time unreadable: ${r.errors.vaultStrategy ?? "missing value"}`;
    } else {
      const last = sp[1];
      const age = BigInt(nowSeconds) - last;
      if (last === 0n || age < 0n) {
        status = "fail";
        detail = `strategy last_report is ${last === 0n ? "zero" : "in the future"} (${last})`;
      } else if (age > BigInt(g.maxReportAgeSeconds)) {
        status = "fail";
        detail = `strategy last reported ${age}s ago (max ${g.maxReportAgeSeconds}s): Aave interest is not being booked; call Reporter.reportStrategy`;
      } else {
        detail = `strategy last reported ${age}s ago (max ${g.maxReportAgeSeconds}s)`;
      }
    }
    out.push({ name: "reporter-freshness", status, severity: "warning", detail });
  }

  return out;
}
