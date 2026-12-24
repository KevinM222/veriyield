// Priority-fee estimate for a version-0 transaction:
// fee lamports = ceil(microLamportsPerComputeUnit * computeUnitLimit / 1_000_000).

const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;

export function priorityFeeLamports(microLamportsPerComputeUnit, computeUnitLimit) {
  const price = asNonNegInt(microLamportsPerComputeUnit);
  const limit = asNonNegInt(computeUnitLimit);
  if (price == null || limit == null) return null;
  if (price === 0n || limit === 0n) return 0;
  return Number((price * limit + MICRO_LAMPORTS_PER_LAMPORT - 1n) / MICRO_LAMPORTS_PER_LAMPORT);
}

export function estimatePriorityFee(recentFees, computeUnitLimit) {
  const price = percentileFee(recentFees, 75);
  const lamports = priorityFeeLamports(price ?? 0, computeUnitLimit);
  if (lamports == null) return null;
  return {
    microLamportsPerComputeUnit: price ?? 0,
    computeUnitLimit: Number(asNonNegInt(computeUnitLimit)),
    estimatedLamports: lamports,
  };
}

// legacy/v0: price is micro-lamports per CU, fee = ceil(price * limit / 1e6).
// v1: the fee is an absolute lamport total. Convert the v0 estimate so the
// review shows a comparable amount, then set that total on the v1 message.
export function estimatePriorityFeeForVersion(version, recentFees, computeUnitLimit) {
  const base = estimatePriorityFee(recentFees, computeUnitLimit);
  if (!base) return null;
  if (version === 1 || version === '1') {
    return {
      version: 1,
      kind: 'absolute-lamports',
      priorityFeeLamports: base.estimatedLamports,
      computeUnitLimit: base.computeUnitLimit,
      estimatedLamports: base.estimatedLamports,
    };
  }
  return {
    version: version === 'legacy' ? 'legacy' : 0,
    kind: 'price-per-cu',
    microLamportsPerComputeUnit: base.microLamportsPerComputeUnit,
    computeUnitLimit: base.computeUnitLimit,
    estimatedLamports: base.estimatedLamports,
  };
}

export function percentileFee(recentFees, percentile) {
  if (!Array.isArray(recentFees) || recentFees.length === 0) return 0;
  const values = [];
  for (const row of recentFees) {
    const fee = asNonNegInt(row?.prioritizationFee ?? row);
    if (fee != null) values.push(fee);
  }
  if (values.length === 0) return 0;
  values.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const pct = Number.isFinite(percentile) ? Math.min(100, Math.max(0, percentile)) : 75;
  const index = Math.min(values.length - 1, Math.ceil((pct / 100) * values.length) - 1);
  return Number(values[Math.max(0, index)]);
}

function asNonNegInt(value) {
  if (typeof value === 'bigint') return value < 0n ? null : value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}
