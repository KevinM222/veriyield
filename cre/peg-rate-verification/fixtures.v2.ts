/**
 * Test support for the v2 profile: a small ABI-driven fake of the Base Sepolia v2 contracts. It answers every
 * Multicall3 sub-call the monitor makes by DECODING the call with the real ABI (so a wrong selector, argument or
 * return type in v2.ts fails a test) and ENCODING the reply from a state object. Defaults are the live v2 state read
 * on 9 Dec 2026 (block 69,505,230), retimed to `now`. No network, no CRE SDK.
 */
import { decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeFunctionResult, parseAbi, type Abi, type Hex } from "viem";
import { configSchema } from "./config";
import sepoliaV2Json from "./config.sepolia-v2.json";
import { aggregate3Reply } from "./fixtures.sepolia";
import { aggregatorV3Abi, multicall3Abi, type Call, type CallResult } from "./multicall";
import { ROLE_IDS, type RoleName, type TimelockId } from "./v2";

const committedV2Cfg = configSchema.parse(JSON.parse(JSON.stringify(sepoliaV2Json))).sepoliaV2!;
/** Open-vault fixture profile. The committed config expects the current vault to be shut. */
export const v2Cfg = { ...committedV2Cfg, expectShutdown: false };
export const openV2Cfg = v2Cfg;
export const V2_NOW = 1_796_822_914; // the live read's block timestamp

const lc = (a: string) => a.toLowerCase();
const G = v2Cfg.governance!;
const V = v2Cfg.vault;

export type V2State = {
  now: number;
  blockNumber: bigint;
  feed: { answer: bigint; ageSeconds: number; roundId: bigint; answeredInRound: bigint; decimals: number };
  seq: { answer: bigint; startedAgoSeconds: number; updatedAgoSeconds: number; bypass: boolean };
  /** Agent 2 tests: model the contracts as built by #133 (Reporter.tend returns when not ready, TestnetVault books idle on process_report(vault)). Default: the contracts deployed on 9 Dec. */
  post133?: boolean;
  vault: {
    totalAssets: bigint;
    totalSupply: bigint;
    idle: bigint;
    debt: bigint;
    shutdown: boolean;
    pricePerShare: bigint;
    cash: bigint;
    deadShares: bigint;
    roleManager: string;
    depositHook: string;
    strategy: string;
    asset: string;
    roles: Record<string, bigint>;
  };
  strategy: { totalAssets: bigint; activationAgoSeconds: number; lastReportAgoSeconds: number; currentDebt: bigint; maxDebt: bigint; aToken: string; vault: string; aTokenBalance: bigint; shutdown: boolean; emergencyAdmin: string; /** Agent 2 tests: not an active vault strategy (activation 0). */ inactive?: boolean; /** Agent 2 tests: give the strategy a tendTrigger() returning this. Undefined = the strategy deployed on 9 Dec (before #133), which has none. */ tendReady?: boolean };
  hook: { vault: string; guardianModule: string; timelock: string; priceFeed: string; sequencerFeed: string; testnetProfile: boolean; cap: bigint; launchUnpaused: boolean; pausedUntil: bigint; pauseUsed: bigint; limitOverride?: bigint };
  guardianModule: { vault: string; tl48: string; tl72: string; guardian: string; hook: string; hookSet: boolean; closed: boolean; twoKey: boolean; shutdownAt: bigint; shutdownConfirmed: boolean };
  allocatorGuard: {
    vault: string; guardianModule: string; timelock: string; allocatorEnabled: boolean; approved: boolean; capAbs: bigint; capBps: bigint; epochMoveBps: bigint; cooldown: bigint; minIdleBps: bigint;
    /** Agent 3A reads. Defaults: nothing moved, epoch started 1h ago, never moved. maxLossBps set = a guard built by #133 (configs() returns 4 words). */
    movedThisEpoch?: bigint; epochStartAgoSeconds?: number; lastMoveAgoSeconds?: number | null; maxLossBps?: bigint;
    /** allocators(x) for addresses other than the configured allocator (Agent 3A: the CRE receiver). */
    extraAllocators?: string[];
  };
  /** Agent 3A: a VeriYieldCreReceiver at a TEST-ONLY address (none is deployed). */
  creReceiver?: { address: string; lastNonce: bigint; highestSeenNonce: bigint; maxNonceGap: bigint; paused: boolean; chainSelector: bigint; strategy: string; guard: string };
  /** Agent 3A: a bounded trading strategy at a TEST-ONLY address (none is deployed). */
  trading?: {
    address: string; shutdown: boolean; traders: string[];
    position: { idleUsdc: bigint; heldWeth: bigint; oracleNav: bigint; remainingTurnover: bigint; nextTradeTime: bigint; highWaterMark: bigint; breakerTripped: boolean };
    limits: { maxTradeAbs: bigint; turnoverAbs: bigint; maxExposureBps: bigint; cooldown: bigint; maxSlippageBps: bigint; maxDrawdownBps: bigint; ethStaleAfter: bigint; usdcStaleAfter: bigint };
  };
  /** Agent 3A: Chainlink ETH/USD on Base Sepolia (TestnetConstants.ETH_USD_FEED). */
  ethFeed?: { answer: bigint; ageSeconds: number; decimals: number };
  reporter: { vault: string; lastReportAgoSeconds: number | null; lastVaultReport: bigint };
  roleManager: { owner: string; tl48: string; guardianModule: string; allocatorGuard: string; reporter: string; vault: string; accepted: boolean; launchRolesSet: boolean; closed: boolean };
  timelocks: Record<TimelockId, { minDelay: bigint; floor: bigint; roles: string[] }>;
  aaveLiquidity: bigint;
  /** Sub-calls that revert, as "<contract key>.<function>" (contract keys: vault hook feed seq ...). */
  revert: string[];
  /** Make the whole aggregate3 call throw. */
  down?: string;
};

