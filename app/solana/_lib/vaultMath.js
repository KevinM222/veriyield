const VIRTUAL_SHARES = 1000n;
const VIRTUAL_ASSETS = 1n;

export function convertToShares(assets, totalAssets, totalShares) {
  if (assets <= 0n) return 0n;
  return (assets * (totalShares + VIRTUAL_SHARES)) / (totalAssets + VIRTUAL_ASSETS);
}

export function convertToAssets(shares, totalAssets, totalShares) {
  if (shares <= 0n) return 0n;
  return (shares * (totalAssets + VIRTUAL_ASSETS)) / (totalShares + VIRTUAL_SHARES);
}

export function convertToSharesUp(assets, totalAssets, totalShares) {
  if (assets <= 0n) return 0n;
  const numerator = assets * (totalShares + VIRTUAL_SHARES);
  const denominator = totalAssets + VIRTUAL_ASSETS;
  return (numerator + denominator - 1n) / denominator;
}

export function applySlippageDown(amount, bps = 50n) {
  return (amount * (10_000n - bps)) / 10_000n;
}

export function applySlippageUp(amount, bps = 50n) {
  return (amount * (10_000n + bps) + 9_999n) / 10_000n;
}

export function ctokensToLiquidity(ctokens, totalLiquidity, collateralSupply) {
  if (ctokens === 0n) return 0n;
  if (collateralSupply === 0n || totalLiquidity === 0n) return ctokens;
  return (ctokens * totalLiquidity) / collateralSupply;
}
