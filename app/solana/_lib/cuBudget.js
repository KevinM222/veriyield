// Suggested compute-unit limit from a simulation result.
// The margin is 15 percent, rounded up, and never above the runtime maximum.

export const CU_MARGIN_NUMERATOR = 115n;
export const CU_MARGIN_DENOMINATOR = 100n;
export const MAX_COMPUTE_UNITS = 1_400_000;
// SetComputeUnitLimit and SetComputeUnitPrice each cost about 150 CU. A 15%
// margin on a small transfer can be less than that, so keep a floor as well.
export const CU_BUDGET_INSTRUCTION_PAD = 600;
export const LOADED_ACCOUNTS_PAGE_BYTES = 32 * 1024;
export const MAX_LOADED_ACCOUNTS_DATA_BYTES = 64 * 1024 * 1024;

export function suggestedComputeUnitLimit(unitsConsumed) {
  const used = asUnits(unitsConsumed);
  if (used == null) return null;
  const padded = (used * CU_MARGIN_NUMERATOR + CU_MARGIN_DENOMINATOR - 1n) / CU_MARGIN_DENOMINATOR;
  const capped = padded > BigInt(MAX_COMPUTE_UNITS) ? BigInt(MAX_COMPUTE_UNITS) : padded;
  return Number(capped);
}

export function computeUnitLimitForSend(unitsConsumed) {
  const suggested = suggestedComputeUnitLimit(unitsConsumed);
  const used = asUnits(unitsConsumed);
  if (suggested == null || used == null) return null;
  const padded = Number(used) + CU_BUDGET_INSTRUCTION_PAD;
  const chosen = Math.max(suggested, padded);
  return chosen > MAX_COMPUTE_UNITS ? MAX_COMPUTE_UNITS : chosen;
}

// Official v1 guidance: round the simulated loaded-accounts size up to the next
// 32 KiB page. Headroom below that boundary is free in the block cost model.
export function suggestedLoadedAccountsDataSize(bytes) {
  const used = asUnits(bytes);
  if (used == null) return null;
  if (used === 0n) return LOADED_ACCOUNTS_PAGE_BYTES;
  const page = BigInt(LOADED_ACCOUNTS_PAGE_BYTES);
  const rounded = ((used + page - 1n) / page) * page;
  const capped = rounded > BigInt(MAX_LOADED_ACCOUNTS_DATA_BYTES)
    ? BigInt(MAX_LOADED_ACCOUNTS_DATA_BYTES)
    : rounded;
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
