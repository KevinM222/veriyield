/**
 * Flow reconciliation for the Base Sepolia vault: checks that a deposit / withdraw cycle leaves the
 * books, the real token balances and the share maths consistent, and that the read itself is fresh.
 * One extra isolated Multicall3 aggregate3 read (13 sub-calls). Read-only; no events are needed
 * (TestnetVault emits no Deposit/Withdraw events) and no state is kept between runs.
 *
 * Every function below exists in contracts/src/testnet/TestnetVault.sol, the ERC20 standard, or
 * Multicall3 itself, and was confirmed live via eth_call on https://sepolia.base.org.
 * Not re-checked here because other checks already cover it: backing vs booked totalAssets
 * (vault-backing), share-price band (vault-totals-share-price), deposit-cap use (deposit-capacity),
 * idle floor (allocator-idle-floor). totalAssets == totalIdle + totalDebt is true by construction
 * in TestnetVault (totalAssets() returns idle + debt), so it is not a useful check either.
 */
import { type Hex, decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { FlowConfig, SepoliaConfig } from "./config";
import { type Call, type CallResult, errorText } from "./multicall";
import type { CheckEntry } from "./report";

const vaultAbi = parseAbi([
  "function totalAssets() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function totalIdle() view returns (uint256)",
  "function pricePerShare() view returns (uint256)",
  "function convertToAssets(uint256) view returns (uint256)",
  "function convertToShares(uint256) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
]);
const strategyAbi = parseAbi(["function totalAssets() view returns (uint256)"]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
/** Multicall3 reports the block it executes in, so every run says which block it read. */
const multicallAbi = parseAbi([
  "function getBlockNumber() view returns (uint256)",
  "function getCurrentBlockTimestamp() view returns (uint256)",
]);

/** One whole share at the vault's 6 decimals. decimals() is read and checked against this. */
export const ONE_SHARE = 1_000_000n;
const DEAD = "0x000000000000000000000000000000000000dEaD" as const;

/**
 * Aave USDC rounding can leave idle + strategy-withdrawable a few units short of
 * the booked withdrawal target. Live `/api/chainlink-status` on main saw Sepolia
 * 3,009.97 vs 3,010.00 USDC (0.03 short) and Sepolia v2 59.9997 vs 60.0002
 * (0.0005 short). Tolerance is `max(1 USDC unit, 0.01% of required)`:
 * 0.01% of 3,010 USDC is 0.301 USDC, so those dust gaps pass, while a real
 * 1 USDC shortfall on that vault still warns. 1 unit covers 6-decimal dust
 * when 0.01% of a tiny vault would otherwise round to 0.
 */
export const WITHDRAW_LIQUIDITY_DUST_BPS = 1n;
export const WITHDRAW_LIQUIDITY_MIN_DUST_UNITS = 1n;

export function withdrawLiquidityTolerance(required: bigint): bigint {
  const pct = (required * WITHDRAW_LIQUIDITY_DUST_BPS) / 10_000n;
  return pct > WITHDRAW_LIQUIDITY_MIN_DUST_UNITS ? pct : WITHDRAW_LIQUIDITY_MIN_DUST_UNITS;
}

type Ctx = { cfg: SepoliaConfig; f: FlowConfig };
type Spec = { key: string; target: (c: Ctx) => `0x${string}`; abi: ReturnType<typeof parseAbi>; fn: string; args?: (c: Ctx) => unknown[] };
const vault = (c: Ctx) => c.cfg.vault.vault as `0x${string}`;
const usdc = (c: Ctx) => c.cfg.vault.expectedAsset as `0x${string}`;
const mc = (c: Ctx) => c.cfg.multicall3 as `0x${string}`;

/** Order is the multicall order; decodeFlow looks results up by key. */
const SPECS: Spec[] = [
  { key: "totalAssets", target: vault, abi: vaultAbi, fn: "totalAssets" },
  { key: "totalSupply", target: vault, abi: vaultAbi, fn: "totalSupply" },
  { key: "totalIdle", target: vault, abi: vaultAbi, fn: "totalIdle" },
  { key: "pricePerShare", target: vault, abi: vaultAbi, fn: "pricePerShare" },
  { key: "convertToAssets", target: vault, abi: vaultAbi, fn: "convertToAssets", args: () => [ONE_SHARE] },
  { key: "convertToShares", target: vault, abi: vaultAbi, fn: "convertToShares", args: () => [ONE_SHARE] },
  { key: "vaultDecimals", target: vault, abi: vaultAbi, fn: "decimals" },
  { key: "deadShares", target: vault, abi: vaultAbi, fn: "balanceOf", args: () => [DEAD] },
  { key: "vaultCash", target: usdc, abi: erc20Abi, fn: "balanceOf", args: (c) => [vault(c)] },
  { key: "strategyAssets", target: (c) => c.cfg.vault.strategy as `0x${string}`, abi: strategyAbi, fn: "totalAssets" },
  // Aave V3 keeps the underlying USDC inside the aToken contract: that balance is what can be withdrawn right now.
  { key: "aaveLiquidity", target: usdc, abi: erc20Abi, fn: "balanceOf", args: (c) => [c.cfg.vault.aUsdc as `0x${string}`] },
  { key: "blockNumber", target: mc, abi: multicallAbi, fn: "getBlockNumber" },
  { key: "blockTimestamp", target: mc, abi: multicallAbi, fn: "getCurrentBlockTimestamp" },
];

export const FLOW_KEYS = SPECS.map((s) => s.key);

export function flowContext(cfg: SepoliaConfig): Ctx | null {
  if (!cfg.flow || !cfg.vault.strategy || !cfg.vault.aUsdc) return null;
  return { cfg, f: cfg.flow };
}

export function flowCalls(cfg: SepoliaConfig): Call[] {
  const c = flowContext(cfg);
  if (!c) return [];
  return SPECS.map((s) => ({
    target: s.target(c),
    callData: encodeFunctionData({ abi: s.abi, functionName: s.fn, args: s.args?.(c) ?? [] } as never),
  }));
}

export type FlowReads = { values: Record<string, unknown>; errors: Record<string, string> };

/** Decode each sub-result on its own; `results === null` means the whole multicall failed. */
export function decodeFlow(results: CallResult[] | null, error?: string): FlowReads {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  if (!results) {
    for (const k of FLOW_KEYS) errors[k] = `multicall failed: ${error ?? "unknown error"}`;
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

const big = (v: unknown): bigint | null => (typeof v === "bigint" ? v : null);
const abs = (a: bigint) => (a < 0n ? -a : a);
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const usd = (units: bigint) => `${(Number(units) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 })} USDC`;

/** First error among the named reads, formatted for a failed check. */
const readErr = (r: FlowReads, keys: string[]) => {
  const e = keys.map((k) => (r.errors[k] ? `${k}: ${r.errors[k]}` : "")).filter(Boolean);
  return e.length ? e.join("; ") : null;
};
const unreadable = (name: string, severity: CheckEntry["severity"], err: string): CheckEntry => ({
  name,
  status: "fail",
  severity,
  detail: `could not read (${err})`,
});

export function flowChecks(cfg: SepoliaConfig, r: FlowReads, nowSeconds: number): CheckEntry[] {
  const c = flowContext(cfg);
  if (!c) return [];
  const f = c.f;
  const out: CheckEntry[] = [];
  const v = (k: string) => big(r.values[k]);

  // 1. Booked idle must be real cash. A shortfall means USDC left the vault without being booked.
  {
    const need = ["totalIdle", "vaultCash"];
    const err = readErr(r, need);
    const idle = v("totalIdle");
    const cash = v("vaultCash");
    if (err || idle == null || cash == null) {
      out.push(unreadable("vault-idle-cash-shortfall", "critical", err ?? "missing value"));
      out.push(unreadable("vault-idle-cash-surplus", "warning", err ?? "missing value"));
    } else {
      const short = idle - cash;
      out.push({
        name: "vault-idle-cash-shortfall",
        status: short > BigInt(f.cashShortfallToleranceUnits) ? "fail" : "pass",
        severity: "critical",
        detail:
          short > BigInt(f.cashShortfallToleranceUnits)
            ? `booked idle ${idle} units but the vault holds only ${cash} units of USDC: ${short} units missing (tolerance ${f.cashShortfallToleranceUnits})`
            : `booked idle ${idle} units, USDC held by the vault ${cash} units (${cash >= idle ? "covered" : `${short} unit(s) short, within tolerance ${f.cashShortfallToleranceUnits}`})`,
      });
      const extra = cash - idle;
      out.push({
        name: "vault-idle-cash-surplus",
        status: extra > BigInt(f.cashSurplusWarnUnits) ? "fail" : "pass",
        severity: "warning",
        detail:
          extra > BigInt(f.cashSurplusWarnUnits)
            ? `the vault holds ${extra} units (${usd(extra)}) of USDC that are not booked as idle (direct transfer / donation?); warn above ${f.cashSurplusWarnUnits} units`
            : `unbooked USDC in the vault ${extra > 0n ? extra : 0n} units (warn above ${f.cashSurplusWarnUnits})`,
      });
    }
  }

  // 2. The vault's own conversion functions must agree with its totals (rounding only).
  {
    const need = ["totalAssets", "totalSupply", "pricePerShare", "convertToAssets", "convertToShares", "vaultDecimals", "deadShares"];
    const err = readErr(r, need);
    const assets = v("totalAssets");
    const supply = v("totalSupply");
    const pps = v("pricePerShare");
    const toAssets = v("convertToAssets");
    const toShares = v("convertToShares");
    const dec = r.values.vaultDecimals;
    const dead = v("deadShares");
    if (err || assets == null || supply == null || pps == null || toAssets == null || toShares == null || dead == null) {
      out.push(unreadable("vault-conversion-consistency", "critical", err ?? "missing value"));
    } else {
      const tol = BigInt(f.conversionToleranceUnits);
      const problems: string[] = [];
      if (Number(dec) !== 6) problems.push(`vault decimals() is ${String(dec)}, the probe assumes 6`);
      const expectPps = supply === 0n ? ONE_SHARE : (assets * ONE_SHARE) / supply;
      const expectAssets = supply === 0n ? ONE_SHARE : (ONE_SHARE * assets) / supply;
      const expectShares = supply === 0n || assets === 0n ? ONE_SHARE : (ONE_SHARE * supply) / assets;
      if (abs(pps - expectPps) > tol) problems.push(`pricePerShare() ${pps} vs totals ${expectPps}`);
      if (abs(toAssets - expectAssets) > tol) problems.push(`convertToAssets(1 share) ${toAssets} vs totals ${expectAssets}`);
      if (abs(toShares - expectShares) > tol) problems.push(`convertToShares(1 unit) ${toShares} vs totals ${expectShares}`);
      if (dead > supply) problems.push(`dead-address shares ${dead} exceed totalSupply ${supply}`);
      const userShares = supply > dead ? supply - dead : 0n;
      const userAssets = supply === 0n ? 0n : (userShares * assets) / supply;
      out.push({
        name: "vault-conversion-consistency",
        status: problems.length ? "fail" : "pass",
        severity: "critical",
        detail: problems.length
          ? `${problems.join("; ")} (tolerance ${f.conversionToleranceUnits} unit)`
          : `pricePerShare ${pps}, convertToAssets(1 share) ${toAssets}, convertToShares(1 unit) ${toShares} all match totals; non-seed holders own ${userShares} shares = ${userAssets} units (${usd(userAssets)})`,
      });
    }
  }

  // 3. The locked seed shares (minted to 0x…dEaD at launch) must still be there.
  {
    const err = readErr(r, ["deadShares", "totalSupply"]);
    const dead = v("deadShares");
    const supply = v("totalSupply");
    if (err || dead == null || supply == null) out.push(unreadable("seed-shares-locked", "warning", err ?? "missing value"));
    else {
      const ok = dead >= BigInt(f.seedSharesMin);
      out.push({
        name: "seed-shares-locked",
        status: ok ? "pass" : "fail",
        severity: "warning",
        detail: ok
          ? `${dead} seed shares locked at the dead address (min ${f.seedSharesMin}); ${supply === 0n ? 0 : Number((dead * 10_000n) / supply) / 100}% of supply`
          : `only ${dead} shares at the dead address, expected at least ${f.seedSharesMin}: the first-depositor protection is weaker than configured`,
      });
    }
  }

  // 4. Could one configured-size withdrawal be paid now? Idle cash first, then what Aave can return.
  {
    const need = ["totalAssets", "vaultCash", "totalIdle", "strategyAssets", "aaveLiquidity"];
    const err = readErr(r, need);
    const assets = v("totalAssets");
    const cash = v("vaultCash");
    const idle = v("totalIdle");
    const strat = v("strategyAssets");
    const liq = v("aaveLiquidity");
    if (err || assets == null || cash == null || idle == null || strat == null || liq == null) {
      out.push(unreadable("withdraw-liquidity", "warning", err ?? "missing value"));
    } else {
      const want = min(BigInt(f.maxSingleWithdrawalUnits), assets);
      const instant = min(cash, idle);
      const pullable = min(strat, liq);
      const reachable = instant + pullable;
      const fromStrategy = want > instant ? want - instant : 0n;
      const dust = withdrawLiquidityTolerance(want);
      const ok = reachable + dust >= want;
      out.push({
        name: "withdraw-liquidity",
        status: ok ? "pass" : "fail",
        severity: "warning",
        detail: ok
          ? `a ${usd(want)} withdrawal is covered: ${usd(instant)} idle${fromStrategy > 0n ? ` + ${usd(fromStrategy)} pulled from the strategy (Aave liquidity ${usd(liq)})` : " (no strategy pull needed)"}${reachable < want ? ` (short ${want - reachable} units, within dust tolerance ${dust})` : ""}`
          : `a ${usd(want)} withdrawal is NOT covered: idle ${usd(instant)} + strategy pullable ${usd(pullable)} (strategy ${usd(strat)}, Aave liquidity ${usd(liq)}) = ${usd(reachable)} (dust tolerance ${dust} units)`,
      });
    }
  }

  // 5. How old is the block this run read? Finalized reads on Base lag by ~20+ minutes.
  {
    const err = readErr(r, ["blockNumber", "blockTimestamp"]);
    const bn = v("blockNumber");
    const ts = v("blockTimestamp");
    if (err || bn == null || ts == null) out.push(unreadable("read-lag", "warning", err ?? "missing value"));
    else {
      const lag = nowSeconds - Number(ts);
      const ok = lag <= f.maxReadLagSeconds;
      out.push({
        name: "read-lag",
        status: ok ? "pass" : "fail",
        severity: "warning",
        detail: `read at ${cfg.readBlock ?? "finalized"} block ${bn}, ${lag}s old (max ${f.maxReadLagSeconds}s)${ok ? "" : ": flows newer than this are not visible to this run"}`,
      });
    }
  }
  return out;
}