const E = (...a: string[]) => a.map(lc);
export const roleKey = (holder: string, role: RoleName) => `${lc(holder)}:${role}`;

/** The live v2 state on 9 Dec 2026. */
export function liveV2State(now = V2_NOW): V2State {
  const owner = v2Cfg.holders.owner;
  const temp = v2Cfg.holders.tempSigners[0]!;
  const tlRoles = (id: TimelockId) => {
    const self = id === "tl48" ? G.timelock48 : G.timelock72;
    return [roleKey(self, "ADMIN"), roleKey(G.guardianModule, "CANCELLER"), ...[owner, temp].flatMap((h) => (["PROPOSER", "EXECUTOR", "CANCELLER"] as RoleName[]).map((r) => roleKey(h, r)))];
  };
  return {
    now,
    blockNumber: 69_505_230n,
    feed: { answer: 99_989_000n, ageSeconds: 49_953, roundId: 18_446_744_073_709_552_895n, answeredInRound: 18_446_744_073_709_552_895n, decimals: 8 },
    seq: { answer: 0n, startedAgoSeconds: 7_000, updatedAgoSeconds: 7_000, bypass: true },
    vault: {
      totalAssets: 60_000_000n,
      totalSupply: 60_000_000n,
      idle: 60_000_000n,
      debt: 0n,
      shutdown: false,
      pricePerShare: 1_000_000n,
      cash: 60_000_000n,
      deadShares: 10_000_000n,
      roleManager: G.roleManager,
      depositHook: V.hook!,
      strategy: V.strategy!,
      asset: V.expectedAsset,
      roles: Object.fromEntries(v2Cfg.holders.vaultRoles.map((r) => [lc(r.holder), BigInt(r.mask)])),
    },
    strategy: { totalAssets: 0n, activationAgoSeconds: 293_345, lastReportAgoSeconds: 293_345, currentDebt: 0n, maxDebt: 40_000_000_000n, aToken: V.aUsdc!, vault: V.vault, aTokenBalance: 0n, shutdown: false, emergencyAdmin: G.guardianModule },
    hook: { vault: V.vault, guardianModule: G.guardianModule, timelock: G.timelock48, priceFeed: v2Cfg.hook.priceFeed, sequencerFeed: v2Cfg.hook.sequencerFeed, testnetProfile: true, cap: 1_000_000_000_000n, launchUnpaused: true, pausedUntil: 0n, pauseUsed: 0n },
    guardianModule: { vault: V.vault, tl48: G.timelock48, tl72: G.timelock72, guardian: G.guardian, hook: V.hook!, hookSet: true, closed: true, twoKey: false, shutdownAt: 0n, shutdownConfirmed: false },
    allocatorGuard: { vault: V.vault, guardianModule: G.guardianModule, timelock: G.timelock72, allocatorEnabled: true, approved: true, capAbs: 40_000_000_000n, capBps: 8_000n, epochMoveBps: 2_500n, cooldown: 3_600n, minIdleBps: 2_000n },
    reporter: { vault: V.vault, lastReportAgoSeconds: null, lastVaultReport: 0n },
    roleManager: { owner: G.timelock72, tl48: G.timelock48, guardianModule: G.guardianModule, allocatorGuard: G.allocatorGuard, reporter: G.reporter, vault: V.vault, accepted: true, launchRolesSet: true, closed: true },
    timelocks: { tl48: { minDelay: 60n, floor: 60n, roles: tlRoles("tl48") }, tl72: { minDelay: 60n, floor: 60n, roles: tlRoles("tl72") } },
    aaveLiquidity: 64_000_000_000_000n,
    revert: [],
  };
}

