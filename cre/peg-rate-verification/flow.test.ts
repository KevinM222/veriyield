import { describe, expect, it } from "vitest";
import { encodeFunctionResult, parseAbi } from "viem";
import { aggregate3Reply, FIXTURE_NOW as NOW, FLOW_LIVE, FLOW_POST_DEPOSIT, flowResults, sepoliaCfg as cfg } from "./fixtures.sepolia";
import { decodeFlow, FLOW_KEYS, flowCalls, flowChecks, ONE_SHARE, withdrawLiquidityTolerance, WITHDRAW_LIQUIDITY_DUST_BPS, WITHDRAW_LIQUIDITY_MIN_DUST_UNITS } from "./flow";
import { decodeAggregate3, encodeAggregate3, type CallResult } from "./multicall";
import { configSchema } from "./config";
import sepoliaJson from "./config.sepolia.json";

const enc = (sig: string, v: unknown): CallResult => {
  const abi = parseAbi([`function ${sig}`] as never) as readonly { name: string }[];
  return { success: true, returnData: encodeFunctionResult({ abi, functionName: abi[0]!.name, result: v } as never) };
};
const u = (name: string, v: bigint) => enc(`${name}() view returns (uint256)`, v);
const bal = (v: bigint) => enc("balanceOf(address) view returns (uint256)", v);
const run = (over: Record<string, CallResult> = {}, base: typeof FLOW_LIVE = FLOW_LIVE, now = NOW, c = cfg) => {
  const checks = flowChecks(c, decodeFlow(flowResults(over, base)), now);
  return Object.fromEntries(checks.map((x) => [x.name, x]));
};
const failing = (r: ReturnType<typeof run>) => Object.values(r).filter((c) => c.status === "fail").map((c) => c.name);
const withFlow = (patch: Record<string, number>) => {
  const j = JSON.parse(JSON.stringify(sepoliaJson));
  Object.assign(j.sepolia.flow, patch);
  return configSchema.parse(j).sepolia!;
};

describe("flowCalls", () => {
  it("batches 13 reads into one aggregate3 call against the manifest addresses", () => {
    const calls = flowCalls(cfg);
    expect(calls).toHaveLength(FLOW_KEYS.length);
    expect(calls).toHaveLength(13);
    expect(encodeAggregate3(calls).startsWith("0x82ad56cb")).toBe(true);
    const targets = new Set(calls.map((c) => c.target.toLowerCase()));
    for (const a of [cfg.vault.vault, cfg.vault.expectedAsset, cfg.vault.strategy!, cfg.multicall3]) expect(targets.has(a.toLowerCase())).toBe(true);
    expect(targets.size).toBe(4);
  });
  it("reads the aToken's USDC balance (Aave liquidity) and the dead address's shares", () => {
    const calls = flowCalls(cfg);
    const liq = calls[FLOW_KEYS.indexOf("aaveLiquidity")]!;
    expect(liq.target.toLowerCase()).toBe(cfg.vault.expectedAsset.toLowerCase());
    expect(liq.callData.toLowerCase()).toContain(cfg.vault.aUsdc!.slice(2).toLowerCase());
    const dead = calls[FLOW_KEYS.indexOf("deadShares")]!;
    expect(dead.callData.toLowerCase()).toContain("dead");
  });
  it("probes one whole share at 6 decimals", () => {
    expect(ONE_SHARE).toBe(1_000_000n);
  });
  it("is empty when flow (or strategy/aUSDC) is not configured", () => {
    expect(flowCalls({ ...cfg, flow: undefined })).toEqual([]);
    expect(flowChecks({ ...cfg, flow: undefined }, decodeFlow(null, "x"), NOW)).toEqual([]);
    expect(flowCalls({ ...cfg, vault: { ...cfg.vault, aUsdc: undefined } })).toEqual([]);
  });
});

