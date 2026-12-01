/**
 * Pure verification logic for the CRE peg/rate workflow.
 * No I/O, no CRE SDK — unit-tested independently of simulation.
 */

export const RAY = 10n ** 27n;
export const SECONDS_PER_YEAR = 31_536_000n;
export const DEFAULT_PEG = 1;

export type Bounds = { min: number; max: number };

export function asBigInt(value: unknown): bigint | null {
  if (value == null || value === "") return null;
  try {
    return BigInt(value as string | number | bigint);
  } catch {
    return null;
  }
}

/** Convert a signed Chainlink answer into a finite number, or null. */
export function scaleAnswer(answer: unknown, decimals: unknown): number | null {
  const ans = asBigInt(answer);
  const dec = Number(decimals);
  if (ans == null || !Number.isInteger(dec) || dec < 0 || dec > 36) return null;
  const negative = ans < 0n;
  const raw = negative ? -ans : ans;
  const str = raw.toString().padStart(dec + 1, "0");
  const whole = dec === 0 ? str : str.slice(0, str.length - dec);
  const frac = dec === 0 ? "" : str.slice(str.length - dec);
  const num = Number(dec === 0 ? `${negative ? "-" : ""}${whole}` : `${negative ? "-" : ""}${whole}.${frac}`);
  return Number.isFinite(num) ? num : null;
}

/** (price - peg) / peg. 0 means exactly on peg. */
export function pegDeviation(price: number, peg = DEFAULT_PEG): number | null {
  if (!Number.isFinite(price) || !Number.isFinite(peg) || peg === 0) return null;
  return (price - peg) / peg;
}

export function checkPeg(price: number | null, bounds: Bounds, peg = DEFAULT_PEG) {
  if (price == null || !Number.isFinite(price) || price <= 0) {
    return { status: "fail" as const, inBand: false, price, deviation: null as number | null, deviationBps: null as number | null };
  }
  const deviation = pegDeviation(price, peg);
  if (deviation == null) {
    return { status: "fail" as const, inBand: false, price, deviation: null, deviationBps: null };
  }
  const inBand = price >= bounds.min && price <= bounds.max;
  return {
    status: inBand ? ("pass" as const) : ("fail" as const),
    inBand,
    price,
    deviation,
    deviationBps: deviation * 10_000,
  };
}

/** Aave liquidityRate (ray) -> compounded supply APY as a decimal (0.0513 = 5.13%). */
export function rayToSupplyApy(liquidityRate: unknown): number | null {
  const rate = asBigInt(liquidityRate);
  if (rate == null || rate < 0n) return null;
  if (rate === 0n) return 0;
  const apr = Number(rate) / Number(RAY);
  if (!Number.isFinite(apr)) return null;
  const seconds = Number(SECONDS_PER_YEAR);
  const apy = (1 + apr / seconds) ** seconds - 1;
  return Number.isFinite(apy) ? apy : null;
}

export function checkSupplyApy(apy: number | null, bounds: Bounds) {
  if (apy == null || !Number.isFinite(apy)) {
    return { status: "fail" as const, inBounds: false, apy, apyPercent: null as number | null };
  }
  const inBounds = apy >= bounds.min && apy <= bounds.max;
  return {
    status: inBounds ? ("pass" as const) : ("fail" as const),
    inBounds,
    apy,
    apyPercent: apy * 100,
  };
}

export function checkFreshness(updatedAt: unknown, nowSeconds: unknown, maxAgeSeconds: unknown) {
  const updated = asBigInt(updatedAt);
  const now = asBigInt(nowSeconds);
  const maxAge = asBigInt(maxAgeSeconds);
  if (updated == null || now == null || maxAge == null || updated === 0n || maxAge < 0n) {
    return { status: "fail" as const, stale: true, ageSeconds: null as number | null };
  }
  // Allow 60s of clock skew so a slightly-future updatedAt is not treated as invalid.
  if (updated > now + 60n) {
    return { status: "fail" as const, stale: true, ageSeconds: null };
  }
  const age = updated > now ? 0n : now - updated;
  const stale = age > maxAge;
  return {
    status: stale ? ("fail" as const) : ("pass" as const),
    stale,
    ageSeconds: Number(age),
  };
}

export type VerificationInputs = {
  answer: unknown;
  decimals: unknown;
  updatedAt: unknown;
  nowSeconds: unknown;
  liquidityRate: unknown;
  pegMin: number;
  pegMax: number;
  apyMin: number;
  apyMax: number;
  maxAgeSeconds: number;
};

export type VerificationReport = {
  ok: boolean;
  verdict: "pass" | "fail";
  peg: ReturnType<typeof checkPeg>;
  rate: ReturnType<typeof checkSupplyApy>;
  freshness: ReturnType<typeof checkFreshness>;
};

export function buildReport(input: VerificationInputs): VerificationReport {
  const price = scaleAnswer(input.answer, input.decimals);
  const peg = checkPeg(price, { min: input.pegMin, max: input.pegMax });
  const apy = rayToSupplyApy(input.liquidityRate);
  const rate = checkSupplyApy(apy, { min: input.apyMin, max: input.apyMax });
  const freshness = checkFreshness(input.updatedAt, input.nowSeconds, input.maxAgeSeconds);
  const ok = peg.status === "pass" && rate.status === "pass" && freshness.status === "pass";
  return { ok, verdict: ok ? "pass" : "fail", peg, rate, freshness };
}