/** Current v2 vault after the 16 Dec 2026 shutdown. */
export function shutV2State(now: number = V2_NOW): V2State {
  return withV2({ vault: { shutdown: true }, guardianModule: { shutdownAt: 1_797_429_788n } }, liveV2State(now));
}

/** Deep merge for readable test setup: `withV2({ feed: { ageSeconds: 90_001 } })`. */
export function withV2(patch: DeepPartial<V2State>, base: V2State = liveV2State()): V2State {
  const merge = (a: any, b: any): any => {
    if (b === undefined) return a;
    if (b === null || typeof b !== "object" || Array.isArray(b) || typeof a !== "object" || a === null || Array.isArray(a)) return b;
    const out: any = { ...a };
    for (const k of Object.keys(b)) out[k] = merge(a[k], b[k]);
    return out;
  };
  return merge(base, patch);
}
type DeepPartial<T> = { [K in keyof T]?: T[K] extends bigint | string | number | boolean | string[] | undefined ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };

// ---------------------------------------------------------------- the fake contracts (real ABIs)

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function totalAssets() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function isShutdown() view returns (bool)",
  "function strategy() view returns (address)",
  "function totalIdle() view returns (uint256)",
  "function totalDebt() view returns (uint256)",
  "function strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)",
  "function deposit_hook() view returns (address)",
  "function role_manager() view returns (address)",
  "function pricePerShare() view returns (uint256)",
  "function convertToAssets(uint256) view returns (uint256)",
  "function convertToShares(uint256) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function roles(address) view returns (uint256)",
]);
const strategyAbi = parseAbi([
  "function totalAssets() view returns (uint256)",
  "function aToken() view returns (address)",
  "function vault() view returns (address)",
  "function isShutdown() view returns (bool)",
  "function emergencyAdmin() view returns (address)",
  "function estimatedAssets() view returns (uint256)",
  "function tendTrigger() view returns (bool, bytes)",
]);
const hookAbi = parseAbi([
  "function VAULT() view returns (address)",
  "function GUARDIAN_MODULE() view returns (address)",
  "function TIMELOCK() view returns (address)",
  "function priceFeed() view returns (address)",
  "function sequencerFeed() view returns (address)",
  "function TESTNET_PROFILE() view returns (bool)",
  "function cap() view returns (uint256)",
  "function launchUnpaused() view returns (bool)",
  "function pausedUntil() view returns (uint256)",
  "function pauseUsed() view returns (uint256)",
  "function available_deposit_limit(address) view returns (uint256)",
]);
const gmAbi = parseAbi([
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
const agAbi = parseAbi([
  "function VAULT() view returns (address)",
  "function GUARDIAN_MODULE() view returns (address)",
  "function TIMELOCK() view returns (address)",
  "function allocators(address) view returns (bool)",
  "function configs(address) view returns (bool approved, uint256 capAbs, uint256 capBps)",
  "function epochMoveBps() view returns (uint256)",
  "function cooldown() view returns (uint256)",
  "function minIdleBps() view returns (uint256)",
  "function movedThisEpoch() view returns (uint256)",
  "function epochStart() view returns (uint256)",
  "function lastMove(address) view returns (uint256)",
]);
/** VeriYieldCreReceiver views Agent 3A reads. */
const receiverAbi = parseAbi([
  "function lastNonce() view returns (uint64)",
  "function highestSeenNonce() view returns (uint64)",
  "function maxNonceGap() view returns (uint64)",
  "function paused() view returns (bool)",
  "function CHAIN_SELECTOR() view returns (uint64)",
  "function STRATEGY() view returns (address)",
  "function GUARD() view returns (address)",
]);
/** VeriYieldBoundedTradingStrategy views Agent 3A reads. */
const tradingAbi = parseAbi([
  "struct PositionState { uint256 idleUsdc; uint256 heldWeth; uint256 oracleNav; uint256 remainingTurnover; uint256 nextTradeTime; uint256 highWaterMark; bool breakerTripped; }",
  "function getPositionState() view returns (PositionState)",
  "function limits() view returns (uint256 maxTradeAbs, uint256 turnoverAbs, uint256 maxExposureBps, uint256 cooldown, uint256 maxSlippageBps, uint256 maxDrawdownBps, uint256 ethStaleAfter, uint256 usdcStaleAfter)",
  "function isShutdown() view returns (bool)",
  "function isTrader(address) view returns (bool)",
]);
/** TestnetConstants.ETH_USD_FEED. */
export const ETH_USD_FEED_BASE_SEPOLIA = "0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1";
const repAbi = parseAbi([
  "function VAULT() view returns (address)",
  "function lastReport(address) view returns (uint256)",
  "function lastVaultReport() view returns (uint256)",
  // Agent 2 keeper preflights (eth_call simulations). Semantics re-written from Reporter.sol + TestnetVault.sol below.
  "function reportStrategy(address strategy)",
  "function reportVaultIdle()",
  "function tend(address strategy)",
]);
const repErrors = parseAbi(["error TooSoon(uint256 next)", "error Inactive()", "error TendNotReady()", "error NotAllowed()", "error BadAmount()"]);

/** A sub-call that reverts with this data (custom error), instead of returning a value. */
export class RevertWith {
  constructor(readonly data: Hex) {}
}
/** A sub-call that returns these exact bytes (e.g. a 4-word configs() from a guard built by #133). */
export class RawReturn {
  constructor(readonly data: Hex) {}
}
const rev = (errorName: "TooSoon" | "Inactive" | "TendNotReady" | "NotAllowed" | "BadAmount", args?: readonly unknown[]) =>
  new RevertWith(encodeErrorResult({ abi: repErrors, errorName, args } as never));
const REPORT_INTERVAL = 43_200n; // BaseConstants.REPORT_INTERVAL

/** What the real Reporter does when called (no state change is kept: these answer eth_call preflights). */
function reporterSim(fn: string, a: readonly unknown[], st: V2State): unknown {
  const now = BigInt(st.now);
  const isStrategy = (x: unknown) => lc(x as string) === lc(V.strategy!) && !st.strategy.inactive;
  const hasRole = ((st.vault.roles[lc(G.reporter)] ?? 0n) & 32n) !== 0n;
  if (fn === "reportStrategy") {
    if (!isStrategy(a[0])) return rev("Inactive");
    const impaired = st.strategy.currentDebt > st.strategy.totalAssets && st.strategy.currentDebt - st.strategy.totalAssets > 1n;
    const last = st.reporter.lastReportAgoSeconds == null ? 0n : now - BigInt(st.reporter.lastReportAgoSeconds);
    if (!impaired && now < last + REPORT_INTERVAL) return rev("TooSoon", [last + REPORT_INTERVAL]);
    if (!hasRole) return rev("NotAllowed");
    return undefined;
  }
  if (fn === "reportVaultIdle") {
    if (now < st.reporter.lastVaultReport + REPORT_INTERVAL) return rev("TooSoon", [st.reporter.lastVaultReport + REPORT_INTERVAL]);
    // TestnetVault.process_report: _onlyManager(32) first. A vault from before #133 then reverts BadAmount for the vault itself
    // ("strategy_ != strategy"); #133+ books idle from the token balance and does not revert.
    if (!hasRole) return rev("NotAllowed");
    return st.post133 ? undefined : rev("BadAmount");
  }
  // tend
  if (!isStrategy(a[0])) return rev("Inactive");
  if (st.strategy.tendReady === undefined) return new RevertWith("0x"); // no tendTrigger(): the call reverts without data
  // Reporter from #133: a false trigger RETURNS (a no-op). A Reporter from before #133 reverts TendNotReady().
  if (!st.strategy.tendReady && !st.post133) return rev("TendNotReady");
  return undefined;
}
const rmAbi = parseAbi([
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
const tlAbi = parseAbi(["function getMinDelay() view returns (uint256)", "function floor() view returns (uint256)", "function hasRole(bytes32,address) view returns (bool)"]);
const seqAbi = parseAbi(["function isTestnetSequencerBypass() view returns (bool)"]);
const mcAbi = parseAbi(["function getBlockNumber() view returns (uint256)", "function getCurrentBlockTimestamp() view returns (uint256)"]);

const DEAD = "0x000000000000000000000000000000000000dead";

/** The deposit limit the real hook would return, written independently of v2.ts (straight from the Solidity). */
function hookLimit(s: V2State): bigint {
  if (s.hook.limitOverride !== undefined) return s.hook.limitOverride;
  if (!s.hook.launchUnpaused) return 0n;
  if (s.hook.pausedUntil !== 0n && BigInt(s.now) < s.hook.pausedUntil) return 0n;
  // sequencer
  const seqStarted = BigInt(s.now - s.seq.startedAgoSeconds);
  const seqUpdated = BigInt(s.now - s.seq.updatedAgoSeconds);
  if (s.seq.answer !== 0n || seqStarted === 0n || seqUpdated === 0n || seqUpdated > BigInt(s.now) || BigInt(s.now) - seqStarted <= 3600n) return 0n;
  // price
  const updatedAt = BigInt(s.now - s.feed.ageSeconds);
  if (s.feed.answer <= 0n || updatedAt === 0n || updatedAt > BigInt(s.now)) return 0n;
  if (BigInt(s.now) - updatedAt > 90_000n) return 0n;
  if (s.feed.answeredInRound < s.feed.roundId) return 0n;
  if (s.feed.answer < 98_000_000n || s.feed.answer > 102_000_000n) return 0n;
  return s.hook.cap > s.vault.totalAssets ? s.hook.cap - s.vault.totalAssets : 0n;
}

type Handler = { key: string; abi: Abi; answer: (fn: string, args: readonly unknown[], s: V2State) => unknown };

function contracts(s: V2State): Map<string, Handler> {
  const m = new Map<string, Handler>();
  const add = (addr: string, h: Handler) => m.set(lc(addr), h);
  const rolesOf = (id: TimelockId) => new Set(s.timelocks[id].roles);
  add(V.vault, {
    key: "vault",
    abi: vaultAbi,
    answer: (fn, a, st) => {
      const v = st.vault;
      switch (fn) {
        case "asset": return v.asset;
        case "totalAssets": return v.totalAssets;
        case "totalSupply": return v.totalSupply;
        case "isShutdown": return v.shutdown;
        case "strategy": return v.strategy;
        case "totalIdle": return v.idle;
        case "totalDebt": return v.debt;
        case "strategies": return st.strategy.inactive ? [0n, 0n, 0n, 0n] : [BigInt(st.now - st.strategy.activationAgoSeconds), BigInt(st.now - st.strategy.lastReportAgoSeconds), st.strategy.currentDebt, st.strategy.maxDebt];
        case "deposit_hook": return v.depositHook;
        case "role_manager": return v.roleManager;
        case "pricePerShare": return v.pricePerShare;
        case "convertToAssets": return v.totalSupply === 0n ? a[0] : ((a[0] as bigint) * v.totalAssets) / v.totalSupply;
        case "convertToShares": return v.totalAssets === 0n ? a[0] : ((a[0] as bigint) * v.totalSupply) / v.totalAssets;
        case "decimals": return 6;
        case "balanceOf": return lc(a[0] as string) === DEAD ? v.deadShares : 0n;
        case "roles": return v.roles[lc(a[0] as string)] ?? 0n;
      }
      throw new Error(`vault.${fn} not faked`);
    },
  });
  add(V.expectedAsset, { key: "usdc", abi: erc20, answer: (_f, a, st) => (lc(a[0] as string) === lc(V.vault) ? st.vault.cash : lc(a[0] as string) === lc(V.aUsdc!) ? st.aaveLiquidity : 0n) });
  add(V.aUsdc!, { key: "aUsdc", abi: erc20, answer: (_f, a, st) => (lc(a[0] as string) === lc(V.strategy!) ? st.strategy.aTokenBalance : 0n) });
  add(V.strategy!, {
    key: "strategy",
    abi: strategyAbi,
    answer: (fn, _a, st) => {
      if (fn === "tendTrigger") return st.strategy.tendReady === undefined ? new RevertWith("0x") : [st.strategy.tendReady, "0x"];
      return ({ totalAssets: st.strategy.totalAssets, estimatedAssets: st.strategy.totalAssets, aToken: st.strategy.aToken, vault: st.strategy.vault, isShutdown: st.strategy.shutdown, emergencyAdmin: st.strategy.emergencyAdmin } as Record<string, unknown>)[fn];
    },
  });
  add(V.hook!, {
    key: "hook",
    abi: hookAbi,
    answer: (fn, _a, st) => {
      const h = st.hook;
      switch (fn) {
        case "VAULT": return h.vault;
        case "GUARDIAN_MODULE": return h.guardianModule;
        case "TIMELOCK": return h.timelock;
        case "priceFeed": return h.priceFeed;
        case "sequencerFeed": return h.sequencerFeed;
        case "TESTNET_PROFILE": return h.testnetProfile;
        case "cap": return h.cap;
        case "launchUnpaused": return h.launchUnpaused;
        case "pausedUntil": return h.pausedUntil;
        case "pauseUsed": return h.pauseUsed;
        case "available_deposit_limit": return hookLimit(st);
      }
      throw new Error(`hook.${fn} not faked`);
    },
  });
  add(v2Cfg.hook.priceFeed, {
    key: "feed",
    abi: aggregatorV3Abi as Abi,
    answer: (fn, _a, st) => (fn === "decimals" ? st.feed.decimals : [st.feed.roundId, st.feed.answer, BigInt(st.now - st.feed.ageSeconds), BigInt(st.now - st.feed.ageSeconds), st.feed.answeredInRound]),
  });
  add(v2Cfg.hook.sequencerFeed, {
    key: "seq",
    abi: [...(aggregatorV3Abi as Abi), ...seqAbi] as Abi,
    answer: (fn, _a, st) => (fn === "isTestnetSequencerBypass" ? st.seq.bypass : [1n, st.seq.answer, BigInt(st.now - st.seq.startedAgoSeconds), BigInt(st.now - st.seq.updatedAgoSeconds), 1n]),
  });
  add(G.guardianModule, {
    key: "gm",
    abi: gmAbi,
    answer: (fn, _a, st) => {
      const g = st.guardianModule;
      return ({ VAULT: g.vault, TIMELOCK_48: g.tl48, TIMELOCK_72: g.tl72, guardian: g.guardian, hook: g.hook, hookSet: g.hookSet, closed: g.closed, twoKeyShutdown: g.twoKey, shutdownAt: g.shutdownAt, shutdownConfirmed: g.shutdownConfirmed } as Record<string, unknown>)[fn];
    },
  });
  add(G.allocatorGuard, {
    key: "ag",
    abi: agAbi,
    answer: (fn, a, st) => {
      const g = st.allocatorGuard;
      if (fn === "configs" && g.maxLossBps !== undefined) return new RawReturn(encodeAbiParameters([{ type: "bool" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [g.approved, g.capAbs, g.capBps, g.maxLossBps]));
      if (fn === "allocators" && (g.extraAllocators ?? []).map(lc).includes(lc(a[0] as string))) return true;
      if (fn === "allocators" && lc(a[0] as string) !== lc(G.allocator)) return false;
      if (fn === "movedThisEpoch") return g.movedThisEpoch ?? 0n;
      if (fn === "epochStart") return BigInt(st.now - (g.epochStartAgoSeconds ?? 3_600));
      if (fn === "lastMove") return g.lastMoveAgoSeconds == null ? 0n : BigInt(st.now - g.lastMoveAgoSeconds);
      return ({
        VAULT: g.vault,
        GUARDIAN_MODULE: g.guardianModule,
        TIMELOCK: g.timelock,
        allocators: g.allocatorEnabled,
        configs: [g.approved, g.capAbs, g.capBps],
        epochMoveBps: g.epochMoveBps,
        cooldown: g.cooldown,
        minIdleBps: g.minIdleBps,
      } as Record<string, unknown>)[fn];
    },
  });
  add(G.reporter, {
    key: "reporter",
    abi: repAbi,
    answer: (fn, a, st) => {
      if (fn === "reportStrategy" || fn === "reportVaultIdle" || fn === "tend") return reporterSim(fn, a, st);
      return fn === "VAULT" ? st.reporter.vault : fn === "lastVaultReport" ? st.reporter.lastVaultReport : st.reporter.lastReportAgoSeconds == null ? 0n : BigInt(st.now - st.reporter.lastReportAgoSeconds);
    },
  });
  add(G.roleManager, {
    key: "rm",
    abi: rmAbi,
    answer: (fn, _a, st) => {
      const r = st.roleManager;
      return ({ OWNER: r.owner, TIMELOCK_48: r.tl48, GUARDIAN_MODULE: r.guardianModule, ALLOCATOR_GUARD: r.allocatorGuard, REPORTER: r.reporter, vault: r.vault, accepted: r.accepted, launchRolesSet: r.launchRolesSet, closed: r.closed } as Record<string, unknown>)[fn];
    },
  });
  for (const id of ["tl48", "tl72"] as const) {
    const addr = id === "tl48" ? G.timelock48 : G.timelock72;
    add(addr, {
      key: id,
      abi: tlAbi,
      answer: (fn, a, st) => {
        if (fn === "getMinDelay") return st.timelocks[id].minDelay;
        if (fn === "floor") return st.timelocks[id].floor;
        const [role, who] = a as [Hex, string];
        const name = (Object.keys(ROLE_IDS) as RoleName[]).find((n) => ROLE_IDS[n] === role);
        return name ? rolesOf(id).has(roleKey(who, name)) : false;
      },
    });
  }
  if (s.creReceiver) {
    const r = s.creReceiver;
    add(r.address, { key: "receiver", abi: receiverAbi, answer: (fn) => ({ lastNonce: r.lastNonce, highestSeenNonce: r.highestSeenNonce, maxNonceGap: r.maxNonceGap, paused: r.paused, CHAIN_SELECTOR: r.chainSelector, STRATEGY: r.strategy, GUARD: r.guard } as Record<string, unknown>)[fn] });
  }
  if (s.trading) {
    const t = s.trading;
    add(t.address, {
      key: "trading",
      abi: tradingAbi,
      answer: (fn, a) => {
        if (fn === "getPositionState") return t.position;
        if (fn === "limits") return [t.limits.maxTradeAbs, t.limits.turnoverAbs, t.limits.maxExposureBps, t.limits.cooldown, t.limits.maxSlippageBps, t.limits.maxDrawdownBps, t.limits.ethStaleAfter, t.limits.usdcStaleAfter];
        if (fn === "isShutdown") return t.shutdown;
        return t.traders.map(lc).includes(lc(a[0] as string));
      },
    });
  }
  if (s.ethFeed) {
    const f = s.ethFeed;
    add(ETH_USD_FEED_BASE_SEPOLIA, { key: "ethFeed", abi: aggregatorV3Abi as Abi, answer: (fn, _a, st) => (fn === "decimals" ? f.decimals : [7n, f.answer, BigInt(st.now - f.ageSeconds), BigInt(st.now - f.ageSeconds), 7n]) });
  }
  add(v2Cfg.multicall3, { key: "multicall", abi: mcAbi, answer: (fn, _a, st) => (fn === "getBlockNumber" ? st.blockNumber : BigInt(st.now)) });
  return m;
}

/** Answer one aggregate3 call for the v2 profile. Unknown targets/selectors revert, like a missing function. */
export function answerV2(calls: readonly Call[], state: V2State): CallResult[] {
  if (state.down) throw new Error(state.down);
  const map = contracts(state);
  return calls.map((c): CallResult => {
    const h = map.get(lc(c.target));
    if (!h) return { success: true, returnData: "0x" }; // an account with no code
    let fn: string;
    let args: readonly unknown[];
    try {
      const d = decodeFunctionData({ abi: h.abi, data: c.callData });
      fn = d.functionName;
      args = d.args ?? [];
    } catch {
      return { success: false, returnData: "0x" }; // selector not in the ABI: the real contract reverts
    }
    if (state.revert.includes(`${h.key}.${fn}`)) return { success: false, returnData: "0x" };
    const value = h.answer(fn, args, state);
    if (value instanceof RevertWith) return { success: false, returnData: value.data };
    if (value instanceof RawReturn) return { success: true, returnData: value.data };
    return { success: true, returnData: encodeFunctionResult({ abi: h.abi, functionName: fn, result: value } as never) };
  });
}

/** Targets the v2 fake serves (the fake chain uses this to route a multicall to it). */
export const V2_TARGETS = new Set([V.vault, V.hook!, V.strategy!, G.roleManager, G.timelock48, G.timelock72, v2Cfg.hook.sequencerFeed].map(lc));
export const isV2Call = (calls: readonly Call[]) => calls.some((c) => V2_TARGETS.has(lc(c.target)));

export const v2Reply = (calls: readonly Call[], state: V2State): Hex => aggregate3Reply(answerV2(calls, state));
export { multicall3Abi };