describe("live state passes every flow check", () => {
  it("round-trips through aggregate3 and passes all 6", () => {
    const data = aggregate3Reply(flowResults());
    const checks = flowChecks(cfg, decodeFlow(decodeAggregate3(data, 13)), NOW);
    expect(checks.map((c) => c.name)).toEqual([
      "vault-idle-cash-shortfall",
      "vault-idle-cash-surplus",
      "vault-conversion-consistency",
      "seed-shares-locked",
      "withdraw-liquidity",
      "read-lag",
    ]);
    for (const c of checks) expect([c.name, c.status]).toEqual([c.name, "pass"]);
  });
  it("reports the real numbers", () => {
    const r = run();
    expect(r["vault-idle-cash-shortfall"]!.detail).toContain("booked idle 6000001 units, USDC held by the vault 6000001 units (covered)");
    expect(r["seed-shares-locked"]!.detail).toContain("10000000 seed shares locked");
    expect(r["withdraw-liquidity"]!.detail).toContain("a 10 USDC withdrawal is covered: 6.000001 USDC idle + 3.999999 USDC pulled from the strategy");
    expect(r["read-lag"]!.detail).toContain("read at latest block 67026646, 30s old (max 300s)");
    expect(r["vault-conversion-consistency"]!.detail).toContain("non-seed holders own 0 shares");
  });
  it("the real mid-flow snapshot (block 67,023,585, 5,010 USDC in the vault) also passes", () => {
    const r = run({}, FLOW_POST_DEPOSIT);
    expect(failing(r)).toEqual([]);
    // 5,000 USDC withdrawal is paid entirely from idle cash: the same path the live withdraw used.
    expect(r["withdraw-liquidity"]!.detail).toContain("a 5,000 USDC withdrawal is covered: 5,006.000001 USDC idle (no strategy pull needed)");
    expect(r["vault-conversion-consistency"]!.detail).toContain("non-seed holders own 5000000000 shares = 5000000000 units (5,000 USDC)");
  });
});

