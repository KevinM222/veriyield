import { readFileSync as nodeRead, writeFileSync as nodeWrite } from "node:fs";
import { decodeFunctionData, encodeAbiParameters, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import sepoliaV2Json from "./config.sepolia-v2.json";
import { configSchema } from "./config";
import { BASE_SEPOLIA_CHAIN_SELECTOR, CRE_REPORT_GAS_LIMIT, decodeCreReport } from "./creReport";
import { aggregate3Reply } from "./fixtures.sepolia";
import { V2_NOW, answerV2, liveV2State, shutV2State, v2Cfg } from "./fixtures.v2";
import type { Transport } from "./live";
import { multicall3Abi } from "./multicall";
import { type FeedRound, type RebalancerSnapshot, REBALANCER_NOTICE, checkFeed, evaluateRebalancer, rebalancerMarkdown, wethToUsdc } from "./rebalancer";
import { DECISION_LOG_SCHEMA, FIXTURE_RECEIVER, FIXTURE_TRADING, REBALANCER_SCENARIOS, REFUSED_FLAGS, parseRebalancerArgs, runRebalancerCli } from "./rebalancerCli";
import { REBALANCER_BASE_READS, decodeRebalancer, rebalancerCallCount, rebalancerCalls, rebalancerTargetV2 } from "./rebalancerRead";
import { TIERS, type Tier } from "./sentinel";

const readFileSync = nodeRead as unknown as (p: string, enc: string) => string;
const text = (rel: string) => readFileSync(new URL(rel, import.meta.url).pathname, "utf8");
const BASE = new URL(".", import.meta.url).pathname.replace(/\/$/, "");

const P = v2Cfg.rebalancer!;
const U = 1_000_000n;
const NOW = 1_800_000_000;
const V = v2Cfg.vault.vault, S = v2Cfg.vault.strategy!, G = v2Cfg.governance!.allocatorGuard;
const R = FIXTURE_RECEIVER, T = FIXTURE_TRADING;
const feed = (o: Partial<FeedRound> = {}): FeedRound => ({ roundId: 5n, answer: 100_000_000n, updatedAt: BigInt(NOW - 600), answeredInRound: 5n, decimals: 8, ...o });

type Patch = { [K in keyof RebalancerSnapshot]?: RebalancerSnapshot[K] extends object | null ? any : RebalancerSnapshot[K] };
/** 50,000 USDC, all idle, the v2 guard's live parameters, USDC/USD 1.0000 fresh, sentinel NORMAL, no receiver. */
function snap(p: Patch = {}): RebalancerSnapshot {
  const b: RebalancerSnapshot = {
    label: "t", readAt: NOW, readAtSource: "block", blockNumber: "1", sentinelTier: "NORMAL",
    addresses: { vault: V, strategy: S, guard: G, asset: v2Cfg.vault.expectedAsset, receiver: null, tradingStrategy: null, usdcUsdFeed: v2Cfg.usdcUsdFeed, ethUsdFeed: P.ethUsdFeed },
    vault: { totalAssets: 50_000n * U, totalIdle: 50_000n * U, isShutdown: false },
    strategy: { activation: 1n, currentDebt: 0n, estimatedAssets: 0n, isShutdown: false },
    guard: { approved: true, capAbs: 40_000n * U, capBps: 8_000n, maxLossBps: null, epochMoveBps: 2_500n, cooldown: 3_600n, minIdleBps: 2_000n, movedThisEpoch: 0n, epochStart: BigInt(NOW - 3_600), lastMove: 0n },
    usdcFeed: feed(),
    usdcRules: { maxAgeSeconds: 90_000, pegMin: 98_000_000n, pegMax: 102_000_000n },
    receiver: null, trading: null, errors: {},
  };
  const out: any = { ...b };
  for (const [k, v] of Object.entries(p)) out[k] = v && typeof v === "object" && !Array.isArray(v) && (b as any)[k] && typeof (b as any)[k] === "object" ? { ...(b as any)[k], ...v } : v;
  return out;
}
/** totalAssets 50,000 split into idle and debt (strategy holds exactly its debt). */
const split = (idle: bigint, debt: bigint, p: Patch = {}) => snap({ vault: { totalAssets: idle + debt, totalIdle: idle }, strategy: { currentDebt: debt, estimatedAssets: debt }, ...p });
const alloc = (s: RebalancerSnapshot, pol = P) => evaluateRebalancer(s, pol).lanes[0]!;
const trade = (s: RebalancerSnapshot, pol = P) => evaluateRebalancer(s, pol).lanes[1]!;
const holdCode = (l: ReturnType<typeof alloc>) => l.hold?.code;
const target = (l: ReturnType<typeof alloc>) => (l.proposal ? BigInt(l.proposal.args.targetDebt as string) : null);

const receiver = (o: Record<string, unknown> = {}) => ({ addresses: { receiver: R }, receiver: { lastNonce: 4n, highestSeenNonce: 6n, maxNonceGap: 1000n, paused: false, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, strategy: T, guard: G, isAllocator: true, isTrader: true, ...o } });
const ethFeed = (o: Partial<FeedRound> = {}) => feed({ answer: 300_000_000_000n, ...o });
const WETH1 = 1_000_000_000_000_000_000n;
const tradingState = (o: { breaker?: boolean; heldWeth?: bigint; maxExposureBps?: bigint; maxSlippageBps?: bigint; shutdown?: boolean; eth?: FeedRound | null } = {}) => {
  const held = o.heldWeth ?? WETH1;
  return {
    position: { idleUsdc: 7_000n * U, heldWeth: held, oracleNav: 7_000n * U + (held * 3_000n * U) / WETH1, remainingTurnover: 5_000n * U, nextTradeTime: 0n, highWaterMark: WETH1, breakerTripped: o.breaker ?? false },
    limits: { maxTradeAbs: 1_000n * U, turnoverAbs: 5_000n * U, maxExposureBps: o.maxExposureBps ?? 5_000n, cooldown: 3_600n, maxSlippageBps: o.maxSlippageBps ?? 100n, maxDrawdownBps: 1_000n, ethStaleAfter: 3_900n, usdcStaleAfter: 90_000n },
    isShutdown: o.shutdown ?? false,
    ethFeed: o.eth === undefined ? ethFeed() : o.eth,
  };
};
const withTrading = (o: Parameters<typeof tradingState>[0] = {}, extra: Patch = {}) => {
  const r = receiver();
  return snap({ ...r, addresses: { receiver: R, tradingStrategy: T }, trading: tradingState(o), ...extra });
};

describe("Agent 3A config drift (every sourced value)", () => {
  it("the v2 profile's rebalancer block is sourced, not invented", () => {
    const consts = text("../../contracts/src/testnet/TestnetConstants.sol");
    const base = text("../../contracts/src/libraries/BaseConstants.sol");
    expect(BigInt(P.chainSelector)).toBe(BigInt(consts.match(/CRE_CHAIN_SELECTOR = ([\d_]+);/)![1]!.replace(/_/g, "")));
    expect(P.ethUsdFeed.toLowerCase()).toBe(consts.match(/ETH_USD_FEED = (0x[0-9a-fA-F]{40});/)![1]!.toLowerCase());
    expect(P.weth.toLowerCase()).toBe(consts.match(/WETH = (0x[0-9a-fA-F]{40});/)![1]!.toLowerCase());
    expect(P.legacyGuardMaxLossBps).toBe(Number(base.match(/MAX_LOSS_BPS = (\d+);/)![1]));
    expect(base).toContain("uint256 internal constant EPOCH = 1 days;");
    expect(P.epochSeconds).toBe(86_400);
    expect(P.impairedDustUnits).toBe(1);
    expect(P.chainId).toBe(JSON.parse(text("../../contracts/deployments/base-sepolia.v2.json")).chainId);
    expect(P.receiver).toBeNull();
    expect(P.tradingStrategy).toBeNull();
    expect(P.proposalBlockedFromTier).toBe("WARNING");
    expect(P.flatten.poolFee).toBe(500);
    expect(text("../../contracts/src/VeriYieldBoundedTradingStrategy.sol")).toContain("allowedFee[500] = true;");
  });
  it("the guard reads and the receiver / trading views exist in the Solidity with these shapes", () => {
    const guard = text("../../contracts/src/AllocatorGuard.sol");
    for (const s of ["uint256 public movedThisEpoch;", "uint256 public epochStart;", "uint256 public epochMoveBps;", "uint256 public cooldown;", "uint256 public minIdleBps;", "mapping(address => uint256) public lastMove;", "mapping(address => bool) public allocators;", "mapping(address => StrategyConfig) public configs;"]) expect(guard).toContain(s);
    const rec = text("../../contracts/src/VeriYieldCreReceiver.sol");
    for (const s of ["uint64 public lastNonce;", "uint64 public highestSeenNonce;", "uint64 public maxNonceGap;", "bool public paused;", "uint64 public immutable CHAIN_SELECTOR;", "address public immutable STRATEGY;", "address public immutable GUARD;"]) expect(rec).toContain(s);
    const tr = text("../../contracts/src/VeriYieldBoundedTradingStrategy.sol").replace(/\s+/g, " ");
    expect(tr).toContain("struct PositionState { uint256 idleUsdc; uint256 heldWeth; uint256 oracleNav; uint256 remainingTurnover; uint256 nextTradeTime; uint256 highWaterMark; bool breakerTripped; }");
    expect(tr).toContain("struct Limits { uint256 maxTradeAbs; uint256 turnoverAbs; uint256 maxExposureBps; uint256 cooldown; uint256 maxSlippageBps; uint256 maxDrawdownBps; uint256 ethStaleAfter; uint256 usdcStaleAfter; }");
    expect(tr).toContain("function getPositionState() external view returns (PositionState memory)");
    expect(tr).toContain("mapping(address => bool) public isTrader;");
    expect(tr).toContain("return amount * ethUsd / usdcUsd / 1e12;"); // wethToUsdc mirrors _usdcForWeth
  });
  it("the deployed-config JSON parses with the block", () => {
    const parsed = configSchema.parse(JSON.parse(JSON.stringify(sepoliaV2Json)));
    expect(parsed.sepoliaV2!.rebalancer!.targetDebtBps).toBe(5_000);
  });
});

describe("Agent 3A allocation lane: proposals and clamps", () => {
  it("50,000 idle, target 50%, 24h budget 25%: setTargetDebt 0 -> 12,500 limited by EPOCH_BUDGET", () => {
    const l = alloc(snap());
    expect(l.proposal?.code).toBe("INCREASE_TO_TARGET");
    expect(target(l)).toBe(12_500n * U);
    expect(l.proposal?.clampedBy).toEqual(["EPOCH_BUDGET"]);
    expect(l.proposal?.args.maxLossBps).toBe(0);
  });
  it("with a full budget the policy target is reached exactly", () => {
    const l = alloc(snap({ guard: { epochMoveBps: 10_000n } }));
    expect(target(l)).toBe(25_000n * U);
    expect(l.proposal?.clampedBy).toEqual([]);
  });
  it("CAP_BPS, CAP_ABS and the idle floor (policy room and actual idle) each limit the target", () => {
    const full = { epochMoveBps: 10_000n };
    let l = alloc(snap({ guard: { ...full, capBps: 3_000n } }));
    expect([target(l), l.proposal?.clampedBy]).toEqual([15_000n * U, ["CAP_BPS"]]);
    l = alloc(snap({ guard: { ...full, capAbs: 10_000n * U } }));
    expect([target(l), l.proposal?.clampedBy]).toEqual([10_000n * U, ["CAP_ABS"]]);
    l = alloc(snap({ guard: { ...full, minIdleBps: 6_000n } })); // room = 10,000 - 6,000 - 500 = 3,500 bps
    expect([target(l), l.proposal?.clampedBy]).toEqual([17_500n * U, ["IDLE_FLOOR"]]);
    // idle 20,000 with 10,000 debt elsewhere; floor 25% of 50,000 = 12,500 => room 7,500
    l = alloc(snap({ guard: full, vault: { totalAssets: 50_000n * U, totalIdle: 20_000n * U }, strategy: { currentDebt: 10_000n * U, estimatedAssets: 10_000n * U } }));
    expect([target(l), l.proposal?.clampedBy]).toEqual([17_500n * U, ["IDLE_FLOOR"]]);
  });
  it("DECREASE_TO_TARGET passes maxLossBps = min(policy 1, guard cap): legacy guard 10, #133 guard 0", () => {
    let l = alloc(split(15_000n * U, 35_000n * U));
    expect([l.proposal?.code, target(l), l.proposal?.args.maxLossBps]).toEqual(["DECREASE_TO_TARGET", 25_000n * U, 1]);
    l = alloc(split(15_000n * U, 35_000n * U, { guard: { maxLossBps: 0n } }));
    expect(l.proposal?.args.maxLossBps).toBe(0);
  });
  it("OVER_CAP decreases to the cap, even when the move is under the minimum", () => {
    let l = alloc(split(5_000n * U, 45_000n * U, { guard: { capAbs: 1_000_000n * U } }));
    expect([l.proposal?.code, target(l), l.proposal?.clampedBy]).toEqual(["OVER_CAP", 40_000n * U, ["CAP_BPS"]]);
    l = alloc(split(5_000n * U, 45_000n * U, { guard: { capAbs: 30_000n * U } }));
    expect([l.proposal?.code, target(l), l.proposal?.clampedBy]).toEqual(["OVER_CAP", 32_500n * U, ["CAP_ABS", "EPOCH_BUDGET"]]);
    l = alloc(split(9_900n * U, 40_100n * U));
    expect([l.proposal?.code, target(l)]).toEqual(["OVER_CAP", 40_000n * U]);
  });
  it("WITHIN_BAND at the target and for a move under max(1 USDC, 1% of assets); one unit over proposes", () => {
    expect(holdCode(alloc(split(25_000n * U, 25_000n * U)))).toBe("WITHIN_BAND");
    expect(holdCode(alloc(split(25_200n * U, 24_800n * U)))).toBe("WITHIN_BAND"); // 200 < 500
    expect(holdCode(alloc(split(25_500n * U + 1n, 24_500n * U - 1n)))).toBe(undefined); // 500.000001 >= 500
    expect(holdCode(alloc(split(25_499n * U, 24_501n * U)))).toBe("WITHIN_BAND"); // 499
  });
  it("NO_ROOM when the guard limits leave nothing above the current debt", () => {
    const l = alloc(snap({ vault: { totalAssets: 50_000n * U, totalIdle: 12_500n * U }, strategy: { currentDebt: 10_000n * U, estimatedAssets: 10_000n * U } }));
    expect(l.hold?.code).toBe("NO_ROOM");
  });
});

describe("Agent 3A allocation lane: holds (every reason code)", () => {
  it("COOLDOWN boundary (lastMove + cooldown) with the next time", () => {
    const l = alloc(snap({ guard: { lastMove: BigInt(NOW - 3_599) } }));
    expect([l.hold?.code, l.hold?.nextAt]).toEqual(["COOLDOWN", NOW + 1]);
    expect(alloc(snap({ guard: { lastMove: BigInt(NOW - 3_600) } })).proposal).not.toBeNull();
  });
  it("EPOCH_BUDGET_EXHAUSTED until the epoch rolls; a rolled epoch resets movedThisEpoch", () => {
    const l = alloc(snap({ guard: { movedThisEpoch: 12_500n * U } }));
    expect([l.hold?.code, l.hold?.nextAt]).toEqual(["EPOCH_BUDGET_EXHAUSTED", NOW - 3_600 + 86_400]);
    expect(alloc(snap({ guard: { movedThisEpoch: 12_500n * U, epochStart: BigInt(NOW - 86_400) } })).proposal).not.toBeNull();
    expect(target(alloc(snap({ guard: { movedThisEpoch: 10_000n * U } })))).toBe(2_500n * U);
  });
  it("STRATEGY_IMPAIRED beyond the 1-unit dust; at the dust it still proposes", () => {
    expect(holdCode(alloc(split(40_000n * U, 10_000n * U, { strategy: { currentDebt: 10_000n * U, estimatedAssets: 10_000n * U - 2n } })))).toBe("STRATEGY_IMPAIRED");
    expect(alloc(split(40_000n * U, 10_000n * U, { strategy: { currentDebt: 10_000n * U, estimatedAssets: 10_000n * U - 1n } })).proposal).not.toBeNull();
  });
  it("VAULT_SHUTDOWN, STRATEGY_SHUTDOWN, STRATEGY_INACTIVE, STRATEGY_NOT_APPROVED", () => {
    expect(holdCode(alloc(snap({ vault: { isShutdown: true } })))).toBe("VAULT_SHUTDOWN");
    expect(holdCode(alloc(snap({ strategy: { isShutdown: true } })))).toBe("STRATEGY_SHUTDOWN");
    expect(holdCode(alloc(snap({ strategy: { activation: 0n } })))).toBe("STRATEGY_INACTIVE");
    expect(holdCode(alloc(snap({ guard: { approved: false } })))).toBe("STRATEGY_NOT_APPROVED");
  });
  it("Data Feeds: FEED_UNREADABLE, FEED_STALE (90,000 s ok, 90,001 s not), FEED_BAD_ROUND, FEED_DEPEG (band edges ok)", () => {
    expect(holdCode(alloc(snap({ usdcFeed: null })))).toBe("FEED_UNREADABLE");
    expect(alloc(snap({ usdcFeed: feed({ updatedAt: BigInt(NOW - 90_000) }) })).proposal).not.toBeNull();
    expect(holdCode(alloc(snap({ usdcFeed: feed({ updatedAt: BigInt(NOW - 90_001) }) })))).toBe("FEED_STALE");
    expect(holdCode(alloc(snap({ usdcFeed: feed({ answeredInRound: 4n }) })))).toBe("FEED_BAD_ROUND");
    expect(holdCode(alloc(snap({ usdcFeed: feed({ answer: 0n }) })))).toBe("FEED_BAD_ROUND");
    expect(holdCode(alloc(snap({ usdcFeed: feed({ updatedAt: BigInt(NOW + 1) }) })))).toBe("FEED_BAD_ROUND");
    expect(alloc(snap({ usdcFeed: feed({ answer: 98_000_000n }) })).proposal).not.toBeNull();
    expect(holdCode(alloc(snap({ usdcFeed: feed({ answer: 97_999_999n }) })))).toBe("FEED_DEPEG");
    expect(alloc(snap({ usdcFeed: feed({ answer: 102_000_000n }) })).proposal).not.toBeNull();
    expect(holdCode(alloc(snap({ usdcFeed: feed({ answer: 102_000_001n }) })))).toBe("FEED_DEPEG");
  });
  it("READ_FAILED on a failed read or a missing piece", () => {
    expect(holdCode(alloc(snap({ readError: "boom" })))).toBe("READ_FAILED");
    expect(holdCode(alloc(snap({ guard: null })))).toBe("READ_FAILED");
    expect(holdCode(alloc(snap({ vault: null })))).toBe("READ_FAILED");
  });
});

describe("Agent 3A sentinel tiers: no proposals from WARNING up, still reported", () => {
  const expected: Record<Tier, string | undefined> = { NORMAL: undefined, WATCH: undefined, WARNING: "SENTINEL_HOLD", CRITICAL: "SENTINEL_HOLD" };
  for (const tier of TIERS) {
    it(tier + " -> " + (expected[tier] ?? "propose") + " on both lanes", () => {
      const r = evaluateRebalancer(withTrading({ breaker: true }, { sentinelTier: tier }), P);
      expect(r.lanes.map((l) => l.hold?.code)).toEqual([expected[tier], expected[tier]]);
      expect(r.proposals.length).toBe(expected[tier] ? 0 : 2);
      expect(r.sentinelTier).toBe(tier);
      expect(r.facts.totalAssets).toBe("50000.000000"); // still reported
    });
  }
  it("no sentinel verdict -> SENTINEL_UNAVAILABLE", () => {
    expect(holdCode(alloc(snap({ sentinelTier: null })))).toBe("SENTINEL_UNAVAILABLE");
  });
  it("the threshold is the policy's: from CRITICAL, WARNING proposes", () => {
    expect(alloc(snap({ sentinelTier: "WARNING" }), { ...P, proposalBlockedFromTier: "CRITICAL" }).proposal).not.toBeNull();
    expect(holdCode(alloc(snap({ sentinelTier: "CRITICAL" }), { ...P, proposalBlockedFromTier: "CRITICAL" }))).toBe("SENTINEL_HOLD");
  });
  it("the sentinel hold comes before the vault/strategy checks", () => {
    expect(holdCode(alloc(snap({ sentinelTier: "CRITICAL", vault: { isShutdown: true } })))).toBe("SENTINEL_HOLD");
  });
});

describe("Agent 3A encoded proposals (never sent)", () => {
  it("without a receiver: payload only, preview nonce, not deliverable", () => {
    const p = alloc(snap()).proposal!;
    expect([p.report, p.nonceSource, p.nonce, p.deliverable, p.sent]).toEqual([null, "preview", "1", false, false]);
    expect(p.undeliverable.map((u) => u.code)).toEqual(["RECEIVER_NOT_CONFIGURED"]);
    expect(p.payloadBytes).toBe(96);
  });
  it("with a receiver: nonce max(4, 6) + 1 = 7, full report that decodes to the proposal, expiry +900 s, gasLimit 950k", () => {
    const p = alloc(snap(receiver())).proposal!;
    expect([p.nonce, p.nonceSource, p.deliverable]).toEqual(["7", "receiver", true]);
    const d = decodeCreReport(p.report!);
    expect([d.action, d.nonce, d.expiry, d.chainSelector, d.receiver.toLowerCase()]).toEqual([3, 7n, BigInt(NOW + 900), BASE_SEPOLIA_CHAIN_SELECTOR, R.toLowerCase()]);
    expect(d.decodedPayload).toEqual({ strategy: expect.stringMatching(new RegExp(S, "i")), targetDebt: 12_500n * U, maxLossBps: 0n });
    expect(p.gasLimit).toBe(CRE_REPORT_GAS_LIMIT);
  });
  it("each undeliverable reason is reported (unreadable, paused, wrong chain, not allocator, wrong guard)", () => {
    const codes = (s: RebalancerSnapshot) => alloc(s).proposal!.undeliverable.map((u) => u.code);
    expect(codes(snap({ addresses: { receiver: R } }))).toEqual(["RECEIVER_UNREADABLE"]);
    expect(codes(snap(receiver({ paused: true })))).toEqual(["RECEIVER_PAUSED"]);
    expect(codes(snap(receiver({ chainSelector: 1n })))).toEqual(["RECEIVER_WRONG_CHAIN"]);
    expect(codes(snap(receiver({ isAllocator: false })))).toEqual(["RECEIVER_NOT_ALLOCATOR"]);
    expect(codes(snap(receiver({ guard: "0x000000000000000000000000000000000000dEaD" })))).toEqual(["RECEIVER_TARGET_MISMATCH"]);
  });
  it("the result never claims a send", () => {
    const r = evaluateRebalancer(withTrading({ breaker: true }), P);
    expect(r.broadcast).toBe(false);
    expect(r.dryRun).toBe(true);
    expect(r.proposals.every((p) => p.sent === false)).toBe(true);
    expect(r.notice).toBe(REBALANCER_NOTICE);
    expect(rebalancerMarkdown(r)).toMatch(/2 proposal\(s\), not sent/);
  });
});

describe("Agent 3A trading lane (flatten intents)", () => {
  it("TRADING_NOT_CONFIGURED, READ_FAILED, NOTHING_TO_FLATTEN, STRATEGY_SHUTDOWN", () => {
    expect(trade(snap()).hold?.code).toBe("TRADING_NOT_CONFIGURED");
    expect(trade(snap({ addresses: { tradingStrategy: T } })).hold?.code).toBe("READ_FAILED");
    expect(trade(withTrading({ heldWeth: 0n, breaker: true })).hold?.code).toBe("NOTHING_TO_FLATTEN");
    expect(trade(withTrading({ shutdown: true, breaker: true })).hold?.code).toBe("STRATEGY_SHUTDOWN");
  });
  it("ETH/USD checks use the strategy's own ethStaleAfter (3,900 s ok, 3,901 s stale)", () => {
    expect(trade(withTrading({ breaker: true, eth: ethFeed({ updatedAt: BigInt(NOW - 3_900) }) })).proposal).not.toBeNull();
    expect(trade(withTrading({ breaker: true, eth: ethFeed({ updatedAt: BigInt(NOW - 3_901) }) })).hold?.code).toBe("FEED_STALE");
    expect(trade(withTrading({ breaker: true, eth: null })).hold?.code).toBe("FEED_UNREADABLE");
  });
  it("WITHIN_LIMITS, EXPOSURE_OVER_CAP (30% vs 20%), BREAKER_FLATTEN", () => {
    expect(trade(withTrading()).hold?.code).toBe("WITHIN_LIMITS");
    expect(trade(withTrading({ maxExposureBps: 3_000n })).hold?.code).toBe("WITHIN_LIMITS"); // 3,000 bps is not above 3,000
    expect(trade(withTrading({ maxExposureBps: 2_999n })).proposal?.code).toBe("EXPOSURE_OVER_CAP");
    expect(trade(withTrading({ breaker: true })).proposal?.code).toBe("BREAKER_FLATTEN");
  });
  it("minUsdcOut = feed value less min(policy 100, strategy maxSlippageBps) bps; the payload decodes to it", () => {
    const value = wethToUsdc(WETH1, ethFeed(), feed());
    expect(value).toBe(3_000n * U);
    let p = trade(withTrading({ breaker: true })).proposal!;
    expect(p.args.minUsdcOut).toBe(((3_000n * U * 9_900n) / 10_000n).toString());
    p = trade(withTrading({ breaker: true, maxSlippageBps: 50n })).proposal!;
    expect(p.args.minUsdcOut).toBe(((3_000n * U * 9_950n) / 10_000n).toString());
    const d = decodeCreReport(p.report!);
    expect(d.action).toBe(2);
    expect(d.decodedPayload).toMatchObject({ tokenIn: "0x4200000000000000000000000000000000000006", minUsdcOut: (3_000n * U * 9_950n) / 10_000n, poolFee: 500, deadline: BigInt(NOW + 900) });
  });
  it("nonces are consecutive across lanes (allocation 7, trading 8) and the receiver must be a trader", () => {
    const r = evaluateRebalancer(withTrading({ breaker: true }), P);
    expect(r.proposals.map((p) => p.nonce)).toEqual(["7", "8"]);
    const s = withTrading({ breaker: true });
    s.receiver!.isTrader = false;
    expect(trade(s).proposal!.undeliverable.map((u) => u.code)).toEqual(["RECEIVER_NOT_TRADER"]);
  });
  it("checkFeed is the strategy's _price acceptance", () => {
    expect(checkFeed("x", feed(), NOW, 600n)).toBeNull();
    expect(checkFeed("x", feed(), NOW, 599n)?.code).toBe("FEED_STALE");
    expect(checkFeed("x", feed({ updatedAt: 0n }), NOW, 10n ** 9n)?.code).toBe("FEED_BAD_ROUND");
    expect(() => wethToUsdc(WETH1, ethFeed({ decimals: 18 }), feed())).toThrow(/8-decimal/);
  });
});

describe("Agent 3A read layout", () => {
  const t0 = rebalancerTargetV2(v2Cfg, P);
  it("17 base reads, +8 with a receiver, +5 (+6 with a receiver) with a trading strategy", () => {
    expect(REBALANCER_BASE_READS).toBe(17);
    expect(rebalancerCallCount(t0)).toBe(17);
    expect(rebalancerCallCount({ receiver: R, tradingStrategy: null })).toBe(25);
    expect(rebalancerCallCount({ receiver: null, tradingStrategy: T })).toBe(22);
    expect(rebalancerCallCount({ receiver: R, tradingStrategy: T })).toBe(31);
    expect(rebalancerCalls({ ...t0, receiver: R, tradingStrategy: T }).length).toBe(31);
  });
  it("the target takes the guard, feeds and USDC rules from the config (90,000 s, 0.98-1.02)", () => {
    expect([t0.guard, t0.usdcUsdFeed, t0.ethUsdFeed]).toEqual([G, v2Cfg.usdcUsdFeed, P.ethUsdFeed]);
    expect(t0.usdcRules).toEqual({ maxAgeSeconds: 90_000, pegMin: 98_000_000n, pegMax: 102_000_000n });
  });
  it("decodes the live 9 Dec v2 state through the fake (3-word configs = guard deployed before #133)", () => {
    const st = liveV2State();
    const s = decodeRebalancer(t0, answerV2(rebalancerCalls(t0), st), undefined, st.now, "NORMAL");
    expect(s.errors).toEqual({});
    expect(s.vault).toEqual({ totalAssets: 60n * U, totalIdle: 60n * U, isShutdown: false });
    expect(s.guard).toMatchObject({ approved: true, capAbs: 40_000n * U, capBps: 8_000n, maxLossBps: null, epochMoveBps: 2_500n, cooldown: 3_600n, minIdleBps: 2_000n, lastMove: 0n });
    expect(s.usdcFeed?.answer).toBe(99_989_000n);
    expect(s.readAtSource).toBe("block");
  });
  it("a 4-word configs (#133 guard) carries maxLossBps", () => {
    const st = { ...liveV2State(), allocatorGuard: { ...liveV2State().allocatorGuard, maxLossBps: 5n } };
    expect(decodeRebalancer(t0, answerV2(rebalancerCalls(t0), st), undefined, st.now, null).guard?.maxLossBps).toBe(5n);
  });
  it("a wrong result count or a thrown read is a readError", () => {
    expect(decodeRebalancer(t0, [], undefined, NOW, null).readError).toMatch(/expected 17/);
    expect(decodeRebalancer(t0, null, "down", NOW, null).readError).toBe("down");
  });
});

// ------------------------------------------------------------------ CLI
function deps(o: { transport?: Transport } = {}) {
  const io = { out: "", err: "", files: {} as Record<string, string>, appended: {} as Record<string, string> };
  const d = {
    transport: o.transport,
    readText: (p: string) => readFileSync(p, "utf8"),
    writeText: (p: string, t: string) => { io.files[p] = t; },
    appendText: (p: string, t: string) => { io.appended[p] = (io.appended[p] ?? "") + t; },
    now: () => 1_765_000_000_000,
    out: (s: string) => { io.out += s; },
    err: (s: string) => { io.err += s; },
  };
  return { io, d };
}
const run = async (argv: string[], o: { transport?: Transport } = {}) => {
  const { io, d } = deps(o);
  const code = await runRebalancerCli(argv, d, BASE);
  return { code, ...io };
};
/** A transport that answers every aggregate3 with the v2 fake for a given state. */
const fakeTransport = (state: ReturnType<typeof liveV2State>): Transport => ({
  async evmCall(_chain: string, _to: string, data: Hex) {
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    const calls = (args![0] as readonly { target: Hex; callData: Hex }[]).map((c) => ({ target: c.target, callData: c.callData }));
    return aggregate3Reply(answerV2(calls, state));
  },
  async solanaAccounts() { throw new Error("no solana"); },
} as unknown as Transport);

describe("rebalancer:propose CLI", () => {
  for (const flag of REFUSED_FLAGS) {
    it("refuses " + flag + " with exit 3 (also as " + flag + "=x and after --help)", async () => {
      for (const argv of [[flag], [flag + "=x"], ["--help", flag], ["--mode", "fixture", flag]]) {
        const r = await run(argv);
        expect(r.code).toBe(3);
        expect(r.err).toMatch(/propose-only and never signs or sends/);
        expect(r.out).toBe("");
      }
    });
  }
  it("rejects bad input with exit 3", async () => {
    for (const argv of [["--nope"], ["--mode", "x"], ["--mode", "fixture", "--scenario", "nope"], ["--receiver", "0x12"], ["--receiver", "0x0000000000000000000000000000000000000000"], ["--mode", "fixture", "--receiver", R], ["--rpc", "http://x"], ["--out"]]) {
      expect((await run(argv)).code).toBe(3);
    }
    expect(() => parseRebalancerArgs(["--trading-strategy", "nope"])).toThrow(/non-zero address/);
  });
  it("--help prints the usage and exits 0", async () => {
    const r = await run(["--help"]);
    expect([r.code, r.out.includes("rebalancer:propose"), r.out.includes("Refused (exit 3)")]).toEqual([0, true, true]);
  });
  const expected: Record<string, string[]> = {
    "live-9dec": ["P:INCREASE_TO_TARGET", "H:TRADING_NOT_CONFIGURED"],
    "with-receiver": ["P:INCREASE_TO_TARGET", "H:TRADING_NOT_CONFIGURED"],
    "receiver-not-allocator": ["P:INCREASE_TO_TARGET", "H:TRADING_NOT_CONFIGURED"],
    "receiver-paused": ["P:INCREASE_TO_TARGET", "H:TRADING_NOT_CONFIGURED"],
    "watch-tier": ["P:INCREASE_TO_TARGET", "H:TRADING_NOT_CONFIGURED"],
    "warning-hold": ["H:SENTINEL_HOLD", "H:TRADING_NOT_CONFIGURED"],
    "critical-hold": ["H:SENTINEL_HOLD", "H:TRADING_NOT_CONFIGURED"],
    cooldown: ["H:COOLDOWN", "H:TRADING_NOT_CONFIGURED"],
    "epoch-exhausted": ["H:EPOCH_BUDGET_EXHAUSTED", "H:TRADING_NOT_CONFIGURED"],
    "within-band": ["H:WITHIN_BAND", "H:TRADING_NOT_CONFIGURED"],
    "small-move": ["H:WITHIN_BAND", "H:TRADING_NOT_CONFIGURED"],
    "decrease-to-target": ["P:DECREASE_TO_TARGET", "H:TRADING_NOT_CONFIGURED"],
    "over-cap": ["H:SENTINEL_HOLD", "H:TRADING_NOT_CONFIGURED"],
    "no-room": ["H:NO_ROOM", "H:TRADING_NOT_CONFIGURED"],
    impaired: ["H:STRATEGY_IMPAIRED", "H:TRADING_NOT_CONFIGURED"],
    "vault-shutdown": ["H:SENTINEL_HOLD", "H:TRADING_NOT_CONFIGURED"],
    "strategy-shutdown": ["H:STRATEGY_SHUTDOWN", "H:TRADING_NOT_CONFIGURED"],
    "not-approved": ["H:STRATEGY_NOT_APPROVED", "H:TRADING_NOT_CONFIGURED"],
    inactive: ["H:STRATEGY_INACTIVE", "H:TRADING_NOT_CONFIGURED"],
    "post133-guard": ["P:DECREASE_TO_TARGET", "H:TRADING_NOT_CONFIGURED"],
    "trading-breaker": ["P:INCREASE_TO_TARGET", "P:BREAKER_FLATTEN"],
    "trading-exposure": ["P:INCREASE_TO_TARGET", "P:EXPOSURE_OVER_CAP"],
    "trading-within": ["P:INCREASE_TO_TARGET", "H:WITHIN_LIMITS"],
    "trading-eth-stale": ["P:INCREASE_TO_TARGET", "H:FEED_STALE"],
    "rpc-down": ["H:READ_FAILED", "H:TRADING_NOT_CONFIGURED"],
  };
  it("every fixture scenario has an expected outcome", () => {
    expect(Object.keys(REBALANCER_SCENARIOS).sort()).toEqual(Object.keys(expected).sort());
  });
  for (const [name, want] of Object.entries(expected)) {
    it("scenario " + name + ": " + want.join(" "), async () => {
      const r = await run(["--mode", "fixture", "--scenario", name]);
      expect(r.code).toBe(0);
      const j = JSON.parse(r.out);
      expect(j.rebalancer.lanes.map((l: any) => (l.proposal ? "P:" + l.proposal.code : "H:" + l.hold.code))).toEqual(want);
      expect([j.dryRun, j.broadcast]).toEqual([true, false]);
      expect(r.out).not.toMatch(/"sent": true/);
    });
  }
  it("the live-9dec proposal is 0 -> 15 USDC (the 24h budget of a 60 USDC vault) and with-receiver encodes nonce 7", async () => {
    const a = JSON.parse((await run(["--mode", "fixture", "--scenario", "live-9dec"])).out).rebalancer.proposals[0];
    expect([a.args.targetDebtUsdc, a.report, a.undeliverable[0].code]).toEqual(["15.000000", null, "RECEIVER_NOT_CONFIGURED"]);
    const b = JSON.parse((await run(["--mode", "fixture", "--scenario", "with-receiver"])).out).rebalancer.proposals[0];
    expect([b.nonce, b.deliverable, decodeCreReport(b.report).nonce]).toEqual(["7", true, 7n]);
  });
  it("--log appends one decision line per lane; --out writes the JSON; --markdown prints markdown", async () => {
    const r = await run(["--mode", "fixture", "--scenario", "trading-breaker", "--log", "/tmp/d.jsonl", "--out", "/tmp/o.json"]);
    const lines = r.appended["/tmp/d.jsonl"]!.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.schema, l.lane, l.decision, l.code, l.sent, l.timestamp])).toEqual([
      [DECISION_LOG_SCHEMA, "allocation", "propose", "INCREASE_TO_TARGET", false, 1_765_000_000_000],
      [DECISION_LOG_SCHEMA, "trading", "propose", "BREAKER_FLATTEN", false, 1_765_000_000_000],
    ]);
    expect(lines[0].amounts).toEqual({ currentDebt: "0.000000", targetDebt: "15.000000", minUsdcOut: null });
    expect(lines[1].amounts.minUsdcOut).toMatch(/^\d+\.\d{6}$/);
    expect(JSON.parse(r.files["/tmp/o.json"]!).schema).toBe("veriyield.rebalancer.run/v1");
    const m = await run(["--mode", "fixture", "--scenario", "warning-hold", "--markdown"]);
    expect(m.out).toMatch(/## VeriYield rebalancer proposal \(dry run\)/);
    expect(m.out).toMatch(/SENTINEL_HOLD/);
  });
  it("live mode reads the real config and takes the sentinel tier from the v2 check read", async () => {
    const r = await run(["--mode", "live"], { transport: fakeTransport(shutV2State()) });
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect([j.mode, j.rebalancer.sentinelTier, j.rebalancer.lanes[0].hold.code]).toEqual(["live-rpc", "WATCH", "VAULT_SHUTDOWN"]);
  });
  it("live --receiver reads that receiver for the nonce", async () => {
    const st = { ...liveV2State(), creReceiver: { address: R, lastNonce: 11n, highestSeenNonce: 11n, maxNonceGap: 1000n, paused: false, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, strategy: T, guard: G }, allocatorGuard: { ...liveV2State().allocatorGuard, extraAllocators: [R] } };
    const openCfg = JSON.parse(readFileSync(BASE + "/config.sepolia-v2.json", "utf8"));
    openCfg.sepoliaV2.expectShutdown = false;
    (nodeWrite as unknown as (p: string, t: string) => void)("/tmp/veriyield-open-v2.json", JSON.stringify(openCfg));
    const j = JSON.parse((await run(["--receiver", R, "--config", "/tmp/veriyield-open-v2.json"], { transport: fakeTransport(st) })).out);
    expect([j.rebalancer.proposals[0].nonce, j.rebalancer.proposals[0].deliverable]).toEqual(["12", true]);
  });
  it("a dead RPC still completes (exit 0) with READ_FAILED and no proposal", async () => {
    const t = { async evmCall() { throw new Error("rpc down"); }, async solanaAccounts() { throw new Error("x"); } } as unknown as Transport;
    const r = await run([], { transport: t });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).rebalancer.lanes[0].hold.code).toBe("READ_FAILED");
  });
  it("V2_NOW-based fixtures stay deterministic", () => {
    expect(liveV2State().now).toBe(V2_NOW);
    expect(encodeAbiParameters([{ type: "uint8" }], [1])).toMatch(/01$/);
  });
});
