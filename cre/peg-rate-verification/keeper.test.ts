import { readFileSync as nodeRead } from "node:fs";
import { type Hex, decodeFunctionData, encodeAbiParameters, encodeErrorResult, keccak256, parseAbi, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { configSchema } from "./config";
import sepoliaJson from "./config.sepolia.json";
import sepoliaV2Json from "./config.sepolia-v2.json";
import { fakeChain } from "./fakeChain";
import { V2_NOW, answerV2, liveV2State, shutV2State, v2Cfg, withV2 } from "./fixtures.v2";
import {
  KEEPER_ACTIONS,
  KEEPER_ERRORS,
  REPORTER_SIGNATURES,
  type KeeperPolicy,
  type KeeperSnapshot,
  decodeRevert,
  encodeReporterCall,
  evaluateKeeper,
  executePlan,
  keeperConfigSchema,
  keeperMarkdown,
  planExecution,
  reporterAbi,
  reporterSelector,
  LEGACY_REPORTER_ERRORS,
} from "./keeper";
import { KEEPER_READS, buildKeeperReport, decodeKeeper, keeperCallCount, keeperCalls, keeperTargetV1, keeperTargetV2 } from "./keeperRead";
import { KEEPER_SCENARIOS, parseKeeperArgs, runKeeperCli } from "./keeperCli";
import type { Transport } from "./live";
import { buildV2Report, v2Calls } from "./v2";
import { TIERS, type Tier } from "./sentinel";

const readFileSync = nodeRead as unknown as (p: string, enc: string) => string;
const text = (rel: string) => readFileSync(new URL(rel, import.meta.url).pathname, "utf8");
const reporterSol = text("../../contracts/src/Reporter.sol");
const vaultSol = text("../../contracts/src/testnet/TestnetVault.sol");
const strategySol = text("../../contracts/src/testnet/TestnetDirectAaveStrategy.sol");
const keeperSol = text("../../contracts/src/testnet/TestnetKeeper.sol");
const tradingSol = text("../../contracts/src/VeriYieldBoundedTradingStrategy.sol");
const constantsSol = text("../../contracts/src/libraries/BaseConstants.sol");
const rolesSol = text("../../contracts/src/libraries/VaultRoles.sol");
// OpenZeppelin's ReentrancyGuard lives in a git submodule that the CI unit-test job does not check out, so its error is
// checked against the committed compiled ABI of a contract that inherits it (contracts/abi/GuardianModule.json).
const guardianAbi = JSON.parse(text("../../contracts/abi/GuardianModule.json")) as unknown;
const abiEntries = (Array.isArray(guardianAbi) ? guardianAbi : (guardianAbi as { abi: unknown[] }).abi) as { type: string; name?: string; inputs?: { type: string }[] }[];
const abiErrorSigs = abiEntries.filter((e) => e.type === "error").map((e) => `error ${e.name}(${(e.inputs ?? []).map((i) => i.type).join(",")})`);
const manifestV2 = JSON.parse(text("../../contracts/deployments/base-sepolia.v2.json"));
const manifestV1 = JSON.parse(text("../../contracts/deployments/base-sepolia.json"));

const U = 1_000_000n;
const NOW = 1_800_000_000;
const INTERVAL = 43_200;
const policy: KeeperPolicy = v2Cfg.keeper!;
const REP = v2Cfg.governance!.reporter;
const VAULT = v2Cfg.vault.vault;
const STRAT = v2Cfg.vault.strategy!;

/** Healthy allocated vault, last report 1h ago, all preflights ok, sentinel NORMAL. */
function snap(patch: (s: KeeperSnapshot) => void = () => {}): KeeperSnapshot {
  const s: KeeperSnapshot = {
    label: "v2",
    readAt: NOW,
    readAtSource: "block",
    blockNumber: "100",
    addresses: { reporter: REP, vault: VAULT, strategy: STRAT },
    reporterVault: VAULT,
    lastReport: BigInt(NOW - 3_600),
    lastVaultReport: 0n,
    strategy: { activation: BigInt(NOW - 1_000_000), lastReport: BigInt(NOW - 3_600), currentDebt: 38_000n * U, maxDebt: 40_000n * U },
    estimatedAssets: 38_001n * U,
    strategyIsShutdown: false,
    vaultIsShutdown: false,
    vaultIdle: 12_000n * U,
    vaultCash: 12_000n * U,
    reporterRoles: 32n,
    tendTrigger: { supported: false, error: "tendTrigger() reverted" },
    preflight: { reportStrategy: { ok: true }, reportVaultIdle: { ok: true }, tend: { ok: true } },
    sentinelTier: "NORMAL",
    errors: {},
  };
  patch(s);
  return s;
}
const run = (patch?: (s: KeeperSnapshot) => void, p: KeeperPolicy = policy) => evaluateKeeper(snap(patch), p);
const dueOf = (r: ReturnType<typeof run>, a: string) => r.due.find((d) => d.action === a);
const skipOf = (r: ReturnType<typeof run>, a: string) => r.skipped.find((d) => d.action === a);
const codeOf = (r: ReturnType<typeof run>, a: string) => dueOf(r, a)?.code ?? skipOf(r, a)?.code;
const paced = (agoSeconds: number) => (s: KeeperSnapshot) => (s.lastReport = BigInt(NOW - agoSeconds));
const tendable = (ready = true) => (s: KeeperSnapshot) => (s.tendTrigger = { supported: true, ready });
const tooSoon = (next: bigint) => ({ ok: false as const, revert: decodeRevert(encodeErrorResult({ abi: parseAbi(["error TooSoon(uint256 next)"]), errorName: "TooSoon", args: [next] })) });

function constant(name: string): number {
  const m = new RegExp("constant " + name + " = ([^;]+);").exec(constantsSol);
  if (!m) throw new Error(name + " not in BaseConstants.sol");
  const e = m[1]!.replace(/(\d[\d_]*) (hours|days)/g, (_s, n: string, u: string) => "(" + n + "*" + (u === "hours" ? 3600 : 86_400) + ")").replace(/(?<=\d)_(?=\d)/g, "");
  if (!/^[\d\s+*()]+$/.test(e)) throw new Error("cannot evaluate " + m[1]);
  return Function('"use strict"; return (' + e + ");")() as number;
}

// ------------------------------------------------------------------------------------------------ drift

describe("keeper: Reporter ABI, errors and policy checked against the Solidity and the manifests", () => {
  it("every Reporter signature is the one in Reporter.sol, and selectors are keccak256 of the canonical form", () => {
    for (const a of KEEPER_ACTIONS) {
      const sig = REPORTER_SIGNATURES[a];
      expect(reporterSol).toContain(sig + " external nonReentrant");
      const canonical = sig.replace("function ", "").replace(/ \w+\)/g, ")").replace(/ \w+,/g, ",");
      expect(reporterSelector(a)).toBe(keccak256(toHex(canonical)).slice(0, 10));
    }
    // the selectors cast prints for these signatures
    expect(KEEPER_ACTIONS.map(reporterSelector)).toEqual(["0xd9aba111", "0x9b269662", "0xd6d2dcf9"]);
  });

  it("every decoded custom error exists in its source", () => {
    const src: Record<string, string> = { Reporter: reporterSol, TestnetVault: vaultSol };
    for (const [name, sigs] of Object.entries(KEEPER_ERRORS)) {
      if (name === "ReentrancyGuard") {
        for (const sig of sigs) expect(abiErrorSigs).toContain(sig);
        continue;
      }
      for (const s of sigs) expect(src[name]).toContain(s.replace(/ next\)/, " next)") + ";");
    }
  });

  it("policy constants match BaseConstants, VaultRoles, Reporter._impaired and the v2 manifest", () => {
    expect(policy.reportIntervalSeconds).toBe(constant("REPORT_INTERVAL"));
    expect(policy.reportIntervalSeconds).toBe(INTERVAL);
    expect(policy.reportingManagerRole).toBe(Number(/REPORTING_MANAGER = (\d+);/.exec(rolesSol)![1]));
    expect(reporterSol).toContain("debt > assets && debt - assets > " + policy.impairedDustUnits + ";");
    expect(keeperSol).toContain("debt > live && debt - live > " + policy.impairedDustUnits + ";");
    expect(policy.chainId).toBe(manifestV2.chainId);
    expect(policy.preflight).toBe(true);
    expect(policy.tendBlockedFromTier).toBe("WARNING");
  });

  it("the targets are the deployments in the manifests (v2 and v1)", () => {
    const t2 = keeperTargetV2(v2Cfg);
    expect([t2.reporter, t2.vault, t2.strategy, t2.asset]).toEqual([manifestV2.reporter, manifestV2.vault, manifestV2.strategy, manifestV2.usdc]);
    const t1 = keeperTargetV1(configSchema.parse(JSON.parse(JSON.stringify(sepoliaJson))).sepolia!);
    expect([t1.reporter, t1.vault, t1.strategy, t1.asset]).toEqual([manifestV1.reporter, manifestV1.vault, manifestV1.strategy, manifestV1.usdc]);
    expect(t1.label).toBe("v1");
  });

  it("#133 behavior in the sources: tend returns on a false trigger, TendNotReady is gone, strategies have a tendTrigger, the vault books idle", () => {
    // Reporter.tend: a false tendTrigger returns (no revert); TendNotReady no longer exists in the current source
    expect(reporterSol).not.toContain("TendNotReady");
    expect(reporterSol).toMatch(/\(bool ready,\) = IStrategyControl\(strategy\)\.tendTrigger\(\);\s*if \(!ready\) return;/);
    for (const e of LEGACY_REPORTER_ERRORS) expect(reporterSol).not.toContain(e + ";");
    // TestnetDirectAaveStrategy now has tendTrigger() (false) and an empty tend()
    expect(strategySol).toMatch(/function tendTrigger\(\) external pure returns \(bool, bytes memory\) \{\s*return \(false, ""\);/);
    expect(strategySol).toMatch(/function tend\(\) external pure \{\}/);
    // TestnetVault.process_report(vault) books idle from the token balance; unknown strategies still revert BadAmount
    expect(vaultSol).toMatch(/function process_report\(address strategy_\)[\s\S]*?if \(strategy_ == address\(this\)\) \{[\s\S]*?idle = actual;[\s\S]*?return \(profit, loss\);/);
    expect(vaultSol).toMatch(/if \(sp\.activation == 0\) revert BadAmount\(\);\s*uint256 live = ITestnetStrategy\(strategy_\)\.estimatedAssets\(\);/);
    // the bounded trading strategy has no tend work either
    expect(tradingSol).toMatch(/function tendTrigger\(\) external pure returns \(bool, bytes memory\) \{\s*return \(false, ""\);/);
  });

  it("the pre-#133 TendNotReady error is still decoded (the deployed Reporters are old builds) and says so", () => {
    const d = decodeRevert(("0x" + keccak256(toHex("TendNotReady()")).slice(2, 10)) as Hex);
    expect(d).toMatchObject({ name: "TendNotReady", source: "Reporter (pre-#133)" });
  });

  it("the config schema rejects bad keeper blocks", () => {
    expect(() => keeperConfigSchema.parse({ ...policy, tendBlockedFromTier: "SEVERE" })).toThrow();
    expect(() => keeperConfigSchema.parse({ ...policy, reportIntervalSeconds: 0 })).toThrow();
    expect(() => keeperConfigSchema.parse({ ...policy, impairedDustUnits: -1 })).toThrow();
    const { keeper: _k, ...noKeeper } = (sepoliaV2Json as { sepoliaV2: Record<string, unknown> }).sepoliaV2;
    expect(configSchema.parse({ ...sepoliaV2Json, sepoliaV2: noKeeper }).sepoliaV2!.keeper).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------ calldata

describe("keeper: calldata and unsigned transactions", () => {
  it("encodes each Reporter call so it decodes back to the same function and strategy", () => {
    for (const a of KEEPER_ACTIONS) {
      const data = encodeReporterCall(a, STRAT);
      const d = decodeFunctionData({ abi: reporterAbi, data });
      expect(d.functionName).toBe(a);
      expect(data.slice(0, 10)).toBe(reporterSelector(a));
      if (a === "reportVaultIdle") expect(data).toBe("0x9b269662");
      else expect((d.args as readonly string[])[0]!.toLowerCase()).toBe(STRAT);
    }
    expect(encodeReporterCall("reportStrategy", STRAT)).toBe("0xd9aba111" + encodeAbiParameters([{ type: "address" }], [STRAT as Hex]).slice(2));
  });

  it("a due action carries an unsigned tx to the Reporter: no from, gas, nonce; broadcast false", () => {
    const r = run(paced(INTERVAL));
    const d = dueOf(r, "reportStrategy")!;
    expect(d.tx).toEqual({ chainId: 84532, from: null, to: REP, data: d.calldata, value: "0", gas: null, nonce: null, requiresSignature: true, broadcast: false });
    expect(d.signature).toBe("function reportStrategy(address strategy)");
    expect(d.args).toEqual([STRAT]);
    expect(r.broadcast).toBe(false);
    expect(r.requiresSignature).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ reportStrategy

describe("keeper: reportStrategy follows Reporter._pace and Reporter._impaired exactly", () => {
  it("due exactly at lastReport + REPORT_INTERVAL (block.timestamp < last + interval reverts)", () => {
    const r = run(paced(INTERVAL));
    expect(dueOf(r, "reportStrategy")).toMatchObject({ code: "PACE_ELAPSED", dueSince: NOW, nextDueAfterCall: NOW + INTERVAL, accountingOnly: true, preflight: "ok" });
  });

  it("one second before the pace is TOO_SOON with the exact next-due time", () => {
    const r = run(paced(INTERVAL - 1));
    expect(skipOf(r, "reportStrategy")).toMatchObject({ code: "TOO_SOON", nextDueAt: NOW + 1 });
  });

  it("overdue: dueSince is when the pace elapsed", () => {
    const r = run(paced(INTERVAL + 500));
    expect(dueOf(r, "reportStrategy")).toMatchObject({ code: "PACE_ELAPSED", dueSince: NOW - 500 });
  });

  it("never reported (lastReport 0) is due now", () => {
    const r = run((s) => (s.lastReport = 0n));
    expect(dueOf(r, "reportStrategy")).toMatchObject({ code: "PACE_ELAPSED", dueSince: NOW });
    expect(dueOf(r, "reportStrategy")!.detail).toContain("never reported");
  });

  it("impaired by more than 1 unit reports at once, inside the pace", () => {
    const r = run((s) => (s.estimatedAssets = 38_000n * U - 2n));
    expect(dueOf(r, "reportStrategy")).toMatchObject({ code: "IMPAIRED", dueSince: NOW });
  });

  it("a 1-unit shortfall is dust (not impaired): TOO_SOON", () => {
    expect(codeOf(run((s) => (s.estimatedAssets = 38_000n * U - 1n)), "reportStrategy")).toBe("TOO_SOON");
  });

  it("an unreadable estimatedAssets is not an impairment (Reporter's staticcall falls back the same way)", () => {
    expect(codeOf(run((s) => (s.estimatedAssets = null)), "reportStrategy")).toBe("TOO_SOON");
    expect(codeOf(run((s) => { s.estimatedAssets = null; s.lastReport = BigInt(NOW - INTERVAL); }), "reportStrategy")).toBe("PACE_ELAPSED");
  });

  it("no debt and no assets: NOTHING_TO_BOOK even when the pace allows; assets without debt are due", () => {
    const empty = (s: KeeperSnapshot) => { s.strategy = { ...s.strategy!, currentDebt: 0n }; s.estimatedAssets = 0n; s.lastReport = 0n; };
    expect(skipOf(run(empty), "reportStrategy")).toMatchObject({ code: "NOTHING_TO_BOOK", nextDueAt: null });
    expect(codeOf(run((s) => { empty(s); s.estimatedAssets = 5n; }), "reportStrategy")).toBe("PACE_ELAPSED");
  });

  it("inactive strategy (activation 0): INACTIVE", () => {
    expect(codeOf(run((s) => (s.strategy = { ...s.strategy!, activation: 0n })), "reportStrategy")).toBe("INACTIVE");
  });

  it("reporter without REPORTING_MANAGER: REPORTER_LACKS_ROLE; an unreadable role does not block", () => {
    expect(codeOf(run((s) => { s.reporterRoles = 64n; paced(INTERVAL)(s); }), "reportStrategy")).toBe("REPORTER_LACKS_ROLE");
    expect(codeOf(run((s) => { s.reporterRoles = null; paced(INTERVAL)(s); }), "reportStrategy")).toBe("PACE_ELAPSED");
  });

  it("a due report whose simulation reverts moves to skipped with the decoded error", () => {
    const r = run((s) => { paced(INTERVAL)(s); s.preflight.reportStrategy = tooSoon(BigInt(NOW + 5)); });
    expect(skipOf(r, "reportStrategy")).toMatchObject({ code: "PREFLIGHT_REVERTED" });
    expect(skipOf(r, "reportStrategy")!.detail).toContain("Reporter.TooSoon(" + (NOW + 5) + ")");
    expect(r.due).toHaveLength(0);
  });

  it("without a preflight the report is still due, marked not-run", () => {
    expect(dueOf(run((s) => { paced(INTERVAL)(s); s.preflight.reportStrategy = null; }), "reportStrategy")!.preflight).toBe("not-run");
  });

  it("a shut-down strategy or vault still reports (accounting only)", () => {
    expect(codeOf(run((s) => { paced(INTERVAL)(s); s.strategyIsShutdown = true; }), "reportStrategy")).toBe("PACE_ELAPSED");
    expect(codeOf(run((s) => { paced(INTERVAL)(s); s.vaultIsShutdown = true; }), "reportStrategy")).toBe("PACE_ELAPSED");
  });

  it("unreadable strategy params: DATA_UNAVAILABLE", () => {
    const r = run((s) => { s.strategy = null; s.errors.strategy = "reverted"; });
    expect(skipOf(r, "reportStrategy")).toMatchObject({ code: "DATA_UNAVAILABLE" });
    expect(skipOf(r, "tend")).toMatchObject({ code: "DATA_UNAVAILABLE" });
    expect(codeOf(run((s) => (s.lastReport = null)), "reportStrategy")).toBe("DATA_UNAVAILABLE");
  });
});

// ------------------------------------------------------------------------------------------------ reportVaultIdle

describe("keeper: reportVaultIdle", () => {
  const cash = (extra: bigint) => (s: KeeperSnapshot) => (s.vaultCash = s.vaultIdle! + extra);
  it("due when the pace allows and asset above booked idle exists", () => {
    expect(dueOf(run(cash(1n)), "reportVaultIdle")).toMatchObject({ code: "IDLE_UNBOOKED", dueSince: NOW, accountingOnly: true });
  });
  it("pace boundary on lastVaultReport", () => {
    expect(codeOf(run((s) => { cash(1n)(s); s.lastVaultReport = BigInt(NOW - INTERVAL); }), "reportVaultIdle")).toBe("IDLE_UNBOOKED");
    expect(skipOf(run((s) => { cash(1n)(s); s.lastVaultReport = BigInt(NOW - INTERVAL + 1); }), "reportVaultIdle")).toMatchObject({ code: "TOO_SOON", nextDueAt: NOW + 1 });
  });
  it("cash equal to booked idle: NOTHING_TO_BOOK", () => {
    expect(codeOf(run(), "reportVaultIdle")).toBe("NOTHING_TO_BOOK");
  });
  it("#133: cash BELOW booked idle is due too (books a loss), accounting only, allowed at every tier", () => {
    const r = run((s) => { s.vaultCash = s.vaultIdle! - 1n; s.sentinelTier = "CRITICAL"; });
    expect(dueOf(r, "reportVaultIdle")).toMatchObject({ code: "IDLE_SHORTFALL", accountingOnly: true });
    expect(dueOf(r, "reportVaultIdle")!.detail).toContain("books a loss");
  });
  it("#133: a simulation that does not revert lets reportVaultIdle through (supported now)", () => {
    const r = run((s) => { cash(1n)(s); s.preflight.reportVaultIdle = { ok: true }; });
    expect(dueOf(r, "reportVaultIdle")).toMatchObject({ code: "IDLE_UNBOOKED", preflight: "ok" });
  });
  it("a vault deployed before #133 rejects the vault self-report: PREFLIGHT_REVERTED with BadAmount and the reason", () => {
    const r = run((s) => { cash(1n)(s); s.preflight.reportVaultIdle = { ok: false, revert: decodeRevert("0x" + keccak256(toHex("BadAmount()")).slice(2, 10) as Hex) }; });
    expect(skipOf(r, "reportVaultIdle")!.code).toBe("PREFLIGHT_REVERTED");
    expect(skipOf(r, "reportVaultIdle")!.detail).toContain("TestnetVault.BadAmount()");
    expect(skipOf(r, "reportVaultIdle")!.detail).toContain("deployed before #133");
  });
  it("unreadable cash or idle, or lastVaultReport: DATA_UNAVAILABLE", () => {
    expect(codeOf(run((s) => (s.vaultCash = null)), "reportVaultIdle")).toBe("DATA_UNAVAILABLE");
    expect(codeOf(run((s) => (s.lastVaultReport = null)), "reportVaultIdle")).toBe("DATA_UNAVAILABLE");
  });
  it("reporter without the role: REPORTER_LACKS_ROLE", () => {
    expect(codeOf(run((s) => { cash(1n)(s); s.reporterRoles = 0n; }), "reportVaultIdle")).toBe("REPORTER_LACKS_ROLE");
  });
});

// ------------------------------------------------------------------------------------------------ tend

describe("keeper: tend (moves funds) needs tendTrigger, no shutdown and a calm sentinel", () => {
  it("no tendTrigger on the strategy: TEND_UNSUPPORTED", () => expect(codeOf(run(), "tend")).toBe("TEND_UNSUPPORTED"));
  it("tendTrigger false: TEND_NOT_READY, even when the simulation succeeds (Reporter.tend returns, so it proves no work)", () => {
    const r = run((s) => { tendable(false)(s); s.preflight.tend = { ok: true }; });
    expect(skipOf(r, "tend")).toMatchObject({ code: "TEND_NOT_READY" });
    expect(skipOf(r, "tend")!.detail).toContain("return without calling tend");
    expect(skipOf(r, "tend")!.detail).toContain("not a revert");
    expect(skipOf(r, "tend")!.preflight).toContain("proves no work");
    expect(r.due.some((d) => d.action === "tend")).toBe(false);
  });
  it("a successful tend simulation alone never makes tend due: the gate is tendTrigger", () => {
    // no tendTrigger (pre-#133 strategy) or false trigger, simulation ok: never due
    expect(codeOf(run((s) => { s.preflight.tend = { ok: true }; }), "tend")).toBe("TEND_UNSUPPORTED");
    expect(codeOf(run((s) => { tendable(false)(s); s.preflight.tend = { ok: true }; }), "tend")).toBe("TEND_NOT_READY");
    expect(codeOf(run((s) => { tendable(true)(s); s.preflight.tend = { ok: true }; }), "tend")).toBe("TEND_TRIGGER");
  });
  it("a Reporter deployed before #133 reverts TendNotReady on a ready=false preflight: still skipped as TEND_NOT_READY by the gate", () => {
    const r = run((s) => { tendable(false)(s); s.preflight.tend = { ok: false, revert: decodeRevert(("0x" + keccak256(toHex("TendNotReady()")).slice(2, 10)) as Hex) }; });
    expect(codeOf(r, "tend")).toBe("TEND_NOT_READY");
    expect(skipOf(r, "tend")!.preflight).toContain("Reporter (pre-#133).TendNotReady()");
  });
  it("tendTrigger true: due, not paced, not accounting-only", () => {
    expect(dueOf(run(tendable()), "tend")).toMatchObject({ code: "TEND_TRIGGER", nextDueAfterCall: null, accountingOnly: false, calldata: encodeReporterCall("tend", STRAT) });
  });
  it("strategy or vault shut down: no tend", () => {
    expect(codeOf(run((s) => { tendable()(s); s.strategyIsShutdown = true; }), "tend")).toBe("STRATEGY_SHUTDOWN");
    expect(codeOf(run((s) => { tendable()(s); s.vaultIsShutdown = true; }), "tend")).toBe("VAULT_SHUTDOWN");
  });
  it("inactive strategy: INACTIVE", () => expect(codeOf(run((s) => { tendable()(s); s.strategy = { ...s.strategy!, activation: 0n }; }), "tend")).toBe("INACTIVE"));
  it("unknown tendTrigger: DATA_UNAVAILABLE", () => expect(codeOf(run((s) => (s.tendTrigger = null)), "tend")).toBe("DATA_UNAVAILABLE"));
  it("a reverting tend simulation is skipped", () => {
    const r = run((s) => { tendable()(s); s.preflight.tend = { ok: false, revert: decodeRevert("0x") }; });
    expect(skipOf(r, "tend")).toMatchObject({ code: "PREFLIGHT_REVERTED" });
  });
});

// ------------------------------------------------------------------------------------------------ sentinel

describe("keeper: Agent 1 sentinel interaction", () => {
  const expected: Record<Tier, string> = { NORMAL: "TEND_TRIGGER", WATCH: "TEND_TRIGGER", WARNING: "SENTINEL_HOLD", CRITICAL: "SENTINEL_HOLD" };
  for (const tier of TIERS) {
    it("tier " + tier + ": reports stay proposed (accounting only), tend is " + expected[tier], () => {
      const r = run((s) => { tendable()(s); paced(INTERVAL)(s); s.vaultCash = s.vaultIdle! + 1n; s.sentinelTier = tier; });
      expect(codeOf(r, "reportStrategy")).toBe("PACE_ELAPSED");
      expect(codeOf(r, "reportVaultIdle")).toBe("IDLE_UNBOOKED");
      expect(codeOf(r, "tend")).toBe(expected[tier]);
      expect(r.sentinelTier).toBe(tier);
    });
  }
  it("at CRITICAL an impaired strategy still books its loss at once, and says why", () => {
    const r = run((s) => { s.estimatedAssets = 37_000n * U; s.sentinelTier = "CRITICAL"; });
    expect(dueOf(r, "reportStrategy")!.code).toBe("IMPAIRED");
    expect(dueOf(r, "reportStrategy")!.detail).toContain("allowed at sentinel CRITICAL");
  });
  it("no sentinel (v1): no gating", () => expect(codeOf(run((s) => { tendable()(s); s.sentinelTier = null; }), "tend")).toBe("TEND_TRIGGER"));
  it("tendBlockedFromTier is honoured (CRITICAL only)", () => {
    expect(codeOf(run((s) => { tendable()(s); s.sentinelTier = "WARNING"; }, { ...policy, tendBlockedFromTier: "CRITICAL" }), "tend")).toBe("TEND_TRIGGER");
  });
});

// ------------------------------------------------------------------------------------------------ whole-read cases, determinism

describe("keeper: read failures, miswiring, determinism, markdown", () => {
  it("a failed read: every action READ_FAILED, nothing due", () => {
    const r = run((s) => (s.readError = "rpc down"));
    expect(r.due).toEqual([]);
    expect(r.skipped.map((k) => k.code)).toEqual(["READ_FAILED", "READ_FAILED", "READ_FAILED"]);
    expect(r.summary).toBe("keeper v2: read failed, nothing due");
  });
  it("Reporter.VAULT() is another vault: REPORTER_MISWIRED for all", () => {
    const r = run((s) => { s.reporterVault = "0x0000000000000000000000000000000000000001"; paced(INTERVAL)(s); });
    expect(r.skipped.map((k) => k.code)).toEqual(["REPORTER_MISWIRED", "REPORTER_MISWIRED", "REPORTER_MISWIRED"]);
  });
  it("is deterministic and does not mutate its input", () => {
    const s = snap((x) => { paced(INTERVAL)(x); tendable()(x); });
    const copy = structuredClone(s);
    expect(evaluateKeeper(s, policy)).toEqual(evaluateKeeper(s, policy));
    expect(s).toEqual(copy);
  });
  it("lists actions in Reporter order and summarises them", () => {
    const r = run((s) => { paced(INTERVAL)(s); tendable()(s); s.vaultCash = s.vaultIdle! + 1n; });
    expect(r.due.map((d) => d.action)).toEqual(["reportStrategy", "reportVaultIdle", "tend"]);
    expect(r.summary).toBe("keeper v2: 3 due (reportStrategy, reportVaultIdle, tend), 0 skipped ()");
  });
  it("markdown shows due calldata, skipped reasons and the notice", () => {
    const md = keeperMarkdown(run(paced(INTERVAL)));
    expect(md).toContain("| reportStrategy | PACE_ELAPSED");
    expect(md).toContain(encodeReporterCall("reportStrategy", STRAT));
    expect(md).toContain("| tend | TEND_UNSUPPORTED");
    expect(md).toContain("UNSIGNED");
  });
});

describe("keeper: decodeRevert", () => {
  it("decodes Reporter, TestnetVault, OpenZeppelin, Error(string), empty and unknown reverts", () => {
    expect(decodeRevert(tooSoon(7n).revert.data).text).toBe("Reporter.TooSoon(7)");
    expect(decodeRevert(encodeErrorResult({ abi: parseAbi(["error NotAllowed()"]), errorName: "NotAllowed" })).text).toBe("TestnetVault.NotAllowed()");
    expect(decodeRevert(encodeErrorResult({ abi: parseAbi(["error ReentrancyGuardReentrantCall()"]), errorName: "ReentrancyGuardReentrantCall" })).source).toBe("ReentrancyGuard");
    expect(decodeRevert(encodeErrorResult({ abi: parseAbi(["error Error(string)"]), errorName: "Error", args: ["nope"] })).text).toBe("Error(nope)");
    expect(decodeRevert("0x").name).toBe("EmptyRevert");
    expect(decodeRevert("0xdeadbeef").name).toBe("UnknownError");
  });
});

describe("keeper: execution interface (dry run only)", () => {
  it("collects due txs across targets into one dry-run plan with a validity window", () => {
    const a = run(paced(INTERVAL));
    const b = { ...run((s) => { s.label = "v1"; tendable()(s); }), readAt: NOW - 10 };
    const plan = planExecution([a, b], 900);
    expect(plan).toMatchObject({ dryRun: true, broadcast: false, validUntil: NOW - 10 + 900 });
    expect(plan.txs.map((t) => t.action + "@" + t.label)).toEqual(["reportStrategy@v2", "tend@v1"]);
    expect(plan.txs.every((t) => t.broadcast === false && t.from === null)).toBe(true);
  });
  it("executePlan never signs: without a signer it returns the txs; with one it refuses", async () => {
    const plan = planExecution([run(paced(INTERVAL))]);
    await expect(executePlan(plan)).resolves.toMatchObject({ submitted: 0, dryRun: true });
    let called = false;
    const signer = { address: "0x0000000000000000000000000000000000000002", submit: async () => { called = true; return { hash: "0x" as Hex }; } };
    await expect(executePlan(plan, signer)).rejects.toThrow("not implemented");
    expect(called).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------ the read (keeperRead.ts) against the ABI-driven v2 fake

describe("keeper read: layout and decoding against the ABI-driven v2 fake", () => {
  const t = keeperTargetV2(v2Cfg);
  it("13 reads, then the three simulations last in the order tend, reportVaultIdle, reportStrategy", () => {
    const calls = keeperCalls(t, policy);
    expect(calls).toHaveLength(16);
    expect(keeperCallCount({ preflight: false })).toBe(KEEPER_READS);
    expect(keeperCalls(t, { preflight: false })).toHaveLength(13);
    expect(calls.slice(13).map((c) => [c.target, c.callData.slice(0, 10)])).toEqual([
      [REP, reporterSelector("tend")],
      [REP, reporterSelector("reportVaultIdle")],
      [REP, reporterSelector("reportStrategy")],
    ]);
  });
  it("the live 9 Dec state decodes to the snapshot the engine expects", () => {
    const calls = keeperCalls(t, policy);
    const s = decodeKeeper(t, policy, answerV2(calls, liveV2State()), undefined, 0, "NORMAL");
    expect(s.reporterVault!.toLowerCase()).toBe(VAULT);
    expect(s).toMatchObject({ readAt: V2_NOW, readAtSource: "block", blockNumber: "69505230", lastReport: 0n, lastVaultReport: 0n, estimatedAssets: 0n, vaultIdle: 60n * U, vaultCash: 60n * U, reporterRoles: 32n, strategyIsShutdown: false, vaultIsShutdown: false });
    expect(s.tendTrigger).toMatchObject({ supported: false });
    expect(s.preflight.reportStrategy).toEqual({ ok: true });
    expect(s.preflight.reportVaultIdle).toMatchObject({ ok: false, revert: { name: "BadAmount", source: "TestnetVault" } });
    expect(s.preflight.tend).toMatchObject({ ok: false, revert: { name: "EmptyRevert" } });
  });
  it("the same state as built by #133: tendTrigger readable and false, reportVaultIdle and tend simulations do not revert (tend returns)", () => {
    const calls = keeperCalls(t, policy);
    const s = decodeKeeper(t, policy, answerV2(calls, withV2({ post133: true, strategy: { tendReady: false } }, liveV2State())), undefined, 0, "NORMAL");
    expect(s.tendTrigger).toEqual({ supported: true, ready: false });
    expect(s.preflight.reportVaultIdle).toEqual({ ok: true });
    expect(s.preflight.tend).toEqual({ ok: true });
    const r = evaluateKeeper(s, policy);
    expect(skipOf(r, "tend")).toMatchObject({ code: "TEND_NOT_READY" });
    expect(r.due).toEqual([]);
  });
  it("a Reporter from before #133 returns TendNotReady() for a not-ready strategy; the fixture keeps that behavior", () => {
    const s = decodeKeeper(t, policy, answerV2(keeperCalls(t, policy), withV2({ strategy: { tendReady: false } }, liveV2State())), undefined, 0, "NORMAL");
    expect(s.preflight.tend).toMatchObject({ ok: false, revert: { name: "TendNotReady", source: "Reporter (pre-#133)" } });
  });
  it("the fake's TooSoon carries the exact next time, and the engine agrees with it", () => {
    const st = withV2({ strategy: { currentDebt: 5n * U, totalAssets: 5n * U }, reporter: { lastReportAgoSeconds: 100 } }, liveV2State());
    const s = decodeKeeper(t, policy, answerV2(keeperCalls(t, policy), st), undefined, 0, "NORMAL");
    expect(s.preflight.reportStrategy).toMatchObject({ ok: false, revert: { name: "TooSoon", args: [String(V2_NOW - 100 + INTERVAL)] } });
    expect(skipOf(evaluateKeeper(s, policy), "reportStrategy")).toMatchObject({ code: "TOO_SOON", nextDueAt: V2_NOW - 100 + INTERVAL });
  });
  it("block time falls back to the clock when getCurrentBlockTimestamp fails; field errors are recorded", () => {
    const st = withV2({ revert: ["multicall.getCurrentBlockTimestamp", "reporter.lastVaultReport"] }, liveV2State());
    const s = decodeKeeper(t, policy, answerV2(keeperCalls(t, policy), st), undefined, 123, null);
    expect(s).toMatchObject({ readAt: 123, readAtSource: "clock", lastVaultReport: null });
    expect(s.errors.lastVaultReport).toContain("reverted");
  });
  it("a whole-read failure or a wrong result count becomes readError", () => {
    expect(decodeKeeper(t, policy, null, "rpc down", 5, null).readError).toBe("rpc down");
    expect(decodeKeeper(t, policy, [], undefined, 5, null).readError).toContain("expected 16");
  });
  it("buildKeeperReport attaches markdown; buildV2Report itself never adds a keeper (checks untouched)", () => {
    const r = buildKeeperReport(t, policy, answerV2(keeperCalls(t, policy), liveV2State()), undefined, 0, "NORMAL");
    expect(r.markdown).toContain("Agent 2 keeper (v2)");
    const v2 = buildV2Report({ ...v2Cfg, expectShutdown: false }, answerV2(v2Calls(v2Cfg), liveV2State()), undefined, V2_NOW);
    expect(v2.keeper).toBeUndefined();
    expect(v2.summary).toBe("PASS: 31/31 checks passed (+2 informational: v2-timelock-min-delay, v2-temp-signers)");
  });
});

// ------------------------------------------------------------------------------------------------ CLI

type Io = { out: string[]; err: string[]; files: Record<string, string> };
function deps(extra: Partial<Parameters<typeof runKeeperCli>[1]> = {}) {
  const io: Io = { out: [], err: [], files: {} };
  return {
    io,
    d: {
      readText: (p: string) => readFileSync(p, "utf8"),
      writeText: (p: string, t: string) => { io.files[p] = t; },
      out: (s: string) => io.out.push(s),
      err: (s: string) => io.err.push(s),
      now: () => NOW * 1000,
      ...extra,
    },
  };
}
const BASE = new URL(".", import.meta.url).pathname.replace(/\/$/, "");

describe("keeper:run CLI", () => {
  it("refuses every signing / sending flag and bad input with exit 3", async () => {
    for (const argv of [["--execute"], ["--broadcast=1"], ["--send"], ["--private-key", "x"], ["--mode", "x"], ["--target", "v3"], ["--mode", "fixture", "--target", "v1"], ["--mode", "fixture", "--scenario", "nope"], ["--rpc", "http://x"], ["--out"], ["--what"]]) {
      const { io, d } = deps();
      expect(await runKeeperCli(argv, d, BASE)).toBe(3);
      expect(io.err.join("")).toContain("keeper:run:");
    }
    expect(() => parseKeeperArgs(["--broadcast"])).toThrow("dry-run only");
  });

  it("--help prints usage; --dry-run is accepted", async () => {
    const { io, d } = deps();
    expect(await runKeeperCli(["--help"], d, BASE)).toBe(0);
    expect(io.out.join("")).toContain("Refused: --execute");
    expect(parseKeeperArgs(["--dry-run", "--mode", "fixture"]).target).toBe("v2");
  });

  const expected: Record<string, string> = {
    "live-9dec": "keeper v2: nothing due, 3 skipped (reportStrategy NOTHING_TO_BOOK, reportVaultIdle NOTHING_TO_BOOK, tend TEND_UNSUPPORTED)",
    "report-due": "keeper v2: 1 due (reportStrategy), 2 skipped (reportVaultIdle NOTHING_TO_BOOK, tend TEND_UNSUPPORTED)",
    "too-soon": "keeper v2: nothing due, 3 skipped (reportStrategy TOO_SOON, reportVaultIdle NOTHING_TO_BOOK, tend TEND_UNSUPPORTED)",
    impaired: "keeper v2: 1 due (reportStrategy), 2 skipped (reportVaultIdle NOTHING_TO_BOOK, tend TEND_UNSUPPORTED)",
    "depeg-critical": "keeper v2: 1 due (reportStrategy), 2 skipped (reportVaultIdle NOTHING_TO_BOOK, tend TEND_UNSUPPORTED)",
    "tend-ready": "keeper v2: 1 due (tend), 2 skipped (reportStrategy TOO_SOON, reportVaultIdle NOTHING_TO_BOOK)",
    "post133-live": "keeper v2: nothing due, 3 skipped (reportStrategy TOO_SOON, reportVaultIdle NOTHING_TO_BOOK, tend TEND_NOT_READY)",
    "post133-idle-unbooked": "keeper v2: 1 due (reportVaultIdle), 2 skipped (reportStrategy TOO_SOON, tend TEND_NOT_READY)",
    "post133-idle-shortfall": "keeper v2: 1 due (reportVaultIdle), 2 skipped (reportStrategy TOO_SOON, tend TEND_NOT_READY)",
    "tend-held": "keeper v2: nothing due, 3 skipped (reportStrategy TOO_SOON, reportVaultIdle NOTHING_TO_BOOK, tend SENTINEL_HOLD)",
    "strategy-shutdown": "keeper v2: 1 due (reportStrategy), 2 skipped (reportVaultIdle NOTHING_TO_BOOK, tend STRATEGY_SHUTDOWN)",
    "vault-idle-unbooked": "keeper v2: nothing due, 3 skipped (reportStrategy TOO_SOON, reportVaultIdle PREFLIGHT_REVERTED, tend TEND_UNSUPPORTED)",
    inactive: "keeper v2: nothing due, 3 skipped (reportStrategy INACTIVE, reportVaultIdle NOTHING_TO_BOOK, tend INACTIVE)",
    "reporter-no-role": "keeper v2: nothing due, 3 skipped (reportStrategy REPORTER_LACKS_ROLE, reportVaultIdle NOTHING_TO_BOOK, tend TEND_UNSUPPORTED)",
    "rpc-down": "keeper v2: read failed, nothing due",
  };
  it("covers every scenario", () => expect(Object.keys(KEEPER_SCENARIOS).sort()).toEqual(Object.keys(expected).sort()));
  for (const [name, summary] of Object.entries(expected)) {
    it("fixture " + name, async () => {
      const { io, d } = deps();
      expect(await runKeeperCli(["--mode", "fixture", "--scenario", name], d, BASE)).toBe(0);
      const rep = JSON.parse(io.out.join(""));
      expect(rep).toMatchObject({ schema: "veriyield.keeper.run/v1", mode: "fixture", scenario: name, dryRun: true, broadcast: false });
      expect(rep.targets[0].keeper.summary).toBe(summary);
      expect(rep.plan.txs).toHaveLength(rep.targets[0].keeper.due.length);
      for (const tx of rep.plan.txs) expect(tx).toMatchObject({ broadcast: false, requiresSignature: true, from: null, chainId: 84532 });
    });
  }
  it("impaired at sentinel CRITICAL still proposes the report", async () => {
    const { io, d } = deps();
    await runKeeperCli(["--mode", "fixture", "--scenario", "impaired"], d, BASE);
    const t = JSON.parse(io.out.join("")).targets[0];
    expect(t.sentinelTier).toBe("CRITICAL");
    expect(t.keeper.due[0]).toMatchObject({ action: "reportStrategy", code: "IMPAIRED" });
  });

  it("--out writes the JSON; a write failure is exit 3; --markdown prints markdown", async () => {
    const a = deps();
    expect(await runKeeperCli(["--mode", "fixture", "--out", "/x/report.json"], a.d, BASE)).toBe(0);
    expect(JSON.parse(a.io.files["/x/report.json"]!).schema).toBe("veriyield.keeper.run/v1");
    const b = deps({ writeText: () => { throw new Error("read-only fs"); } });
    expect(await runKeeperCli(["--mode", "fixture", "--out", "/x"], b.d, BASE)).toBe(3);
    expect(b.io.err.join("")).toContain("read-only fs");
    const c = deps();
    await runKeeperCli(["--mode", "fixture", "--markdown"], c.d, BASE);
    expect(c.io.out.join("")).toContain("## VeriYield keeper dry run\n\n1 keeper call(s) due across v2");
  });

  it("a config without a keeper block, or not a v2 profile, is exit 3", async () => {
    const { keeper: _k, ...noKeeper } = (sepoliaV2Json as { sepoliaV2: Record<string, unknown> }).sepoliaV2;
    const files: Record<string, string> = { "nokeeper.json": JSON.stringify({ ...sepoliaV2Json, sepoliaV2: noKeeper }), "v1.json": JSON.stringify(sepoliaJson) };
    for (const f of Object.keys(files)) {
      const { io, d } = deps({ readText: (p: string) => files[p] ?? readFileSync(p, "utf8") });
      expect(await runKeeperCli(["--target", "v2", "--config", f], d, BASE)).toBe(3);
      expect(io.err.join("")).toMatch(/no keeper block|not a sepoliaV2/);
    }
  });

  it("live mode: v2 through a fake chain, v1 read failure is reported (READ_FAILED) without failing the run", async () => {
    const f = fakeChain({ now: NOW, v2: shutV2State(NOW) });
    const v1Vault = (sepoliaJson as { sepolia: { vault: { vault: string } } }).sepolia.vault.vault.toLowerCase();
    const transport: Transport = {
      async evmCall(chain, to, data, block) {
        // the v1 keeper read is the only multicall that names the v1 vault
        if (data.toLowerCase().includes(v1Vault.slice(2))) throw new Error("v1 rpc timeout");
        return f.evm(chain, to, data, block);
      },
      solanaAccounts: f.transport.solanaAccounts,
    };
    const { io, d } = deps({ transport });
    expect(await runKeeperCli([], d, BASE)).toBe(0);
    const rep = JSON.parse(io.out.join(""));
    expect(rep.mode).toBe("live-rpc");
    expect(rep.targets.map((t: { label: string }) => t.label)).toEqual(["v2", "v1"]);
    expect(rep.targets[0].monitor.severity).toBe("ok");
    expect(rep.targets[0].keeper.summary).toContain("nothing due");
    expect(rep.targets[1].keeper.skipped.map((k: { code: string }) => k.code)).toEqual(["READ_FAILED", "READ_FAILED", "READ_FAILED"]);
    expect(rep.targets[1].keeper.skipped[0].detail).toContain("v1 rpc timeout");
    expect(rep.targets[1].sentinelTier).toBeNull();
  });
});
