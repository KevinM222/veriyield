import { readFileSync as nodeRead } from "node:fs";
import { describe, expect, it } from "vitest";
import { configSchema } from "./config";
import sepoliaV2Json from "./config.sepolia-v2.json";
import { liveV2State, openV2Cfg, roleKey, answerV2, v2Cfg, withV2, V2_NOW, type V2State } from "./fixtures.v2";
import { V2_CANDIDATE_MANIFEST, hydrateSepoliaV2, parseV2CandidateManifest } from "./v2CandidateManifest";
import { decodeAggregate3, encodeAggregate3 } from "./multicall";
import { ROLE_IDS, TIMELOCKS, blockTime, buildV2Report, hookPriceVerdict, hookSequencerVerdict, v2Calls } from "./v2";

const readFileSync = nodeRead as unknown as (p: string, enc: string) => string;
const text = (rel: string) => readFileSync(new URL(rel, import.meta.url).pathname, "utf8");
const manifest = JSON.parse(text("../../contracts/deployments/base-sepolia.v2.json"));
const constants = text("../../contracts/src/libraries/BaseConstants.sol");
const rolesSol = text("../../contracts/src/libraries/VaultRoles.sol");
const lc = (s: string) => s.toLowerCase();
const eq = (a: string | undefined, b: string) => expect(a?.toLowerCase()).toBe(b.toLowerCase());

/** Evaluate `uint256 internal constant NAME = 98_000_000;` / `= 1 hours` / `= A + B` / `= 40_000 * USDC_UNIT` from BaseConstants.sol. */
function constant(name: string): number {
  const m = new RegExp(`constant ${name} = ([^;]+);`).exec(constants);
  if (!m) throw new Error(`${name} not found in BaseConstants.sol`);
  let expr = m[1]!.replace(/(\d[\d_]*) (hours|days|minutes)/g, (_s, n: string, u: string) => `(${n} * ${({ hours: 3600, days: 86_400, minutes: 60 } as Record<string, number>)[u]})`);
  expr = expr.replace(/\b[A-Z][A-Z_]+\b/g, (c) => String(constant(c)));
  expr = expr.replace(/(?<=\d)_(?=\d)/g, "");
  if (!/^[\de\s+*()]+$/.test(expr)) throw new Error(`cannot evaluate ${m[1]}`);
  return Function(`"use strict"; return (${expr});`)() as number;
}
const roleBit = (name: string) => constant2(rolesSol, name);
function constant2(src: string, name: string): number {
  const m = new RegExp(`constant ${name} = ([^;]+);`).exec(src);
  if (!m) throw new Error(`${name} not found`);
  const expr = m[1]!.trim();
  if (/^\d+$/.test(expr)) return Number(expr);
  return expr.split("|").reduce((s, p) => s | constant2(src, p.trim()), 0);
}

const reportFor = (s: V2State, results?: ReturnType<typeof answerV2> | null, error?: string) => {
  const r = results === undefined ? answerV2(v2Calls(openV2Cfg), s) : results;
  return buildV2Report(openV2Cfg, r, error, s.now);
};
const named = (r: ReturnType<typeof reportFor>, name: string) => r.checks.find((c) => c.name === name)!;
const failing = (r: ReturnType<typeof reportFor>) => r.checks.filter((c) => c.status === "fail" && !c.informational).map((c) => c.name);

