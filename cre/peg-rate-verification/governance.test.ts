import { describe, expect, it } from "vitest";
import { aggregate3Reply, FIXTURE_NOW as NOW, GOV_LIVE, GOV_LIVE_RESULTS, govResults, LIVE, sepoliaCfg as cfg } from "./fixtures.sepolia";
import { decodeGovernance, GOVERNANCE_KEYS, governanceCalls, governanceChecks } from "./governance";
import { decodeAggregate3, encodeAggregate3, type CallResult } from "./multicall";
import { buildVaultReport } from "./vaultReport";
import { decodeSepolia, sepoliaInputs } from "./sepolia";
import { liveResults } from "./fixtures.sepolia";
import { encodeFunctionResult, parseAbi } from "viem";

const G = cfg.governance!;
const enc = (sig: string, v: unknown): CallResult => {
  const abi = parseAbi([`function ${sig}`] as never) as readonly { name: string }[];
  return { success: true, returnData: encodeFunctionResult({ abi, functionName: abi[0]!.name, result: v } as never) };
};
const run = (over: Record<string, CallResult> = {}, now = NOW) => {
  const checks = governanceChecks(cfg, decodeGovernance(govResults(over)), now);
  return Object.fromEntries(checks.map((c) => [c.name, c]));
};
const BAD = "0x0000000000000000000000000000000000000bad";
const addr = (sig: string) => enc(`${sig} view returns (address)`, BAD);

describe("governanceCalls", () => {
  it("batches 31 reads into one aggregate3 call, targeting the manifest addresses", () => {
    const calls = governanceCalls(cfg);
    expect(calls).toHaveLength(GOVERNANCE_KEYS.length);
    expect(calls).toHaveLength(31);
    expect(encodeAggregate3(calls).startsWith("0x82ad56cb")).toBe(true);
    const targets = new Set(calls.map((c) => c.target.toLowerCase()));
    for (const a of [cfg.vault.hook!, G.guardianModule, G.allocatorGuard, G.reporter, cfg.vault.vault]) expect(targets.has(a.toLowerCase())).toBe(true);
    expect(targets.size).toBe(5);
  });
  it("is empty when governance (or hook/strategy) is not configured", () => {
    expect(governanceCalls({ ...cfg, governance: undefined })).toEqual([]);
    expect(governanceChecks({ ...cfg, governance: undefined }, decodeGovernance(null, "x"), NOW)).toEqual([]);
  });
});

describe("live state passes every governance check", () => {
  it("round-trips through aggregate3 and passes all 11 checks", () => {
    const data = aggregate3Reply(govResults());
    const checks = governanceChecks(cfg, decodeGovernance(decodeAggregate3(data, 31)), NOW);
    expect(checks.map((c) => c.name)).toEqual([
      "hook-wiring",
      "guardian-wiring",
      "allocator-wiring",
      "reporter-roles-wiring",
      "deposits-paused",
      "shutdown-flags",
      "deposit-capacity",
      "allocator-params",
      "allocator-caps",
      "allocator-idle-floor",
      "reporter-freshness",
    ]);
    for (const c of checks) expect([c.name, c.status]).toEqual([c.name, "pass"]);
  });
  it("reports the real numbers in the details", () => {
    const r = run();
    expect(r["deposit-capacity"]!.detail).toContain(`cap ${GOV_LIVE.cap}`);
    expect(r["deposit-capacity"]!.detail).toContain("utilization 0.10 bps");
    expect(r["allocator-caps"]!.detail).toContain("4000.00 bps of totalAssets (capBps 10000)");
    expect(r["allocator-idle-floor"]!.detail).toContain("6000.00 bps");
    expect(r["reporter-freshness"]!.detail).toContain("65000s");
  });
});

describe("wiring checks (critical)", () => {
  it("hook-wiring names the wrong field", () => {
    const r = run({ hookGuardianModule: addr("GUARDIAN_MODULE()") });
    expect(r["hook-wiring"]).toMatchObject({ status: "fail", severity: "critical" });
    expect(r["hook-wiring"]!.detail).toContain("hook.GUARDIAN_MODULE()");
    expect(r["guardian-wiring"]!.status).toBe("pass");
  });
  it("vault pointing at a different hook fails hook-wiring", () => {
    expect(run({ vaultDepositHook: addr("deposit_hook()") })["hook-wiring"]!.detail).toContain("vault.deposit_hook()");
  });
  it("guardian-wiring fails on a swapped guardian, an unset hook, or an unclosed module", () => {
    expect(run({ gmGuardian: addr("guardian()") })["guardian-wiring"]!.detail).toContain("guardianModule.guardian()");
    expect(run({ gmHookSet: enc("hookSet() view returns (bool)", false) })["guardian-wiring"]!.detail).toContain("hookSet()");
    const closed = run({ gmClosed: enc("closed() view returns (bool)", false) })["guardian-wiring"]!;
    expect(closed.status).toBe("fail");
    expect(closed.detail).toContain("closed() is false");
  });
  it("allocator-wiring fails when the allocator is disabled or the strategy inactive", () => {
    expect(run({ agAllocator: enc("allocators(address) view returns (bool)", false) })["allocator-wiring"]!.status).toBe("fail");
    const inactive = enc("strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)", [0n, 0n, 0n, 0n]);
    expect(run({ vaultStrategy: inactive })["allocator-wiring"]!.detail).toContain("activation");
  });
  it("role manager mismatch fails reporter-roles-wiring", () => {
    expect(run({ vaultRoleManager: addr("role_manager()") })["reporter-roles-wiring"]!.status).toBe("fail");
    expect(run({ reporterVault: addr("VAULT()") })["reporter-roles-wiring"]!.detail).toContain("reporter.VAULT()");
  });
});

