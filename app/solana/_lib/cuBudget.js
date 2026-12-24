// Suggested compute-unit limit from a simulation result.
// The margin is 15 percent, rounded up, and never above the runtime maximum.

export const CU_MARGIN_NUMERATOR = 115n;
export const CU_MARGIN_DENOMINATOR = 100n;
export const MAX_COMPUTE_UNITS = 1_400_000;

export function suggestedComputeUnitLimit(unitsConsumed) {
  const used = asUnits(unitsConsumed);
  if (used == null) return null;
  const padded = (used * CU_MARGIN_NUMERATOR + CU_MARGIN_DENOMINATOR - 1n) / CU_MARGIN_DENOMINATOR;
  const capped = padded > BigInt(MAX_COMPUTE_UNITS) ? BigInt(MAX_COMPUTE_UNITS) : padded;
  return Number(capped);
}

function asUnits(value) {
  if (typeof value === 'bigint') {
    if (value < 0n) return null;
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}