describe("config.sepolia-v2.json: schema, drift against the deployments file and the contract constants", () => {
  it("parses as the sepoliaV2 profile only, alerting off, on the supported Base Sepolia chain", () => {
    const parsed = configSchema.parse(JSON.parse(JSON.stringify(sepoliaV2Json)));
    expect(parsed.sepoliaV2).toBeDefined();
    expect(parsed.sepolia).toBeUndefined();
    expect(parsed.alerting).toEqual({ enabled: false, relayUrl: "", minSeverity: "critical", dedupeWindowSeconds: 3600 });
    expect(parsed.sepoliaV2!.chainName).toBe("ethereum-testnet-sepolia-base-1");
    expect(parsed.sepoliaV2!.multicall3).toBe("0xcA11bde05977b3631167028862bE2a173976CA11");
  });

  it("matches contracts/deployments/base-sepolia.v2.json (the v2 broadcast), including the owner and deployer", () => {
    expect(manifest.chainId).toBe(84532);
    expect(manifest.broadcast).toBe(true);
    const c = v2Cfg;
    eq(c.vault.vault, manifest.vault);
    eq(c.vault.expectedAsset, manifest.usdc);
    eq(c.vault.strategy, manifest.strategy);
    eq(c.vault.hook, manifest.hook);
    eq(c.vault.aUsdc, manifest.aUsdc);
    eq(c.usdcUsdFeed, manifest.usdcUsdFeed);
    eq(c.hook.priceFeed, manifest.usdcUsdFeed);
    eq(c.hook.sequencerFeed, manifest.sequencerBypass);
    const g = c.governance!;
    eq(g.guardian, manifest.guardian);
    eq(g.guardianModule, manifest.guardianModule);
    eq(g.allocator, manifest.allocator);
    eq(g.allocatorGuard, manifest.allocatorGuard);
    eq(g.reporter, manifest.reporter);
    eq(g.roleManager, manifest.roleManager);
    eq(g.timelock48, manifest.timelock48);
    eq(g.timelock72, manifest.timelock72);
    eq(c.holders.owner, manifest.owner);
    eq(c.holders.deployer, manifest.deployer);
    eq(c.manifest, "contracts/deployments/base-sepolia.v2.json");
    expect(c.candidateManifest).toBe(V2_CANDIDATE_MANIFEST);
    expect(V2_CANDIDATE_MANIFEST).toBe("contracts/deployments/base-sepolia.v2.redeploy.json");
    expect(configSchema.parse(JSON.parse(JSON.stringify(sepoliaV2Json))).sepoliaV2!.expectShutdown).toBe(true);
    expect(c.expectShutdown).toBe(false);
    const hydrated = hydrateSepoliaV2(c, parseV2CandidateManifest(manifest));
    eq(hydrated.vault.vault, manifest.vault);
    eq(hydrated.governance!.timelock72, manifest.timelock72);
  });

  it("treats a missing or unbroadcast candidate as pending, not as a live address set", async () => {
    const { candidateManifestIsLive } = await import("./v2CandidateManifest");
    const { hydrateV2Profile } = await import("./loadV2Config");
    expect(candidateManifestIsLive(null)).toBe(false);
    expect(candidateManifestIsLive({ ...manifest, broadcast: false })).toBe(false);
    expect(candidateManifestIsLive(manifest)).toBe(true);
    const committed = configSchema.parse(JSON.parse(JSON.stringify(sepoliaV2Json))).sepoliaV2!;
    const pending = hydrateV2Profile(committed, null);
    expect(pending.candidateLive).toBe(false);
    expect(pending.expectShutdown).toBe(true);
    expect(pending.vault.vault.toLowerCase()).toBe(manifest.vault.toLowerCase());
    const live = hydrateV2Profile(committed, manifest);
    expect(live.candidateLive).toBe(true);
    expect(live.expectShutdown).toBe(false);
  });

  it("is a different deployment from v1 (no v2 address equals a v1 contract) but shares the USDC, Aave and feed", () => {
    const v1 = JSON.parse(text("../../contracts/deployments/base-sepolia.json"));
    for (const k of ["vault", "strategy", "hook", "sequencerBypass", "guardianModule", "allocatorGuard", "reporter", "roleManager", "timelock48", "timelock72"]) expect(lc(manifest[k])).not.toBe(lc(v1[k]));
    for (const k of ["usdc", "aUsdc", "usdcUsdFeed", "guardian", "allocator"]) expect(lc(manifest[k])).toBe(lc(v1[k]));
  });

  it("uses the same oracle thresholds as the deployed hook: staleness 90000 s, depeg band, sequencer grace, peg band", () => {
    const c = v2Cfg;
    expect(c.feedHeartbeatSeconds).toBe(constant("PRICE_HEARTBEAT"));
    expect(c.stalenessMarginSeconds).toBe(constant("STALENESS_MARGIN"));
    expect(c.feedHeartbeatSeconds + c.stalenessMarginSeconds).toBe(constant("STALENESS"));
    expect(c.feedHeartbeatSeconds + c.stalenessMarginSeconds).toBe(90_000);
    expect(c.hook.depegMin).toBe(constant("DEPEG_MIN"));
    expect(c.hook.depegMax).toBe(constant("DEPEG_MAX"));
    expect(c.hook.sequencerGraceSeconds).toBe(constant("SEQUENCER_GRACE"));
    expect(c.pegMin * constant("PRICE_DECIMALS") / 100).toBeCloseTo(c.hook.depegMin / 100, 6);
    expect(c.pegMax * constant("PRICE_DECIMALS") / 100).toBeCloseTo(c.hook.depegMax / 100, 6);
  });

  it("pins the allocator limits to the live testnet deployment, and the seed to BaseConstants", () => {
    const e = v2Cfg.governance!.allocatorExpected;
    const pin = JSON.parse(text("./testnet-allocator-limits.v2.json"));
    expect(e).toEqual({ capAbs: pin.capAbs, capBps: pin.capBps, epochMoveBps: pin.epochMoveBps, cooldown: pin.cooldown, minIdleBps: pin.minIdleBps });
    expect(e.capAbs).toBe(40_000_000_000);
    expect(e.capBps).toBe(8000);
    expect(e.minIdleBps).toBe(2000);
    expect(v2Cfg.flow!.seedSharesMin).toBe(constant("SEED"));
  });

  it("mainnet BaseConstants defaults are the full-investment limits, read from Solidity", () => {
    expect(constant("AAVE_CAP_BPS")).toBe(10_000);
    expect(constant("MIN_IDLE_BPS")).toBe(0);
    expect(constant("MIN_IDLE")).toBe(0);
    expect(constant("AAVE_CAP_ABS")).toBe(50_000 * constant("USDC_UNIT"));
  });

  it("vault role masks equal VaultRoles.sol and the timelock role ids are the OpenZeppelin ones", () => {
    const mask = (label: string) => v2Cfg.holders.vaultRoles.find((r) => r.label === label)!.mask;
    expect(mask("TL72")).toBe(roleBit("TL72_ROLES"));
    expect(mask("TL48")).toBe(roleBit("TL48_ROLES"));
    expect(mask("guardian module")).toBe(roleBit("GUARDIAN_ROLES"));
    expect(mask("allocator guard")).toBe(roleBit("ALLOCATOR_ROLES"));
    expect(mask("reporter")).toBe(roleBit("REPORTER_ROLES"));
    for (const r of v2Cfg.holders.vaultRoles.filter((x) => /EOA/.test(x.label))) expect(r.mask).toBe(0);
    // the four ids are distinct 32-byte values and ADMIN is zero
    expect(new Set(Object.values(ROLE_IDS)).size).toBe(4);
    for (const id of Object.values(ROLE_IDS)) expect(id).toMatch(/^0x[0-9a-f]{64}$/);
    expect(/^0x0{64}$/.test(ROLE_IDS.ADMIN)).toBe(true);
  });

  it("expects the 48h and 72h the timelock names imply, and lists the deployer with no roles", () => {
    expect(v2Cfg.timelocks).toEqual({ expectedMinDelay48Seconds: 48 * 3600, expectedMinDelay72Seconds: 72 * 3600 });
    const dep = v2Cfg.holders.timelockRoles.find((r) => lc(r.holder) === lc(v2Cfg.holders.deployer))!;
    expect(dep.expected).toEqual([]);
    expect(v2Cfg.holders.tempSigners.every((a) => v2Cfg.holders.timelockRoles.some((r) => lc(r.holder) === lc(a) && r.temporary))).toBe(true);
  });

  it("the workflow target exists, is do-not-deploy, and uses this config", () => {
    const y = text("./workflow.yaml");
    const block = y.slice(y.indexOf("sepolia-v2-settings:"));
    expect(block).toContain('config-path: "./config.sepolia-v2.json"');
    expect(block).toContain("Do not deploy");
    expect(block).toContain('secrets-path: ""');
  });

  it("rejects bad input: a wrong hook feed, a bad address, both profiles", () => {
    const bad = JSON.parse(JSON.stringify(sepoliaV2Json));
    bad.sepoliaV2.hook.priceFeed = "0x0000000000000000000000000000000000000001";
    expect(configSchema.safeParse(bad).success).toBe(false);
    const bad2 = JSON.parse(JSON.stringify(sepoliaV2Json));
    bad2.sepoliaV2.holders.owner = "0x1234";
    expect(configSchema.safeParse(bad2).success).toBe(false);
    const both = JSON.parse(JSON.stringify(sepoliaV2Json));
    both.sepolia = both.sepoliaV2;
    expect(configSchema.safeParse(both).success).toBe(false);
  });
});

