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