describe("pause and shutdown flags", () => {
  it("fails while a guardian pause is active and passes once it expired", () => {
    const paused = enc("pausedUntil() view returns (uint256)", BigInt(NOW + 3600));
    const r = run({ hookPausedUntil: paused });
    expect(r["deposits-paused"]).toMatchObject({ status: "fail", severity: "critical" });
    expect(r["deposits-paused"]!.detail).toContain("3600s left");
    expect(run({ hookPausedUntil: paused }, NOW + 3601)["deposits-paused"]!.status).toBe("pass");
  });
  it("fails when the timelock never opened deposits", () => {
    expect(run({ hookLaunchUnpaused: enc("launchUnpaused() view returns (bool)", false) })["deposits-paused"]!.detail).toContain("launchUnpaused() is false");
  });
  it("fails on a recorded or confirmed shutdown and mentions two-key mode", () => {
    const a = run({ gmShutdownAt: enc("shutdownAt() view returns (uint256)", 123n) })["shutdown-flags"]!;
    expect([a.status, a.severity]).toEqual(["fail", "critical"]);
    expect(a.detail).toContain("shutdownAt 123");
    expect(run({ gmShutdownConfirmed: enc("shutdownConfirmed() view returns (bool)", true), gmTwoKey: enc("twoKeyShutdown() view returns (bool)", true) })["shutdown-flags"]!.detail).toContain("two-key shutdown mode ON");
  });
});

describe("deposit-capacity (warning)", () => {
  it("warns at the utilization threshold and when the hook reports zero capacity", () => {
    const nearCap = run({ hookCap: enc("cap() view returns (uint256)", 12_000_000n), hookDepositLimit: enc("available_deposit_limit(address) view returns (uint256)", 2_000_000n) })["deposit-capacity"]!;
    expect([nearCap.status, nearCap.severity]).toEqual(["fail", "warning"]);
    expect(nearCap.detail).toContain("at or above 8000 bps");
    const zero = run({ hookDepositLimit: enc("available_deposit_limit(address) view returns (uint256)", 0n) })["deposit-capacity"]!;
    expect(zero.detail).toContain("ZERO deposit capacity");
  });
  it("fails on a zero cap", () => {
    expect(run({ hookCap: enc("cap() view returns (uint256)", 0n) })["deposit-capacity"]!.detail).toBe("hook.cap() is 0");
  });
});

describe("allocator-params: any loosening of the pinned limits is critical", () => {
  const cfgOf = (a: bigint, b: bigint) => enc("configs(address) view returns (bool approved, uint256 capAbs, uint256 capBps)", [true, a, b]);
  it("accepts equal or tighter limits", () => {
    const tighter = run({ agEpochMoveBps: enc("epochMoveBps() view returns (uint256)", 1000n), agCooldown: enc("cooldown() view returns (uint256)", 7200n), agMinIdleBps: enc("minIdleBps() view returns (uint256)", 3000n), agConfig: cfgOf(1_000_000_000n, 5000n) });
    expect(tighter["allocator-params"]!.status).toBe("pass");
  });
  it("flags each loosened parameter by name", () => {
    expect(run({ agConfig: cfgOf(GOV_LIVE.capAbs + 1n, GOV_LIVE.capBps) })["allocator-params"]!.detail).toContain("capAbs");
    expect(run({ agConfig: cfgOf(GOV_LIVE.capAbs, 10001n) })["allocator-params"]!.detail).toContain("capBps 10001 is looser");
    expect(run({ agEpochMoveBps: enc("epochMoveBps() view returns (uint256)", 5000n) })["allocator-params"]!.detail).toContain("epochMoveBps 5000");
    expect(run({ agCooldown: enc("cooldown() view returns (uint256)", 60n) })["allocator-params"]!.detail).toContain("cooldown 60s is shorter");
  });
  it("still fails closed when a positive idle-floor pin is undercut", () => {
    const pinned = { ...cfg, governance: { ...cfg.governance!, allocatorExpected: { ...cfg.governance!.allocatorExpected, minIdleBps: 1 } } };
    const checks = governanceChecks(pinned, decodeGovernance(govResults({ agMinIdleBps: enc("minIdleBps() view returns (uint256)", 0n) })), NOW);
    const params = checks.find((c) => c.name === "allocator-params");
    expect(params?.status).toBe("fail");
    expect(params?.detail).toContain("minIdleBps 0 is lower");
  });
  it("flags an unapproved strategy", () => {
    const unapproved = enc("configs(address) view returns (bool approved, uint256 capAbs, uint256 capBps)", [false, GOV_LIVE.capAbs, GOV_LIVE.capBps]);
    expect(run({ agConfig: unapproved })["allocator-params"]!.detail).toContain("not approved");
  });
});