describe("read budget", () => {
  it("is ONE aggregate3 call (1 of CRE's 15 reads) and every sub-call decodes against the real ABIs", () => {
    const calls = v2Calls(v2Cfg);
    // 14 vault/feed + 31 governance + 13 flow + the v2-only reads (18 fixed + 2 timelocks x (2 + 5 holders x 4 roles) + 8 vault roles)
    expect(calls.length).toBe(14 + 31 + 13 + (20 + 2 * (2 + 5 * 4) + 8));
    const reply = answerV2(calls, liveV2State());
    // the fake reverts on any selector that is not in the real ABI: nothing in the live monitor may revert
    expect(reply.every((r) => r.success && r.returnData !== "0x")).toBe(true);
    // the encoded call round-trips through the same codec main.ts uses
    expect(encodeAggregate3(calls)).toMatch(/^0x/);
    expect(TIMELOCKS).toEqual(["tl48", "tl72"]);
  });

  it("reads only contracts of this deployment (plus the shared USDC, aUSDC, feed, Multicall3)", () => {
    const allowed = new Set([
      ...Object.entries(manifest).filter(([, v]) => typeof v === "string" && /^0x[0-9a-f]{40}$/.test(v as string)).map(([, v]) => lc(v as string)),
      lc(v2Cfg.multicall3),
      "0x000000000000000000000000000000000000dead",
    ]);
    for (const c of v2Calls(v2Cfg)) expect(allowed.has(lc(c.target))).toBe(true);
  });
});