describe("failure injection", () => {
  it("USDC missing from the vault fails vault-idle-cash-shortfall (critical)", () => {
    const r = run({ vaultCash: bal(5_000_000n) });
    // The missing cash also makes a full exit unpayable (5 USDC idle + 4 in Aave < 10 USDC booked).
    expect(failing(r)).toEqual(["vault-idle-cash-shortfall", "withdraw-liquidity"]);
    expect(r["vault-idle-cash-shortfall"]!.severity).toBe("critical");
    expect(r["vault-idle-cash-shortfall"]!.detail).toContain("1000001 units missing");
  });
  it("a 1 unit rounding gap is tolerated, 2 units is not", () => {
    expect(failing(run({ vaultCash: bal(6_000_000n) }))).toEqual([]);
    expect(failing(run({ vaultCash: bal(5_999_999n) }))).toEqual(["vault-idle-cash-shortfall"]);
  });
  it("an unbooked donation above the threshold warns (surplus)", () => {
    const r = run({ vaultCash: bal(6_000_001n + 2_500_000n) });
    expect(failing(r)).toEqual(["vault-idle-cash-surplus"]);
    expect(r["vault-idle-cash-surplus"]!.severity).toBe("warning");
    expect(r["vault-idle-cash-surplus"]!.detail).toContain("2500000 units (2.5 USDC)");
    expect(failing(run({ vaultCash: bal(6_000_001n + 1_000_000n) }))).toEqual([]);
  });
  it("pricePerShare disagreeing with totals fails conversion consistency", () => {
    const r = run({ pricePerShare: u("pricePerShare", 1_100_000n) });
    expect(failing(r)).toEqual(["vault-conversion-consistency"]);
    expect(r["vault-conversion-consistency"]!.detail).toContain("pricePerShare() 1100000 vs totals 1000000");
  });
  it("convertToAssets / convertToShares drift is caught individually", () => {
    expect(run({ convertToAssets: enc("convertToAssets(uint256) view returns (uint256)", 999_000n) })["vault-conversion-consistency"]!.detail).toContain("convertToAssets(1 share) 999000 vs totals 1000000");
    expect(run({ convertToShares: enc("convertToShares(uint256) view returns (uint256)", 2_000_000n) })["vault-conversion-consistency"]!.detail).toContain("convertToShares(1 unit) 2000000 vs totals 1000000");
  });
  it("1 unit of rounding is allowed, 2 is not", () => {
    expect(failing(run({ pricePerShare: u("pricePerShare", 1_000_001n) }))).toEqual([]);
    expect(failing(run({ pricePerShare: u("pricePerShare", 1_000_002n) }))).toEqual(["vault-conversion-consistency"]);
  });
  it("a non-6-decimals vault is flagged (the probe assumes 6)", () => {
    const r = run({ vaultDecimals: enc("decimals() view returns (uint8)", 18) });
    expect(r["vault-conversion-consistency"]!.detail).toContain("decimals() is 18");
  });
  it("more dead-address shares than totalSupply is impossible and fails", () => {
    const r = run({ deadShares: bal(20_000_000n) });
    expect(r["vault-conversion-consistency"]!.status).toBe("fail");
    expect(r["vault-conversion-consistency"]!.detail).toContain("exceed totalSupply");
  });
  it("seed shares below the configured minimum warn", () => {
    const r = run({ deadShares: bal(1n) });
    expect(failing(r)).toEqual(["seed-shares-locked"]);
    expect(r["seed-shares-locked"]!.severity).toBe("warning");
  });
  it("an empty vault (no shares, no assets) passes the conversion checks with price 1", () => {
    const empty = { ...FLOW_LIVE, totalAssets: 0n, totalSupply: 0n, idle: 0n, cash: 0n, stratAssets: 0n, deadShares: 0n };
    const r = run({}, empty, NOW, withFlow({ seedSharesMin: 0 }));
    expect(failing(r)).toEqual([]);
  });
  it("withdraw-liquidity: exact coverage passes, Aave rounding dust passes, a real shortfall warns", () => {
    expect(WITHDRAW_LIQUIDITY_DUST_BPS).toBe(1n);
    expect(WITHDRAW_LIQUIDITY_MIN_DUST_UNITS).toBe(1n);
    // 10 USDC booked, idle 6.000001, strategy/Aave the rest: exact reachable == want.
    const exact = {
      ...FLOW_LIVE,
      totalAssets: 10_000_000n,
      idle: 6_000_000n,
      cash: 6_000_000n,
      stratAssets: 4_000_000n,
      aaveLiquidity: 4_000_000n,
    };
    const exactRun = run({}, exact, NOW, withFlow({ maxSingleWithdrawalUnits: 10_000_000 }));
    expect(exactRun["withdraw-liquidity"]!.status).toBe("pass");
    expect(exactRun["withdraw-liquidity"]!.detail).toContain("covered");
    expect(exactRun["withdraw-liquidity"]!.detail).not.toContain("dust tolerance");

    // Live-shaped dust: 3,010.00 required, 3,009.97 reachable (0.03 USDC short).
    const dustWant = 3_010_000_000n;
    const dustReachable = 3_009_970_000n;
    expect(dustWant - dustReachable).toBeLessThanOrEqual(withdrawLiquidityTolerance(dustWant));
    const dust = {
      ...FLOW_LIVE,
      totalAssets: dustWant,
      idle: dustReachable,
      cash: dustReachable,
      stratAssets: 0n,
      aaveLiquidity: 0n,
    };
    const dustRun = run({}, dust, NOW, withFlow({ maxSingleWithdrawalUnits: Number(dustWant) }));
    expect(dustRun["withdraw-liquidity"]!.status).toBe("pass");
    expect(dustRun["withdraw-liquidity"]!.detail).toContain("within dust tolerance");

    // v2-shaped dust: 60.0002 required, 59.9997 reachable.
    const v2Want = 60_000_200n;
    const v2Reachable = 59_999_700n;
    expect(v2Want - v2Reachable).toBeLessThanOrEqual(withdrawLiquidityTolerance(v2Want));
    const v2 = {
      ...FLOW_LIVE,
      totalAssets: v2Want,
      idle: v2Reachable,
      cash: v2Reachable,
      stratAssets: 0n,
      aaveLiquidity: 0n,
    };
    expect(run({}, v2, NOW, withFlow({ maxSingleWithdrawalUnits: Number(v2Want) }))["withdraw-liquidity"]!.status).toBe("pass");

    // Real shortfall: 1 USDC missing on the 3,010 USDC vault (tolerance is 0.301 USDC).
    const shortReachable = dustWant - 1_000_000n;
    expect(dustWant - shortReachable).toBeGreaterThan(withdrawLiquidityTolerance(dustWant));
    const short = {
      ...FLOW_LIVE,
      totalAssets: dustWant,
      idle: shortReachable,
      cash: shortReachable,
      stratAssets: 0n,
      aaveLiquidity: 0n,
    };
    const shortRun = run({}, short, NOW, withFlow({ maxSingleWithdrawalUnits: Number(dustWant) }));
    expect(shortRun["withdraw-liquidity"]!.status).toBe("fail");
    expect(shortRun["withdraw-liquidity"]!.severity).toBe("warning");
    expect(shortRun["withdraw-liquidity"]!.detail).toContain("NOT covered");
  });
  it("a withdrawal larger than idle + Aave liquidity warns, naming the numbers", () => {
    const r = run({ aaveLiquidity: bal(1_000_000n) });
    expect(failing(r)).toEqual(["withdraw-liquidity"]);
    expect(r["withdraw-liquidity"]!.severity).toBe("warning");
    expect(r["withdraw-liquidity"]!.detail).toContain("NOT covered");
    expect(r["withdraw-liquidity"]!.detail).toContain("Aave liquidity 1 USDC");
  });
  it("the target is capped at totalAssets and uses the configured size when smaller", () => {
    expect(run({}, FLOW_LIVE, NOW, withFlow({ maxSingleWithdrawalUnits: 1_000_000 }))["withdraw-liquidity"]!.detail).toContain("a 1 USDC withdrawal is covered: 6.000001 USDC idle (no strategy pull needed)");
    // Booked 5,010 USDC but only 100 USDC of real cash and tiny Aave liquidity: a 5,000 USDC exit is not payable.
    const r = run({ vaultCash: bal(100_000_000n), aaveLiquidity: bal(0n) }, FLOW_POST_DEPOSIT);
    expect(r["withdraw-liquidity"]!.status).toBe("fail");
    expect(r["vault-idle-cash-shortfall"]!.status).toBe("fail");
  });
  it("a stale read (finalized-style lag) warns", () => {
    const r = run({}, { ...FLOW_LIVE, blockTimestamp: BigInt(NOW - 1368) });
    expect(failing(r)).toEqual(["read-lag"]);
    expect(r["read-lag"]!.detail).toContain("1368s old (max 300s)");
    expect(r["read-lag"]!.detail).toContain("flows newer than this are not visible");
  });
  it("a reverted sub-call fails only the checks that use it, with the reason", () => {
    const r = run({ aaveLiquidity: { success: false, returnData: "0x" } });
    expect(failing(r)).toEqual(["withdraw-liquidity"]);
    expect(r["withdraw-liquidity"]!.detail).toContain("balanceOf() reverted");
    const r2 = run({ vaultDecimals: { success: true, returnData: "0x" } });
    expect(failing(r2)).toEqual(["vault-conversion-consistency"]);
    expect(r2["vault-conversion-consistency"]!.detail).toContain("returned no data");
  });
  it("a whole-multicall failure fails every flow check with the reason", () => {
    const checks = flowChecks(cfg, decodeFlow(null, "rpc down"), NOW);
    expect(checks).toHaveLength(6);
    for (const c of checks) {
      expect(c.status).toBe("fail");
      expect(c.detail).toContain("rpc down");
    }
  });
  it("garbage (undecodable) data fails closed, never throws", () => {
    const r = run({ totalSupply: { success: true, returnData: "0x1234" } });
    expect(failing(r)).toEqual(expect.arrayContaining(["vault-conversion-consistency", "seed-shares-locked"]));
  });
});

describe("config", () => {
  it("committed config reads at the latest block and pins the live flow limits", () => {
    expect(cfg.readBlock).toBe("latest");
    expect(cfg.flow).toEqual({
      cashShortfallToleranceUnits: 1,
      cashSurplusWarnUnits: 1_000_000,
      conversionToleranceUnits: 1,
      seedSharesMin: 10_000_000,
      maxSingleWithdrawalUnits: 5_000_000_000,
      maxReadLagSeconds: 300,
    });
  });
  it("rejects a bad readBlock or a non-positive withdrawal size", () => {
    const j = JSON.parse(JSON.stringify(sepoliaJson));
    j.sepolia.readBlock = "safe";
    expect(configSchema.safeParse(j).success).toBe(false);
    const k = JSON.parse(JSON.stringify(sepoliaJson));
    k.sepolia.flow.maxSingleWithdrawalUnits = 0;
    expect(configSchema.safeParse(k).success).toBe(false);
  });
  it("readBlock is optional (defaults to finalized in main.ts)", () => {
    const j = JSON.parse(JSON.stringify(sepoliaJson));
    delete j.sepolia.readBlock;
    expect(configSchema.parse(j).sepolia!.readBlock).toBeUndefined();
  });
});
