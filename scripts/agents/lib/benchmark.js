/**
 * Aave hold benchmark with funding time-weighted by the liquidity index at each flow block.
 * A flow earns index growth only from its own block to the period end.
 */
export function timeWeightedAave({ startEquity, startIndex, endIndex, flows }) {
  const start = BigInt(startEquity ?? 0);
  const i0 = BigInt(startIndex ?? 0);
  const i1 = BigInt(endIndex ?? 0);
  if (i0 === 0n || i1 === 0n) return { equity: null, pnl: null, reason: 'Aave index unavailable' };
  let endValue = (start * i1) / i0;
  let net = 0n;
  for (const f of flows ?? []) {
    const amt = BigInt(f.amount);
    const idx = BigInt(f.index ?? 0);
    if (idx === 0n) return { equity: null, pnl: null, reason: 'flow index unavailable' };
    const grown = (amt * i1) / idx;
    if (f.direction === 'in') {
      endValue += grown;
      net += amt;
    } else {
      endValue -= grown;
      net -= amt;
    }
  }
  return { equity: endValue, pnl: endValue - start - net, reason: null };
}