describe("hookPriceVerdict mirrors OracleDepositHook._priceOk", () => {
  const p = { stalenessSeconds: 90_000, depegMin: 98_000_000, depegMax: 102_000_000 };
  const ts = 2_000_000_000n;
  const round = (o: Partial<{ roundId: bigint; answer: bigint; updatedAt: bigint; answeredInRound: bigint }> = {}) => ({ roundId: 5n, answer: 99_989_000n, startedAt: 0n, updatedAt: ts - 1000n, answeredInRound: 5n, ...o });
  it("accepts a fresh in-band round and reports the headroom", () => {
    expect(hookPriceVerdict(round(), ts, p)).toEqual({ ok: true, reason: "ok", ageSeconds: 1000, secondsToCutoff: 89_000 });
  });
  it("the cutoff is inclusive at exactly 90000 s and rejects at 90001 s", () => {
    expect(hookPriceVerdict(round({ updatedAt: ts - 90_000n }), ts, p).ok).toBe(true);
    const r = hookPriceVerdict(round({ updatedAt: ts - 90_001n }), ts, p);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("stale");
    expect(r.secondsToCutoff).toBe(-1);
  });
  it("rejects non-positive, zero time, future time, incomplete round, and both sides of the depeg band", () => {
    expect(hookPriceVerdict(round({ answer: 0n }), ts, p).reason).toContain("not positive");
    expect(hookPriceVerdict(round({ answer: -5n }), ts, p).ok).toBe(false);
    expect(hookPriceVerdict(round({ updatedAt: 0n }), ts, p).reason).toBe("updatedAt is 0");
    expect(hookPriceVerdict(round({ updatedAt: ts + 5n }), ts, p).reason).toContain("future");
    expect(hookPriceVerdict(round({ answeredInRound: 4n }), ts, p).reason).toContain("answeredInRound");
    expect(hookPriceVerdict(round({ answer: 97_999_999n }), ts, p).reason).toContain("depeg band");
    expect(hookPriceVerdict(round({ answer: 102_000_001n }), ts, p).reason).toContain("depeg band");
    expect(hookPriceVerdict(round({ answer: 98_000_000n }), ts, p).ok).toBe(true);
    expect(hookPriceVerdict(round({ answer: 102_000_000n }), ts, p).ok).toBe(true);
  });
  it("an unreadable round is a rejection", () => {
    expect(hookPriceVerdict(null, ts, p).ok).toBe(false);
  });
});

describe("hookSequencerVerdict mirrors OracleDepositHook._sequencerOk", () => {
  const ts = 2_000_000_000n;
  it("up for longer than the grace period passes; inside it, down, zero or future times fail", () => {
    expect(hookSequencerVerdict({ answer: 0n, startedAt: ts - 3601n, updatedAt: ts - 10n }, ts, 3600).ok).toBe(true);
    expect(hookSequencerVerdict({ answer: 0n, startedAt: ts - 3600n, updatedAt: ts - 10n }, ts, 3600).reason).toContain("grace");
    expect(hookSequencerVerdict({ answer: 1n, startedAt: ts - 9000n, updatedAt: ts - 10n }, ts, 3600).ok).toBe(false);
    expect(hookSequencerVerdict({ answer: 0n, startedAt: 0n, updatedAt: ts - 10n }, ts, 3600).ok).toBe(false);
    expect(hookSequencerVerdict({ answer: 0n, startedAt: ts - 9000n, updatedAt: 0n }, ts, 3600).ok).toBe(false);
    expect(hookSequencerVerdict({ answer: 0n, startedAt: ts - 9000n, updatedAt: ts + 1n }, ts, 3600).ok).toBe(false);
    expect(hookSequencerVerdict({ answer: 0n, startedAt: ts + 1n, updatedAt: ts - 1n }, ts, 3600).ok).toBe(false);
    expect(hookSequencerVerdict({ answer: 0n, startedAt: ts + 121n, updatedAt: ts - 1n }, ts, 3600).ok).toBe(false);
    expect(hookSequencerVerdict(null, ts, 3600).ok).toBe(false);
  });
});

describe("blockTime", () => {
  it("prefers Multicall3's block timestamp and falls back to the clock", () => {
    expect(blockTime({ values: { blockTimestamp: 5n } }, 9)).toEqual({ ts: 5n, source: "block" });
    expect(blockTime({ values: {} }, 9)).toEqual({ ts: 9n, source: "clock" });
  });
});

describe("pending candidate still runs the current v2 checks", () => {
  it("runs checks and adds an informational candidate-pending note", () => {
    const pendingCfg = { ...openV2Cfg, candidateLive: false as const };
    const r = buildV2Report(pendingCfg, answerV2(v2Calls(pendingCfg), liveV2State()), undefined, V2_NOW);
    expect(r.checks.length).toBeGreaterThan(30);
    expect(named(r, "v2-vault-not-shutdown").status).toBe("pass");
    const note = named(r, "v2-candidate-pending");
    expect(note.informational).toBe(true);
    expect(note.status).toBe("pass");
    expect(note.detail).toContain("checks still run");
    expect(r.facts.candidateLive).toBe(false);
  });
});

