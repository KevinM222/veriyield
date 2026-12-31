import { readFileSync as nodeRead } from "node:fs";
import { type Hex, decodeFunctionData, keccak256, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { configSchema } from "./config";
import sepoliaV2Json from "./config.sepolia-v2.json";
import { V2_NOW, answerV2, liveV2State, multicall3Abi, shutV2State, v2Cfg, v2Reply, withV2, type V2State } from "./fixtures.v2";
import {
  GUARDIAN_ACTIONS,
  GUARDIAN_SIGNATURES,
  SENTINEL_NOTICE,
  type SentinelPolicy,
  type SentinelSnapshot,
  depegBps,
  encodeGuardianCall,
  evaluateSentinel,
  guardianSelector,
  maxTier,
  sentinelConfigSchema,
  sentinelMarkdown,
} from "./sentinel";
import { SCENARIOS, exitCodeForTier, parseSentinelArgs, runSentinelCli } from "./sentinelCli";
import { buildV2Report, sentinelPolicyV2, v2Calls } from "./v2";

const readFileSync = nodeRead as unknown as (p: string, enc: string) => string;
const text = (rel: string) => readFileSync(new URL(rel, import.meta.url).pathname, "utf8");
const guardianSol = text("../../contracts/src/GuardianModule.sol");
const constantsSol = text("../../contracts/src/libraries/BaseConstants.sol");
const manifest = JSON.parse(text("../../contracts/deployments/base-sepolia.v2.json"));

const U = 1_000_000n;
const GM = v2Cfg.governance!.guardianModule;
const STRAT = v2Cfg.vault.strategy!;
const NOW = 1_800_000_000;
const policy: SentinelPolicy = { ...sentinelPolicyV2(v2Cfg), expectShutdown: false };
const HB = policy.feed.heartbeatSeconds; // 86,400
const CUTOFF = HB + policy.feed.stalenessMarginSeconds; // 90,000

/** A healthy allocated vault: 50,000 USDC, 38,000 in the strategy, 12,000 idle; feed 1h old at $1.00. */
function snap(patch: (s: SentinelSnapshot) => void = () => {}): SentinelSnapshot {
  const s: SentinelSnapshot = {
    readAt: NOW,
    readAtSource: "block",
    blockNumber: "1",
    addresses: { guardianModule: GM, vault: v2Cfg.vault.vault, strategy: STRAT, hook: v2Cfg.vault.hook!, feed: v2Cfg.hook.priceFeed, sequencerFeed: v2Cfg.hook.sequencerFeed },
    guardian: v2Cfg.governance!.guardian,
    feed: { round: { roundId: 5n, answer: 100_000_000n, startedAt: BigInt(NOW - 3600), updatedAt: BigInt(NOW - 3600), answeredInRound: 5n }, decimals: 8 },
    sequencer: { round: { roundId: 1n, answer: 0n, startedAt: BigInt(NOW - 86_400), updatedAt: BigInt(NOW - 86_400), answeredInRound: 1n }, testnetBypass: false },
    vault: { totalAssets: 50_000n * U, totalIdle: 12_000n * U, isShutdown: false },
    strategy: { currentDebt: 38_000n * U, maxDebt: 40_000n * U, lastReport: BigInt(NOW - 3600), totalAssets: 38_000n * U, isShutdown: false, emergencyAdmin: GM },
    hook: { cap: 1_000_000n * U, launchUnpaused: true, pausedUntil: 0n, pauseUsed: 0n },
    allocator: { minIdleBps: 2_000n, capAbs: 40_000n * U, capBps: 8_000n },
    errors: {},
  };
  patch(s);
  return s;
}
const run = (patch?: (s: SentinelSnapshot) => void, pol: SentinelPolicy = policy) => evaluateSentinel(snap(patch), pol);
const price = (answer: bigint) => (s: SentinelSnapshot) => (s.feed.round = { ...s.feed.round!, answer });
const age = (seconds: number) => (s: SentinelSnapshot) => (s.feed.round = { ...s.feed.round!, updatedAt: BigInt(NOW - seconds), startedAt: BigInt(NOW - seconds) });
const codes = (r: ReturnType<typeof run>) => r.alerts.map((a) => a.code + ":" + a.tier);
const actions = (r: ReturnType<typeof run>) => r.proposals.map((p) => p.action);

function constant(name: string): number {
  const m = new RegExp("constant " + name + " = ([^;]+);").exec(constantsSol);
  if (!m) throw new Error(name + " not in BaseConstants.sol");
  let e = m[1]!.replace(/(\d[\d_]*) (hours|days)/g, (_s, n: string, u: string) => "(" + n + "*" + (u === "hours" ? 3600 : 86_400) + ")");
  e = e.replace(/\b[A-Z][A-Z_]+\b/g, (c) => String(constant(c))).replace(/(?<=\d)_(?=\d)/g, "");
  if (!/^[\d\s+*()]+$/.test(e)) throw new Error("cannot evaluate " + m[1]);
  return Function('"use strict"; return (' + e + ");")() as number;
}

// ------------------------------------------------------------------------------------------------ config + drift

describe("sentinel config: schema and drift against the contracts", () => {
  const sc = v2Cfg.sentinel!;
  it("config.sepolia-v2.json has a sentinel block that parses", () => {
    expect(configSchema.parse(JSON.parse(JSON.stringify(sepoliaV2Json))).sepoliaV2!.sentinel).toEqual(sc);
  });
  it("chainId matches the v2 deployments manifest", () => expect(sc.chainId).toBe(manifest.chainId));
  it("deallocateMaxLossBps = MAX_LOSS_BPS, pauseMaxSeconds = PAUSE_MAX, reporter watch = REPORT_INTERVAL", () => {
    expect(sc.deallocateMaxLossBps).toBe(constant("MAX_LOSS_BPS"));
    expect(sc.pauseMaxSeconds).toBe(constant("PAUSE_MAX"));
    expect(sc.reporter.watchAgeSeconds).toBe(constant("REPORT_INTERVAL"));
    expect(sc.reporter.warningAgeSeconds).toBe(v2Cfg.governance!.maxReportAgeSeconds);
  });
  it("the critical depeg band is exactly the hook's DEPEG_MIN/DEPEG_MAX band", () => {
    expect(depegBps(BigInt(constant("DEPEG_MIN")), 8)).toBe(BigInt(sc.depeg.criticalBps));
    expect(depegBps(BigInt(constant("DEPEG_MAX")), 8)).toBe(BigInt(sc.depeg.criticalBps));
    expect(policy.feed.heartbeatSeconds + policy.feed.stalenessMarginSeconds).toBe(constant("STALENESS"));
    expect(policy.sequencerGraceSeconds).toBe(constant("SEQUENCER_GRACE"));
  });
  it("rejects out-of-order bands", () => {
    const bad = (patch: object) => sentinelConfigSchema.safeParse({ ...sc, ...patch }).success;
    expect(bad({})).toBe(true);
    expect(bad({ depeg: { watchBps: 100, warningBps: 100, criticalBps: 200 } })).toBe(false);
    expect(bad({ capUtilization: { warningBps: 9999 } })).toBe(false);
    expect(bad({ capUtilization: { warningBps: 10000 } })).toBe(true);
    expect(bad({ reporter: { watchAgeSeconds: 10, warningAgeSeconds: 10 } })).toBe(false);
    expect(bad({ strategyLoss: { warningBps: 100, criticalBps: 10 } })).toBe(false);
    expect(bad({ depeg: { watchBps: -1, warningBps: 100, criticalBps: 200 } })).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------ ABI drift + calldata

describe("GuardianModule calldata: signatures, selectors and encoding checked against GuardianModule.sol", () => {
  /** "function lowerCap(uint256 newCap) external onlyGuardian" -> "lowerCap(uint256)" straight from the source. */
  const canonical = (name: string) => {
    const m = new RegExp("function " + name + "\\(([^)]*)\\)\\s+external").exec(guardianSol);
    if (!m) throw new Error(name + " not found in GuardianModule.sol");
    const types = m[1]!.split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.split(/\s+/)[0]);
    return name + "(" + types.join(",") + ")";
  };
  const word = (v: bigint | string) => BigInt(v).toString(16).padStart(64, "0");

  it.each(GUARDIAN_ACTIONS)("%s: signature and selector match the Solidity source", (a) => {
    const sig = GUARDIAN_SIGNATURES[a].replace(/^function /, "").replace(/\s+\w+(?=[,)])/g, "").replace(/\s/g, "");
    expect(sig).toBe(canonical(a));
    expect(guardianSelector(a)).toBe(keccak256(toHex(canonical(a))).slice(0, 10));
  });
  it("the de-risk-only module has these functions as guardian-only (onlyGuardian)", () => {
    for (const a of GUARDIAN_ACTIONS) expect(new RegExp("function " + a + "\\([^)]*\\)[^{]*onlyGuardian").test(guardianSol)).toBe(true);
  });
  it("hand-encoded calldata equals the encoder's for every action", () => {
    const sel = (a: (typeof GUARDIAN_ACTIONS)[number]) => keccak256(toHex(canonical(a))).slice(0, 10);
    expect(encodeGuardianCall("pauseDeposits", [])).toBe(sel("pauseDeposits"));
    expect(encodeGuardianCall("lowerCap", [123n])).toBe(sel("lowerCap") + word(123n));
    expect(encodeGuardianCall("lowerMaxDebt", [STRAT, 7n])).toBe(sel("lowerMaxDebt") + word(STRAT) + word(7n));
    expect(encodeGuardianCall("deallocate", [STRAT, 0n, 10n])).toBe(sel("deallocate") + word(STRAT) + word(0n) + word(10n));
    expect(encodeGuardianCall("shutdownStrategy", [STRAT])).toBe(sel("shutdownStrategy") + word(STRAT));
  });
  it("refuses a malformed call instead of mis-encoding it", () => {
    expect(() => encodeGuardianCall("lowerCap", [])).toThrow();
    expect(() => encodeGuardianCall("lowerMaxDebt", ["not-an-address", 1n])).toThrow();
    expect(() => encodeGuardianCall("lowerCap", [-1n])).toThrow();
  });
  it("every proposal is unsigned, unbroadcast, to the guardian module, and decodes back to its args", () => {
    const r = run((s) => {
      price(97_000_000n)(s);
      s.strategy.totalAssets = 30_000n * U;
    });
    expect(r.proposals.length).toBe(5);
    for (const p of r.proposals) {
      expect(p.requiresHumanSignature).toBe(true);
      expect(p.broadcast).toBe(false);
      expect(p.target).toBe(GM);
      expect(p.value).toBe("0");
      expect(p.chainId).toBe(84532);
      expect(p.signer).toBe(v2Cfg.governance!.guardian);
      expect(p.calldata.startsWith(p.selector)).toBe(true);
      const d = decodeFunctionData({ abi: [{ type: "function", name: p.action, inputs: Object.keys(p.args).map((n) => ({ name: n, type: n === "strategy" ? "address" : "uint256" })), outputs: [], stateMutability: "nonpayable" }] as const, data: p.calldata });
      expect((d.args ?? []).map((x) => String(x).toLowerCase())).toEqual(Object.values(p.args).map((x) => x.toLowerCase()));
    }
  });
});

// ------------------------------------------------------------------------------------------------ tiers

describe("risk tiers", () => {
  it("healthy allocated vault is NORMAL with no proposals", () => {
    const r = run();
    expect(r.tier).toBe("NORMAL");
    expect(r.alerts).toEqual([]);
    expect(r.proposals).toEqual([]);
    expect(r.requiresHumanSignature).toBe(true);
    expect(r.broadcast).toBe(false);
    expect(r.notice).toBe(SENTINEL_NOTICE);
  });
  it("maxTier orders NORMAL < WATCH < WARNING < CRITICAL; exit codes follow", () => {
    expect(maxTier([])).toBe("NORMAL");
    expect(maxTier(["WATCH", "CRITICAL", "WARNING"])).toBe("CRITICAL");
    expect(maxTier(["WATCH", "WARNING"])).toBe("WARNING");
    expect(exitCodeForTier("NORMAL")).toBe(0);
    expect(exitCodeForTier("WATCH")).toBe(0);
    expect(exitCodeForTier("WARNING")).toBe(1);
    expect(exitCodeForTier("CRITICAL")).toBe(2);
  });
  it("is deterministic and JSON-safe (no bigint in the output)", () => {
    const patch = (s: SentinelSnapshot) => price(98_500_000n)(s);
    expect(run(patch)).toEqual(run(patch));
    expect(() => JSON.stringify(run(patch))).not.toThrow();
  });
});

describe("depeg bands (inclusive lower edges)", () => {
  it.each([
    [100_000_000n, "NORMAL", []],
    [99_510_000n, "NORMAL", []],
    [99_500_000n, "WATCH", []],
    [99_010_000n, "WATCH", []],
    [99_000_000n, "WARNING", ["pauseDeposits"]],
    [98_010_000n, "WARNING", ["pauseDeposits"]],
    [98_000_000n, "CRITICAL", ["pauseDeposits", "lowerMaxDebt", "deallocate"]],
    [101_000_000n, "WARNING", ["pauseDeposits"]],
    [102_500_000n, "CRITICAL", ["pauseDeposits", "lowerMaxDebt", "deallocate"]],
  ] as const)("answer %s -> %s", (answer, tier, acts) => {
    const r = run(price(answer));
    expect(r.tier).toBe(tier);
    expect(actions(r)).toEqual(acts);
    if (tier !== "NORMAL") expect(r.alerts[0]!.code).toBe("DEPEG");
  });
  it("outside the hook band is CRITICAL even if criticalBps is set wider", () => {
    const wide = { ...policy, depeg: { watchBps: 50, warningBps: 100, criticalBps: 500 } };
    expect(run(price(97_900_000n), wide).tier).toBe("CRITICAL");
    expect(run(price(98_000_000n), wide).tier).toBe("WARNING");
  });
  it("critical depeg freezes max_debt at the current debt and deallocates to zero with MAX_LOSS_BPS", () => {
    const r = run(price(97_000_000n));
    expect(r.proposals.find((p) => p.action === "lowerMaxDebt")!.args).toEqual({ strategy: STRAT, newMax: String(38_000n * U) });
    const d = r.proposals.find((p) => p.action === "deallocate")!;
    expect(d.args).toEqual({ strategy: STRAT, targetDebt: "0", maxLossBps: "10" });
    expect(d.triggers).toEqual(["DEPEG"]);
  });
  it("depegBps floors and handles other decimals", () => {
    expect(depegBps(99_995_000n, 8)).toBe(0n);
    expect(depegBps(990_000n, 6)).toBe(100n);
  });
});

describe("feed staleness vs heartbeat and the hook cutoff", () => {
  it.each([
    [HB, "NORMAL", null],
    [HB + 1, "WATCH", "FEED_PAST_HEARTBEAT"],
    [HB + 300, "WATCH", "FEED_PAST_HEARTBEAT"],
    [HB + 301, "WARNING", "FEED_LATE"],
    [CUTOFF - 901, "WARNING", "FEED_LATE"],
    [CUTOFF - 900, "CRITICAL", "FEED_NEAR_CUTOFF"],
    [CUTOFF, "CRITICAL", "FEED_NEAR_CUTOFF"],
    [CUTOFF + 1, "CRITICAL", "FEED_STALE"],
  ] as const)("age %s s -> %s", (a, tier, code) => {
    const r = run(age(a));
    expect(r.tier).toBe(tier);
    if (code) expect(r.alerts.map((x) => x.code)).toContain(code);
    expect(actions(r)).toEqual(tier === "CRITICAL" ? ["pauseDeposits", "lowerMaxDebt"] : []);
  });
  it.each([
    ["non-positive answer", (s: SentinelSnapshot) => (s.feed.round = { ...s.feed.round!, answer: 0n })],
    ["updatedAt 0", (s: SentinelSnapshot) => (s.feed.round = { ...s.feed.round!, updatedAt: 0n })],
    ["updatedAt in the future", (s: SentinelSnapshot) => (s.feed.round = { ...s.feed.round!, updatedAt: BigInt(NOW + 5) })],
    ["answeredInRound < roundId", (s: SentinelSnapshot) => (s.feed.round = { ...s.feed.round!, answeredInRound: 4n })],
  ])("invalid round (%s) is CRITICAL FEED_INVALID", (_n, patch) => {
    const r = run(patch);
    expect(codes(r)).toContain("FEED_INVALID:CRITICAL");
    expect(actions(r)).toEqual(["pauseDeposits", "lowerMaxDebt"]);
  });
  it("an unreadable feed is WARNING with no proposal (never act on missing data)", () => {
    const r = run((s) => {
      s.feed.round = null;
      s.errors["feed.round"] = "latestRoundData() reverted";
    });
    expect(r.tier).toBe("WARNING");
    expect(codes(r)).toEqual(["FEED_UNREADABLE:WARNING", "DATA_UNAVAILABLE:WATCH"]);
    expect(r.proposals).toEqual([]);
  });
});

describe("sequencer uptime (OracleDepositHook._sequencerOk)", () => {
  const seq = (patch: Partial<NonNullable<SentinelSnapshot["sequencer"]["round"]>>) => (s: SentinelSnapshot) => (s.sequencer.round = { ...s.sequencer.round!, ...patch });
  it("down is CRITICAL with pause + freeze", () => {
    const r = run(seq({ answer: 1n }));
    expect(codes(r)).toEqual(["SEQUENCER_DOWN:CRITICAL"]);
    expect(actions(r)).toEqual(["pauseDeposits", "lowerMaxDebt"]);
  });
  it("startedAt 0, updatedAt 0, or updatedAt in the future is CRITICAL SEQUENCER_INVALID", () => {
    expect(codes(run(seq({ startedAt: 0n })))).toEqual(["SEQUENCER_INVALID:CRITICAL"]);
    expect(codes(run(seq({ updatedAt: 0n })))).toEqual(["SEQUENCER_INVALID:CRITICAL"]);
    expect(codes(run(seq({ updatedAt: BigInt(NOW + 1) })))).toEqual(["SEQUENCER_INVALID:CRITICAL"]);
    expect(codes(run(seq({ startedAt: BigInt(NOW + 121) })))).toEqual(["SEQUENCER_INVALID:CRITICAL"]);
  });
  it("grace period boundary: up == grace is WARNING, grace + 1 is NORMAL", () => {
    const g = policy.sequencerGraceSeconds;
    expect(codes(run(seq({ startedAt: BigInt(NOW - g) })))).toEqual(["SEQUENCER_GRACE:WARNING"]);
    expect(run(seq({ startedAt: BigInt(NOW - g - 1) })).tier).toBe("NORMAL");
    expect(run(seq({ startedAt: BigInt(NOW - g) })).proposals).toEqual([]);
  });
  it("no sequencer configured: no sequencer alert", () => {
    expect(run((s) => (s.sequencer.round = null)).tier).toBe("NORMAL");
  });
});

describe("vault and strategy health", () => {
  it.each([
    [7_999n, "NORMAL"],
    [8_000n, "NORMAL"],
    [9_500n, "NORMAL"],
    [10_000n, "NORMAL"],
  ] as const)("allocator-cap utilization %s bps -> %s (no guardian action)", (bpsUsed, tier) => {
    const r = run((s) => {
      s.allocator.capBps = 10_000n;
      s.allocator.capAbs = 50_000n * U;
      s.allocator.minIdleBps = 0n;
      s.vault.totalIdle = 0n;
      s.strategy.currentDebt = (50_000n * U * bpsUsed) / 10_000n;
      s.strategy.totalAssets = s.strategy.currentDebt;
      s.strategy.maxDebt = 50_000n * U;
    });
    expect(r.tier).toBe(tier);
    expect(r.proposals).toEqual([]);
  });
  it("100% of a 100% on-chain cap stays NORMAL", () => {
    const r = run((s) => {
      s.allocator.capBps = 10_000n;
      s.allocator.capAbs = 50_000n * U;
      s.allocator.minIdleBps = 0n;
      s.vault.totalIdle = 0n;
      s.strategy.currentDebt = 50_000n * U;
      s.strategy.totalAssets = 50_000n * U;
      s.strategy.maxDebt = 50_000n * U;
    });
    expect(r.tier).toBe("NORMAL");
    expect(r.metrics.capUtilizationBps).toBe(10_000);
  });
  it("debt over the on-chain allocator cap is WARNING", () => {
    const r = run((s) => {
      s.allocator.capBps = 10_000n;
      s.allocator.capAbs = 50_000n * U;
      s.strategy.currentDebt = 50_100n * U;
      s.strategy.totalAssets = s.strategy.currentDebt;
      s.strategy.maxDebt = 60_000n * U;
    });
    expect(codes(r)).toContain("CAP_UTILIZATION:WARNING");
  });
  it("idle exactly at the floor is NORMAL; one unit below is WARNING with a deallocate that restores the floor", () => {
    const floor = 10_000n * U;
    expect(run((s) => (s.vault.totalIdle = floor)).tier).toBe("NORMAL");
    const r = run((s) => (s.vault.totalIdle = floor - 1n));
    expect(codes(r)).toEqual(["IDLE_BELOW_FLOOR:WARNING"]);
    expect(r.proposals.map((p) => [p.action, p.args.targetDebt])).toEqual([["deallocate", String(38_000n * U - 1n)]]);
  });
  it("idle at half the floor is still WARNING; below half is CRITICAL", () => {
    expect(codes(run((s) => (s.vault.totalIdle = 5_000n * U)))).toEqual(["IDLE_BELOW_FLOOR:WARNING"]);
    const r = run((s) => (s.vault.totalIdle = 5_000n * U - 1n));
    expect(codes(r)).toEqual(["IDLE_CRITICAL:CRITICAL"]);
    expect(r.proposals[0]!.args.targetDebt).toBe(String(38_000n * U - (5_000n * U + 1n)));
  });
  it("idle below floor with no debt: alert, nothing to deallocate", () => {
    const r = run((s) => {
      s.vault.totalIdle = 0n;
      s.strategy.currentDebt = 0n;
    });
    expect(r.tier).toBe("CRITICAL");
    expect(r.proposals).toEqual([]);
  });
  it("debt above the allocator cap (min of capAbs and capBps) proposes deallocating to the cap", () => {
    const r = run((s) => {
      s.strategy.currentDebt = 41_000n * U;
      s.strategy.maxDebt = 45_000n * U;
      s.strategy.totalAssets = 41_000n * U;
      s.vault.totalIdle = 10_000n * U;
    });
    expect(codes(r)).toEqual(["CAP_UTILIZATION:WARNING", "DEBT_OVER_ALLOCATOR_CAP:WARNING"]);
    expect(r.proposals.map((p) => [p.action, p.args.targetDebt])).toEqual([["deallocate", String(40_000n * U)]]);
  });
  it("debt above max_debt proposes deallocating to max_debt; the lowest target wins when several apply", () => {
    const r = run((s) => (s.strategy.maxDebt = 30_000n * U));
    expect(codes(r)).toEqual(["DEBT_OVER_MAX_DEBT:WARNING"]);
    expect(r.proposals[0]!.args.targetDebt).toBe(String(30_000n * U));
    const both = run((s) => {
      s.strategy.maxDebt = 30_000n * U;
      price(97_000_000n)(s);
    });
    const d = both.proposals.find((p) => p.action === "deallocate")!;
    expect(d.args.targetDebt).toBe("0");
    expect(d.triggers).toEqual(["DEBT_OVER_MAX_DEBT", "DEPEG"]);
    expect(d.tier).toBe("CRITICAL");
    expect(both.skipped).toContainEqual({ action: "lowerMaxDebt", reason: expect.stringContaining("already at or below") });
  });
  it("strategy loss: 9 bps NORMAL, 10 bps WARNING (freeze), 100 bps CRITICAL (cap, freeze to 0, unwind, shut down)", () => {
    const loss = (bp: bigint) => (s: SentinelSnapshot) => (s.strategy.totalAssets = 38_000n * U - (38_000n * U * bp) / 10_000n);
    expect(run(loss(9n)).tier).toBe("NORMAL");
    const w = run(loss(10n));
    expect(codes(w)).toEqual(["STRATEGY_LOSS:WARNING"]);
    expect(actions(w)).toEqual(["lowerMaxDebt"]);
    const c = run(loss(100n));
    expect(codes(c)).toEqual(["STRATEGY_LOSS:CRITICAL"]);
    expect(actions(c)).toEqual(["lowerCap", "lowerMaxDebt", "deallocate", "shutdownStrategy"]);
    expect(c.proposals.find((p) => p.action === "lowerCap")!.args.newCap).toBe(String(50_000n * U));
    expect(c.proposals.find((p) => p.action === "lowerMaxDebt")!.args.newMax).toBe("0");
    expect(c.proposals.find((p) => p.action === "deallocate")!.expectedRevert).toMatch(/maxLossBps 10/);
  });
  it("shutdownStrategy is skipped when the guardian module is not the strategy's emergencyAdmin, or it is already shut down", () => {
    const loss = (s: SentinelSnapshot) => (s.strategy.totalAssets = 30_000n * U);
    const notAdmin = run((s) => {
      loss(s);
      s.strategy.emergencyAdmin = "0x000000000000000000000000000000000000bEEF";
    });
    expect(actions(notAdmin)).not.toContain("shutdownStrategy");
    expect(notAdmin.skipped).toContainEqual({ action: "shutdownStrategy", reason: expect.stringContaining("BadTarget") });
    const already = run((s) => {
      loss(s);
      s.strategy.isShutdown = true;
    });
    expect(actions(already)).not.toContain("shutdownStrategy");
    expect(codes(already)).toContain("STRATEGY_SHUTDOWN_WITH_DEBT:WARNING");
  });
  it("a shut-down strategy that still holds debt is WARNING with deallocate to zero", () => {
    const r = run((s) => (s.strategy.isShutdown = true));
    expect(codes(r)).toEqual(["STRATEGY_SHUTDOWN_WITH_DEBT:WARNING"]);
    expect(r.proposals.map((p) => p.id)).toEqual(["deallocate(" + STRAT + ",0,10)"]);
  });
  it("reporter freshness: watch after REPORT_INTERVAL, warning after maxReportAgeSeconds, only with debt", () => {
    const at = (a: number) => (s: SentinelSnapshot) => (s.strategy.lastReport = BigInt(NOW - a));
    expect(run(at(43_200)).tier).toBe("NORMAL");
    expect(codes(run(at(43_201)))).toEqual(["REPORT_STALE:WATCH"]);
    expect(codes(run(at(172_800)))).toEqual(["REPORT_STALE:WATCH"]);
    expect(codes(run(at(172_801)))).toEqual(["REPORT_STALE:WARNING"]);
    expect(run(at(172_801)).proposals).toEqual([]);
    expect(
      run((s) => {
        at(999_999)(s);
        s.strategy.currentDebt = 0n;
        s.strategy.totalAssets = 0n;
        s.vault.totalIdle = 50_000n * U;
      }).tier,
    ).toBe("NORMAL");
  });
  it("expected shutdown is WATCH, not CRITICAL, and an open vault fails that expectation", () => {
    const expected = { ...policy, expectShutdown: true };
    const shut = run((s) => {
      s.vault.isShutdown = true;
    }, expected);
    expect(shut.tier).toBe("WATCH");
    expect(codes(shut)).toContain("VAULT_SHUTDOWN:WATCH");
    const open = run(() => {}, expected);
    expect(open.tier).toBe("CRITICAL");
    expect(codes(open)).toContain("VAULT_SHUTDOWN:CRITICAL");
  });
  it("vault shutdown is CRITICAL and proposes nothing (what it would propose is listed as skipped)", () => {
    const r = run((s) => {
      s.vault.isShutdown = true;
      price(97_000_000n)(s);
    });
    expect(r.tier).toBe("CRITICAL");
    expect(codes(r)).toContain("VAULT_SHUTDOWN:CRITICAL");
    expect(r.proposals).toEqual([]);
    expect(r.skipped.map((x) => x.action)).toEqual(["pauseDeposits", "lowerMaxDebt", "deallocate"]);
  });
});

describe("guardian proposal preconditions", () => {
  const depeg = price(98_900_000n);
  it("already paused 14 days ahead: pauseDeposits skipped, DEPOSITS_PAUSED reported", () => {
    const r = run((s) => {
      depeg(s);
      s.hook.pausedUntil = BigInt(NOW + policy.pauseMaxSeconds);
      s.hook.pauseUsed = BigInt(policy.pauseMaxSeconds);
    });
    expect(codes(r)).toContain("DEPOSITS_PAUSED:WATCH");
    expect(r.proposals).toEqual([]);
    expect(r.skipped[0]!.action).toBe("pauseDeposits");
  });
  it("deposits never opened: pauseDeposits skipped", () => {
    const r = run((s) => {
      depeg(s);
      s.hook.launchUnpaused = false;
    });
    expect(r.proposals).toEqual([]);
    expect(r.skipped[0]!.reason).toMatch(/never opened/);
  });
  it("pause budget spent (PauseBudget would revert): falls back to lowerCap(totalAssets)", () => {
    const r = run((s) => {
      depeg(s);
      s.hook.pauseUsed = 1n;
    });
    expect(actions(r)).toEqual(["lowerCap"]);
    expect(r.proposals[0]!.args.newCap).toBe(String(50_000n * U));
    expect(r.skipped[0]!.reason).toMatch(/PauseBudget/);
  });
  it("lowerCap fallback skipped when assets already fill the cap", () => {
    const r = run((s) => {
      depeg(s);
      s.hook.pauseUsed = 1n;
      s.hook.cap = 50_000n * U;
    });
    expect(r.proposals).toEqual([]);
    expect(r.skipped.map((x) => x.action)).toEqual(["pauseDeposits", "lowerCap"]);
  });
  it("lowerMaxDebt skipped when max_debt is already at the target", () => {
    const r = run((s) => {
      s.sequencer.round = { ...s.sequencer.round!, answer: 1n };
      s.strategy.maxDebt = 38_000n * U;
    });
    expect(actions(r)).toEqual(["pauseDeposits"]);
  });
  it("proposals are ordered: stop inflow, freeze, unwind, shut down", () => {
    const r = run((s) => {
      price(97_000_000n)(s);
      s.strategy.totalAssets = 30_000n * U;
    });
    expect(actions(r)).toEqual(["pauseDeposits", "lowerCap", "lowerMaxDebt", "deallocate", "shutdownStrategy"]);
  });
});

describe("graceful errors", () => {
  it("a failed read is WARNING READ_FAILED with no proposals", () => {
    const r = run((s) => (s.readError = "HTTP 503"));
    expect(codes(r)).toEqual(["READ_FAILED:WARNING"]);
    expect(r.proposals).toEqual([]);
    expect(r.summary).toMatch(/no guardian action/);
  });
  it("unreadable non-feed inputs are WATCH DATA_UNAVAILABLE and skip only their checks", () => {
    const r = run((s) => {
      s.allocator.minIdleBps = null;
      s.vault.totalIdle = 0n;
      s.errors["allocator.minIdleBps"] = "minIdleBps() reverted";
    });
    expect(codes(r)).toEqual(["DATA_UNAVAILABLE:WATCH"]);
    expect(r.alerts[0]!.message).toMatch(/allocator.minIdleBps/);
  });
  it("markdown lists the tier, alerts, unsigned calldata and the notice", () => {
    const md = sentinelMarkdown(run(price(97_000_000n)));
    expect(md).toMatch(/Sentinel: CRITICAL/);
    expect(md).toMatch(/NOT sent/);
    expect(md).toMatch(/calldata \x600x/);
    expect(md).toContain(SENTINEL_NOTICE);
  });
});

// ------------------------------------------------------------------------------------------------ CRE workflow integration

describe("v2 report integration (what cre workflow simulate --target sepolia-v2-settings returns)", () => {
  const report = (s: V2State) => buildV2Report({ ...v2Cfg, expectShutdown: false }, answerV2(v2Calls(v2Cfg), s), undefined, s.now);
  it("the live 9 Dec state is NORMAL, and the existing 33 checks and verdict are unchanged", () => {
    const r = report(liveV2State());
    expect(r.checks).toHaveLength(34);
    expect(r.severity).toBe("ok");
    expect(r.sentinel!.tier).toBe("NORMAL");
    expect(r.sentinel!.readAtSource).toBe("block");
    expect(r.sentinel!.readAt).toBe(V2_NOW);
    expect(r.sentinel!.metrics.sequencerTestnetBypass).toBe(true);
    expect(r.sentinel!.markdown).toMatch(/NORMAL/);
  });
  it("reads strategy isShutdown and emergencyAdmin in the same single multicall", () => {
    const sels = v2Calls(v2Cfg).filter((c) => c.target.toLowerCase() === STRAT.toLowerCase()).map((c) => c.callData.slice(0, 10));
    expect(sels).toContain(keccak256(toHex("isShutdown()")).slice(0, 10));
    expect(sels).toContain(keccak256(toHex("emergencyAdmin()")).slice(0, 10));
  });
  it("a stale feed past the cutoff: monitor critical and sentinel CRITICAL with a pause proposal", () => {
    const r = report(withV2({ feed: { ageSeconds: 90_001 } }));
    expect(r.severity).toBe("critical");
    expect(r.sentinel!.tier).toBe("CRITICAL");
    // No debt yet: freezing max_debt at 0 stops any allocation while the feed is unverified.
    expect(r.sentinel!.proposals.map((p) => p.id)).toEqual(["pauseDeposits()", "lowerMaxDebt(" + STRAT + ",0)"]);
  });
  it("a reverting strategy read only degrades the sentinel to DATA_UNAVAILABLE", () => {
    const r = report(withV2({ revert: ["strategy.isShutdown"] }));
    expect(r.sentinel!.tier).toBe("WATCH");
    expect(r.sentinel!.alerts[0]!.message).toMatch(/strategy.isShutdown/);
  });
  it("the whole read failing is READ_FAILED, no proposals", () => {
    const r = buildV2Report(v2Cfg, null, "HTTP 503", V2_NOW);
    expect(r.sentinel!.alerts.map((a) => a.code)).toEqual(["READ_FAILED"]);
    expect(r.sentinel!.proposals).toEqual([]);
  });
  it("no sentinel block in the config: no sentinel key", () => {
    const { sentinel: _s, ...cfg } = v2Cfg;
    expect(buildV2Report({ ...(cfg as typeof v2Cfg), expectShutdown: false }, answerV2(v2Calls(v2Cfg), liveV2State()), undefined, V2_NOW).sentinel).toBeUndefined();
  });
  it("every built-in scenario lands on the documented tier", () => {
    const want: Record<string, string> = { "live-9dec": "NORMAL", allocated: "NORMAL", "depeg-watch": "WATCH", "depeg-warning": "WARNING", "depeg-critical": "CRITICAL", "feed-stale": "CRITICAL", "sequencer-down": "CRITICAL", "idle-floor": "WARNING", "strategy-loss": "CRITICAL" };
    expect(Object.keys(SCENARIOS).sort()).toEqual(Object.keys(want).sort());
    for (const [name, sc] of Object.entries(SCENARIOS)) expect([name, report(sc.state()).sentinel!.tier]).toEqual([name, want[name]]);
  });
});

// ------------------------------------------------------------------------------------------------ off-chain runner

describe("sentinel:run CLI", () => {
  const base = new URL(".", import.meta.url).pathname.replace(/\/$/, "");
  const io = () => {
    const o = { out: "", err: "", files: {} as Record<string, string> };
    return {
      o,
      deps: {
        readText: (p: string) => readFileSync(p, "utf8"),
        writeText: (p: string, t: string) => void (o.files[p] = t),
        now: () => V2_NOW * 1000,
        out: (s: string) => void (o.out += s),
        err: (s: string) => void (o.err += s),
      },
    };
  };
  const fakeTransport = (s: V2State) => ({
    evmCall: async (_c: string, _to: string, data: Hex) => {
      const d = decodeFunctionData({ abi: multicall3Abi, data });
      return v2Reply((d.args![0] as readonly { target: Hex; callData: Hex }[]).map((c) => ({ target: c.target, callData: c.callData })), s);
    },
    solanaAccounts: async () => [],
  });

  it("parses flags and rejects bad ones", () => {
    expect(parseSentinelArgs([])).toMatchObject({ mode: "live", scenario: "allocated" });
    expect(() => parseSentinelArgs(["--mode", "mainnet"])).toThrow(/live or fixture/);
    expect(() => parseSentinelArgs(["--mode", "fixture", "--scenario", "nope"])).toThrow(/unknown scenario/);
    expect(() => parseSentinelArgs(["--rpc", "http://insecure"])).toThrow(/https/);
    expect(() => parseSentinelArgs(["--out"])).toThrow(/needs a value/);
    expect(() => parseSentinelArgs(["--broadcast"])).toThrow(/unknown flag/);
  });
  it("bad flag exits 3 with usage", async () => {
    const { o, deps } = io();
    expect(await runSentinelCli(["--broadcast"], deps, base)).toBe(3);
    expect(o.err).toMatch(/unknown flag --broadcast/);
  });
  it("fixture depeg-critical exits 2 and prints a JSON decision report", async () => {
    const { o, deps } = io();
    expect(await runSentinelCli(["--mode", "fixture", "--scenario", "depeg-critical", "--out", "/tmp/x.json"], deps, base)).toBe(2);
    const r = JSON.parse(o.out);
    expect(r).toMatchObject({ schema: "veriyield.sentinel.run/v1", mode: "fixture", scenario: "depeg-critical", requiresHumanSignature: true, broadcast: false });
    expect(r.generatedAt).toBe(new Date(V2_NOW * 1000).toISOString());
    expect(r.sentinel.tier).toBe("CRITICAL");
    expect(r.sentinel.proposals.every((p: { broadcast: boolean; requiresHumanSignature: boolean }) => p.broadcast === false && p.requiresHumanSignature === true)).toBe(true);
    expect(JSON.parse(o.files["/tmp/x.json"]!)).toEqual(r);
  });
  it("live mode over a (fake) RPC with the committed config: NORMAL exits 0", async () => {
    const { o, deps } = io();
    expect(await runSentinelCli([], { ...deps, transport: fakeTransport(shutV2State()) }, base)).toBe(0);
    expect(JSON.parse(o.out)).toMatchObject({ mode: "live-rpc", scenario: null, chain: "ethereum-testnet-sepolia-base-1", sentinel: { tier: "WATCH" }, monitor: { severity: "ok" } });
  });
  it("live mode with the RPC down: WARNING READ_FAILED exits 1, proposes nothing", async () => {
    const { o, deps } = io();
    const down = { evmCall: async (): Promise<Hex> => { throw new Error("HTTP 503"); }, solanaAccounts: async () => [] };
    expect(await runSentinelCli([], { ...deps, transport: down }, base)).toBe(1);
    const r = JSON.parse(o.out);
    expect(r.sentinel.alerts[0].code).toBe("READ_FAILED");
    expect(r.sentinel.proposals).toEqual([]);
  });
  it("--markdown prints markdown", async () => {
    const { o, deps } = io();
    expect(await runSentinelCli(["--mode", "fixture", "--scenario", "idle-floor", "--markdown"], deps, base)).toBe(1);
    expect(o.out).toMatch(/Sentinel: WARNING/);
  });
  it("a config without a sentinel block, or a non-v2 config, exits 3", async () => {
    const { o, deps } = io();
    const noSentinel = JSON.parse(JSON.stringify(sepoliaV2Json));
    delete noSentinel.sepoliaV2.sentinel;
    const reader = (p: string) => (p === "nosentinel.json" ? JSON.stringify(noSentinel) : readFileSync(p, "utf8"));
    expect(await runSentinelCli(["--config", "nosentinel.json"], { ...deps, readText: reader }, base)).toBe(3);
    expect(o.err).toMatch(/no sentinel block/);
    expect(await runSentinelCli(["--config", base + "/config.sepolia.json"], deps, base)).toBe(3);
  });
});