describe("allocator-caps and idle floor", () => {
  const strat = (debt: bigint, max: bigint) => enc("strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)", [1n, GOV_LIVE.strategyLastReport, debt, max]);
  it("fails when debt exceeds capBps of totalAssets, capAbs or the vault max_debt", () => {
    // 10,000,001 of 10,000,000 is above capBps 10000
    expect(run({ vaultStrategy: strat(10_000_001n, GOV_LIVE.capAbs) })["allocator-caps"]!.detail).toContain("above capBps 10000");
    expect(run({ vaultStrategy: strat(GOV_LIVE.capAbs + 1n, GOV_LIVE.capAbs + 2n), vaultTotalAssets: enc("totalAssets() view returns (uint256)", 10n ** 12n) })["allocator-caps"]!.detail).toContain("above capAbs");
    expect(run({ vaultStrategy: strat(LIVE.debt, 1n) })["allocator-caps"]!.detail).toContain("max_debt");
  });
  it("idle floor warns when idle drops below minIdleBps", () => {
    const low = run({
      agMinIdleBps: enc("minIdleBps() view returns (uint256)", 2_000n),
      vaultTotalIdle: enc("totalIdle() view returns (uint256)", 1_000_000n),
    })["allocator-idle-floor"]!;
    expect([low.status, low.severity]).toEqual(["fail", "warning"]);
    expect(low.detail).toContain("1000.00 bps");
    expect(run({ vaultTotalAssets: enc("totalAssets() view returns (uint256)", 0n), vaultTotalIdle: enc("totalIdle() view returns (uint256)", 0n) })["allocator-idle-floor"]!.status).toBe("pass");
  });
});

describe("reporter-freshness (warning)", () => {
  it("warns when the strategy has not been reported for longer than the limit", () => {
    const r = run({}, NOW + G.maxReportAgeSeconds);
    expect([r["reporter-freshness"]!.status, r["reporter-freshness"]!.severity]).toEqual(["fail", "warning"]);
    expect(r["reporter-freshness"]!.detail).toContain("Reporter.reportStrategy");
    expect(run({}, NOW)["reporter-freshness"]!.status).toBe("pass");
  });
  it("fails on a zero or future last_report", () => {
    const sp = (t: bigint) => enc("strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)", [1n, t, LIVE.debt, GOV_LIVE.capAbs]);
    expect(run({ vaultStrategy: sp(0n) })["reporter-freshness"]!.detail).toContain("zero");
    expect(run({ vaultStrategy: sp(BigInt(NOW + 5)) })["reporter-freshness"]!.detail).toContain("future");
  });
});

describe("read isolation", () => {
  it("a reverted read fails only the checks that use it, with the read named", () => {
    const r = run({ gmGuardian: { success: false, returnData: "0x" } });
    expect(r["guardian-wiring"]!.detail).toContain("guardianModule.guardian(): guardian() reverted");
    expect(Object.values(r).filter((c) => c.status === "fail").map((c) => c.name)).toEqual(["guardian-wiring"]);
  });
  it("empty return data is explained", () => {
    expect(run({ hookCap: { success: true, returnData: "0x" } })["deposit-capacity"]!.detail).toContain("no contract at address");
  });
  it("a failed multicall fails every governance check (with the reason) and never throws", () => {
    const checks = governanceChecks(cfg, decodeGovernance(null, "rpc timeout"), NOW);
    expect(checks).toHaveLength(11);
    expect(checks.every((c) => c.status === "fail")).toBe(true);
    expect(checks[0]!.detail).toContain("rpc timeout");
  });
});

describe("in the Sepolia report", () => {
  it("adds the 11 checks after the 9 vault checks: 20/20 on the live state", () => {
    const extraChecks = governanceChecks(cfg, decodeGovernance(govResults()), NOW);
    const r = buildVaultReport({ ...sepoliaInputs(cfg, decodeSepolia(liveResults()), NOW), extraChecks });
    expect(r.checks).toHaveLength(20);
    expect(r.summary).toBe("PASS: 20/20 checks passed");
    expect(Object.keys(GOV_LIVE_RESULTS)).toHaveLength(31);
  });
  it("a critical governance failure drives the overall severity and the alert", () => {
    const extraChecks = governanceChecks(cfg, decodeGovernance(govResults({ gmGuardian: addr("guardian()") })), NOW);
    const r = buildVaultReport({ ...sepoliaInputs(cfg, decodeSepolia(liveResults()), NOW), extraChecks });
    expect(r.severity).toBe("critical");
    expect(r.alert).toContain("guardian-wiring");
  });
});