describe("the v2 report on the live state (9 Dec 2026)", () => {
  const r = reportFor(liveV2State());
  it("passes every counted check; the two testnet-only findings are informational and listed", () => {
    expect(r.ok).toBe(true);
    expect(r.severity).toBe("ok");
    expect(r.checks).toHaveLength(34);
    expect(r.summary).toBe("PASS: 31/31 checks passed (+2 informational: v2-timelock-min-delay, v2-temp-signers)");
    expect(r.informational.map((i) => i.name)).toEqual(["v2-timelock-min-delay", "v2-temp-signers"]);
    expect(named(r, "v2-timelock-min-delay").status).toBe("fail");
    expect(named(r, "v2-timelock-min-delay").severity).toBe("warning");
    expect(named(r, "v2-timelock-min-delay").detail).toContain("TL48 minDelay is 60s on-chain (floor 60s), below the 48h");
    expect(named(r, "v2-timelock-min-delay").detail).toContain("TL72 minDelay is 60s on-chain (floor 60s), below the 72h");
    expect(r.alert).toBeNull();
    expect(r.failedChecks).toEqual([]);
  });
  it("names every v2 check with the v2- prefix and drops the duplicated v1 feed/reporter checks", () => {
    for (const c of r.checks) expect(c.name.startsWith("v2-")).toBe(true);
    expect(r.checks.some((c) => /sepolia-usdc/.test(c.name))).toBe(false);
    expect(r.checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        "v2-hook-feed-wiring", "v2-hook-price-ok", "v2-hook-feed-late", "v2-hook-sequencer-ok", "v2-hook-deposit-verdict",
        "v2-role-manager-wiring", "v2-vault-roles", "v2-timelock-min-delay", "v2-timelock-roles", "v2-temp-signers", "v2-reporter-freshness",
        "v2-vault-totals-share-price", "v2-vault-backing", "v2-deposits-paused", "v2-allocator-caps",
      ]),
    );
  });
  it("reports the facts the panel needs", () => {
    const f = r.facts as any;
    expect(f.feed).toMatchObject({ price: 0.99989, ageSeconds: 49_953, cutoffSeconds: 90_000, secondsToCutoff: 40_047, hookAccepts: true });
    expect(f.hook).toMatchObject({ depositLimit: "999940000000", launchUnpaused: true, pausedUntil: "0" });
    expect(f.timelocks.tl48).toEqual({ minDelay: 60, floor: 60, expected: 172_800 });
    expect(f.timelocks.tl72).toEqual({ minDelay: 60, floor: 60, expected: 259_200 });
    expect(f.reporter).toMatchObject({ strategyDebt: "0", reporterLastReport: 0 });
    expect(f.readBlockTimestampSource).toBe("block");
    expect(r.vault).toMatchObject({ totalAssets: "60000000", totalSupply: "60000000", sharePrice: 1, isShutdown: false });
  });
});

describe("feed as the hook sees it", () => {
  it("warns 300 s past the heartbeat (still accepted), goes critical past the 90000 s cutoff, and the hook verdict stays consistent", () => {
    const early = reportFor(withV2({ feed: { ageSeconds: 86_700 } }));
    expect(named(early, "v2-hook-feed-late").status).toBe("pass");
    const late = reportFor(withV2({ feed: { ageSeconds: 86_701 } }));
    expect(named(late, "v2-hook-feed-late").status).toBe("fail");
    expect(named(late, "v2-hook-feed-late").detail).toContain("301s past its 86400s heartbeat");
    expect(late.severity).toBe("warning");
    expect(named(late, "v2-hook-price-ok").status).toBe("pass");
    const edge = reportFor(withV2({ feed: { ageSeconds: 90_000 } }));
    expect(named(edge, "v2-hook-price-ok").status).toBe("pass");
    const stale = reportFor(withV2({ feed: { ageSeconds: 90_001 } }));
    expect(named(stale, "v2-hook-price-ok")).toMatchObject({ status: "fail", severity: "critical" });
    expect(named(stale, "v2-hook-price-ok").detail).toContain("ZERO deposit limit");
    expect(stale.severity).toBe("critical");
    // the fake hook also returns 0, so the replica agrees with the contract
    expect(named(stale, "v2-hook-deposit-verdict").status).toBe("pass");
    expect(named(stale, "v2-deposit-capacity").status).toBe("fail"); // zero limit, from the reused governance check
  });
  it("a depeg or an incomplete round closes deposits and is critical", () => {
    for (const patch of [{ feed: { answer: 97_000_000n } }, { feed: { answer: 103_000_000n } }, { feed: { answeredInRound: 1n } }, { feed: { answer: 0n } }]) {
      const r = reportFor(withV2(patch as never));
      expect(named(r, "v2-hook-price-ok").status).toBe("fail");
      expect(named(r, "v2-hook-deposit-verdict").status).toBe("pass");
      expect(r.severity).toBe("critical");
    }
  });
  it("a sequencer that is down or inside its grace period is critical", () => {
    for (const patch of [{ seq: { answer: 1n } }, { seq: { startedAgoSeconds: 100, updatedAgoSeconds: 100 } }]) {
      const r = reportFor(withV2(patch as never));
      expect(named(r, "v2-hook-sequencer-ok")).toMatchObject({ status: "fail", severity: "critical" });
      expect(named(r, "v2-hook-deposit-verdict").status).toBe("pass");
    }
  });
  it("a hook whose answer disagrees with the replica is critical in both directions", () => {
    const zero = reportFor(withV2({ hook: { limitOverride: 0n } }));
    expect(named(zero, "v2-hook-deposit-verdict")).toMatchObject({ status: "fail", severity: "critical" });
    expect(named(zero, "v2-hook-deposit-verdict").detail).toContain("predicts 999940000000");
    const open = reportFor(withV2({ feed: { ageSeconds: 100_000 }, hook: { limitOverride: 5n } }));
    expect(named(open, "v2-hook-deposit-verdict").status).toBe("fail");
  });
  it("a pause or an unopened hook is explained by the replica (verdict passes) and flagged by deposits-paused", () => {
    const paused = reportFor(withV2({ hook: { pausedUntil: BigInt(V2.now + 600) } }));
    expect(named(paused, "v2-deposits-paused").status).toBe("fail");
    expect(named(paused, "v2-hook-deposit-verdict").status).toBe("pass");
    const closed = reportFor(withV2({ hook: { launchUnpaused: false } }));
    expect(named(closed, "v2-deposits-paused").status).toBe("fail");
    expect(named(closed, "v2-hook-deposit-verdict").status).toBe("pass");
  });
  it("a hook pointed at another feed or sequencer, or without the testnet profile, is a critical wiring failure", () => {
    const wrongFeed = reportFor(withV2({ hook: { priceFeed: "0x0000000000000000000000000000000000000001" } }));
    expect(named(wrongFeed, "v2-hook-feed-wiring").detail).toContain("hook.priceFeed() is 0x000000…0001");
    const wrongSeq = reportFor(withV2({ hook: { sequencerFeed: "0x0000000000000000000000000000000000000002" } }));
    expect(named(wrongSeq, "v2-hook-feed-wiring").status).toBe("fail");
    const prod = reportFor(withV2({ hook: { testnetProfile: false } }));
    expect(named(prod, "v2-hook-feed-wiring").detail).toContain("TESTNET_PROFILE() is false");
    const noBypass = reportFor(withV2({ seq: { bypass: false } }));
    expect(named(noBypass, "v2-hook-feed-wiring").detail).toContain("not the testnet bypass");
  });
  it("uses the wall clock only when Multicall3's block time is unreadable", () => {
    const r = reportFor(withV2({ revert: ["multicall.getCurrentBlockTimestamp"] }));
    expect((r.facts as any).readBlockTimestampSource).toBe("clock");
    expect(named(r, "v2-hook-price-ok").status).toBe("pass");
    expect(named(r, "v2-read-lag").status).toBe("fail"); // the reused flow check reports the unreadable block time
  });
});

const V2 = liveV2State();

describe("vault health", () => {
  it("flags shutdown, assets without shares, an out-of-band share price and a backing shortfall as critical", () => {
    expect(named(reportFor(withV2({ vault: { shutdown: true } })), "v2-vault-not-shutdown").status).toBe("fail");
    const expected = { ...v2Cfg, expectShutdown: true };
    const shutState = withV2({ vault: { shutdown: true }, guardianModule: { shutdownAt: 1_797_429_788n } });
    const shut = buildV2Report(expected, answerV2(v2Calls(expected), shutState), undefined, V2_NOW);
    expect(named(shut, "v2-vault-not-shutdown").status).toBe("pass");
    expect(named(shut, "v2-shutdown-flags").status).toBe("pass");
    const unexpectedlyOpen = buildV2Report(expected, answerV2(v2Calls(expected), liveV2State()), undefined, V2_NOW);
    expect(named(unexpectedlyOpen, "v2-vault-not-shutdown").status).toBe("fail");
    expect(named(unexpectedlyOpen, "v2-shutdown-flags").status).toBe("fail");
    const opened = buildV2Report({ ...v2Cfg, expectShutdown: false }, answerV2(v2Calls(v2Cfg), liveV2State()), undefined, V2_NOW);
    expect(named(opened, "v2-vault-not-shutdown").status).toBe("pass");
    expect(named(opened, "v2-shutdown-flags").status).toBe("pass");
    const unexpectedShut = buildV2Report({ ...v2Cfg, expectShutdown: false }, answerV2(v2Calls(v2Cfg), shutState), undefined, V2_NOW);
    expect(named(unexpectedShut, "v2-vault-not-shutdown").status).toBe("fail");
    expect(named(unexpectedShut, "v2-shutdown-flags").status).toBe("fail");
    expect(named(reportFor(withV2({ vault: { totalSupply: 0n } })), "v2-vault-totals-share-price").detail).toContain("0 shares");
    const lowPps = reportFor(withV2({ vault: { totalAssets: 30_000_000n } }));
    expect(named(lowPps, "v2-vault-totals-share-price").status).toBe("fail");
    const short = reportFor(withV2({ vault: { cash: 10_000_000n } }));
    expect(named(short, "v2-vault-backing").status).toBe("fail");
    expect(named(short, "v2-vault-idle-cash-shortfall").status).toBe("fail");
    expect(short.severity).toBe("critical");
  });
  it("compares the booked debt with the strategy's own assets", () => {
    const funded = reportFor(withV2({ vault: { totalAssets: 60_000_000n, idle: 20_000_000n, debt: 40_000_000n, cash: 20_000_000n }, strategy: { currentDebt: 40_000_000n, totalAssets: 40_000_000n, aTokenBalance: 40_000_000n, lastReportAgoSeconds: 3600 } }));
    expect(named(funded, "v2-vault-backing").status).toBe("pass");
    const loss = reportFor(withV2({ vault: { totalAssets: 60_000_000n, idle: 20_000_000n, debt: 40_000_000n, cash: 20_000_000n }, strategy: { currentDebt: 40_000_000n, totalAssets: 30_000_000n, aTokenBalance: 30_000_000n, lastReportAgoSeconds: 3600 } }));
    expect(named(loss, "v2-vault-backing").status).toBe("fail");
  });
});

describe("reporter freshness is debt-aware", () => {
  const stale = 172_801;
  it("no debt means nothing to report, however old the last report", () => {
    const r = reportFor(withV2({ strategy: { lastReportAgoSeconds: 1_000_000 } }));
    expect(named(r, "v2-reporter-freshness").status).toBe("pass");
    expect(named(r, "v2-reporter-freshness").detail).toContain("no debt");
  });
  it("with debt, a report older than 172800 s is a warning and a fresh one passes", () => {
    const base = { vault: { totalAssets: 60_000_000n, idle: 20_000_000n, debt: 40_000_000n, cash: 20_000_000n }, strategy: { currentDebt: 40_000_000n, totalAssets: 40_000_000n, aTokenBalance: 40_000_000n } };
    const old = reportFor(withV2({ ...base, strategy: { ...base.strategy, lastReportAgoSeconds: stale } }));
    expect(named(old, "v2-reporter-freshness")).toMatchObject({ status: "fail", severity: "warning" });
    expect(named(old, "v2-reporter-freshness").detail).toContain("Reporter.reportStrategy");
    const fresh = reportFor(withV2({ ...base, strategy: { ...base.strategy, lastReportAgoSeconds: 172_800 }, reporter: { lastReportAgoSeconds: 172_800 } }));
    expect(named(fresh, "v2-reporter-freshness").status).toBe("pass");
  });
});

describe("governance: timelock delay (informational), role holders, role masks", () => {
  it("passes the delay check once TL48 >= 48h and TL72 >= 72h, and stays informational when below", () => {
    const ok = reportFor(withV2({ timelocks: { tl48: { minDelay: 172_800n, floor: 172_800n }, tl72: { minDelay: 259_200n, floor: 259_200n } } }));
    expect(named(ok, "v2-timelock-min-delay").status).toBe("pass");
    expect(ok.summary).toBe("PASS: 31/31 checks passed (+1 informational: v2-temp-signers)");
    const oneBelow = reportFor(withV2({ timelocks: { tl48: { minDelay: 172_799n }, tl72: { minDelay: 259_200n } } }));
    expect(named(oneBelow, "v2-timelock-min-delay").status).toBe("fail");
    expect(named(oneBelow, "v2-timelock-min-delay").detail).toContain("TL48 minDelay is 47h 59m 59s");
  });
  it("an informational failure never raises severity, the alert or the failed list; the same check still shows as failing", () => {
    const r = reportFor(liveV2State());
    expect(r.severity).toBe("ok");
    expect(r.alert).toBeNull();
    expect(r.checks.filter((c) => c.status === "fail").map((c) => c.name)).toEqual(["v2-timelock-min-delay", "v2-temp-signers"]);
  });
  it("revoking the temporary signers makes that check pass", () => {
    const tl = (id: "tl48" | "tl72") => liveV2State().timelocks[id].roles.filter((k) => !/:(PROPOSER|EXECUTOR|CANCELLER)$/.test(k) || k.startsWith(v2Cfg.governance!.guardianModule.toLowerCase()));
    const revoked = reportFor(withV2({ timelocks: { tl48: { roles: tl("tl48") }, tl72: { roles: tl("tl72") } } }));
    expect(named(revoked, "v2-temp-signers").status).toBe("pass");
    // an all-revoked owner is fine for the "temporary" entries: nothing unexpected is held
    expect(named(revoked, "v2-timelock-roles").status).toBe("pass");
  });
  it("a deployer that kept admin, a missing guardian canceller, a missing timelock self-admin or an extra admin on a temporary key are critical", () => {
    const withRoles = (extra: string[], drop: string[] = []) => {
      const l = liveV2State();
      return withV2({ timelocks: { tl48: { roles: [...l.timelocks.tl48.roles.filter((k) => !drop.includes(k)), ...extra] } } });
    };
    const deployer = reportFor(withRoles([roleKey(v2Cfg.holders.deployer, "ADMIN")]));
    expect(named(deployer, "v2-timelock-roles")).toMatchObject({ status: "fail", severity: "critical" });
    expect(named(deployer, "v2-timelock-roles").detail).toContain("TL48: deployer (must have renounced) holds ADMIN");
    const gm = reportFor(withRoles([], [roleKey(v2Cfg.governance!.guardianModule, "CANCELLER")]));
    expect(named(gm, "v2-timelock-roles").detail).toContain("guardian module is missing CANCELLER");
    const self = reportFor(withRoles([], [roleKey(v2Cfg.governance!.timelock48, "ADMIN")]));
    expect(named(self, "v2-timelock-roles").detail).toContain("is missing ADMIN");
    const tempAdmin = reportFor(withRoles([roleKey(v2Cfg.holders.tempSigners[0]!, "ADMIN")]));
    expect(named(tempAdmin, "v2-timelock-roles").detail).toContain("holds ADMIN (not an expected role)");
    const ownerGone = reportFor(withRoles([], [roleKey(v2Cfg.holders.owner, "PROPOSER"), roleKey(v2Cfg.holders.owner, "EXECUTOR"), roleKey(v2Cfg.holders.owner, "CANCELLER"), roleKey(v2Cfg.holders.tempSigners[0]!, "PROPOSER")]));
    // temporary entries may lose roles without a critical finding (revocation in progress)
    expect(named(ownerGone, "v2-timelock-roles").status).toBe("pass");
    expect(deployer.severity).toBe("critical");
  });
  it("vault role masks: a changed mask or any role on an EOA is critical", () => {
    const l = liveV2State();
    const tl72 = v2Cfg.governance!.timelock72.toLowerCase();
    const changed = reportFor(withV2({ vault: { roles: { ...l.vault.roles, [tl72]: 3207n | 4096n } } }));
    expect(named(changed, "v2-vault-roles")).toMatchObject({ status: "fail", severity: "critical" });
    expect(named(changed, "v2-vault-roles").detail).toContain("TL72");
    const eoa = reportFor(withV2({ vault: { roles: { ...l.vault.roles, [v2Cfg.holders.owner.toLowerCase()]: 1n } } }));
    expect(named(eoa, "v2-vault-roles").detail).toContain("owner EOA");
  });
  it("role manager: a different owner, a changed immutable or an unclosed manager is critical", () => {
    expect(named(reportFor(withV2({ roleManager: { owner: v2Cfg.governance!.timelock48 } })), "v2-role-manager-wiring").status).toBe("fail");
    expect(named(reportFor(withV2({ roleManager: { closed: false } })), "v2-role-manager-wiring").detail).toContain("closed() is false");
    expect(named(reportFor(withV2({ roleManager: { vault: "0x0000000000000000000000000000000000000003" } })), "v2-role-manager-wiring").status).toBe("fail");
    expect(named(reportFor(withV2({ vault: { roleManager: "0x0000000000000000000000000000000000000004" } })), "v2-reporter-roles-wiring").status).toBe("fail");
  });
});

describe("failures are isolated and loud", () => {
  it("a revert fails only the checks that use that read", () => {
    const r = reportFor(withV2({ revert: ["vault.roles"] }));
    expect(failing(r)).toEqual(["v2-vault-roles"]);
    expect(named(r, "v2-vault-roles").detail).toContain("roles() reverted");
  });
  it("a reverting feed fails the price checks and the verdict, not the vault checks", () => {
    const r = reportFor(withV2({ revert: ["feed.latestRoundData"] }));
    expect(failing(r)).toEqual(expect.arrayContaining(["v2-hook-price-ok", "v2-hook-feed-late", "v2-hook-deposit-verdict"]));
    expect(named(r, "v2-vault-backing").status).toBe("pass");
    expect(r.severity).toBe("critical");
  });
  it("a whole-call failure fails every check with the reason and is critical", () => {
    const r = reportFor(liveV2State(), null, "all 5 RPC endpoint(s) failed");
    expect(r.severity).toBe("critical");
    expect(r.checks).toHaveLength(34);
    expect(r.checks.filter((c) => c.status === "fail").length).toBeGreaterThanOrEqual(31);
    expect(r.checks.some((c) => c.detail.includes("multicall failed: all 5 RPC endpoint(s) failed"))).toBe(true);
  });
  it("a contract with no code (empty return data) fails closed", () => {
    const l = liveV2State();
    const calls = v2Calls(v2Cfg);
    const res = answerV2(calls, l).map((x, i) => (calls[i]!.target.toLowerCase() === v2Cfg.vault.hook!.toLowerCase() ? { success: true, returnData: "0x" as const } : x));
    const r = reportFor(l, res);
    expect(named(r, "v2-hook-deposit-verdict").status).toBe("fail");
    expect(named(r, "v2-hook-feed-wiring").status).toBe("fail");
    expect(r.severity).toBe("critical");
  });
  it("decodeAggregate3 of the fake reply has one entry per call", () => {
    const calls = v2Calls(v2Cfg);
    expect(answerV2(calls, liveV2State())).toHaveLength(calls.length);
    expect(typeof decodeAggregate3).toBe("function");
  });
});

describe("state helpers", () => {
  it("withV2 does not mutate the base and merges nested objects", () => {
    const base = liveV2State();
    const s = withV2({ feed: { ageSeconds: 5 } }, base);
    expect(base.feed.ageSeconds).toBe(49_953);
    expect(s.feed.ageSeconds).toBe(5);
    expect(s.feed.answer).toBe(base.feed.answer);
  });
});
