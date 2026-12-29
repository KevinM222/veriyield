/**
 * Shadow mainnet: re-price each testnet fill at the Base mainnet USDC/WETH 0.05% pool.
 * Approximation: current QuoterV2 on mainnet (or slot0) for the same amountIn and direction.
 * This is not a historical fill at the original block; it answers "what would this size get on mainnet now?"
 */
import { usdcToDecimal } from './units.js';
import { computePnl, equityUsdc } from './pnl.js';

export const SHADOW_APPROXIMATION =
  'Each testnet fill is re-priced with QuoterV2 on Base mainnet at the current block for the same tokenIn, tokenOut, amountIn and 0.05% fee. slot0 mid-price is the fallback when the quoter reverts. This is a current-liquidity approximation, not a historical archive quote at the fill timestamp.';

export function shadowFill({ amountIn, tokenInIsUsdc, mainnetQuoteOut, testnetAmountOut }) {
  const quote = mainnetQuoteOut == null ? null : BigInt(mainnetQuoteOut);
  const testnet = testnetAmountOut == null ? null : BigInt(testnetAmountOut);
  return {
    amountIn: BigInt(amountIn).toString(),
    tokenInIsUsdc: Boolean(tokenInIsUsdc),
    testnetAmountOut: testnet == null ? null : testnet.toString(),
    shadowAmountOut: quote == null ? null : quote.toString(),
    reproduced: quote != null && testnet != null ? quote : null,
  };
}

export function shadowEquityFromFills({ startUsdc, fills, ethUsdAnswer, usdcUsdAnswer }) {
  let usdc = BigInt(startUsdc);
  let weth = 0n;
  for (const f of fills ?? []) {
    const inn = BigInt(f.amountIn);
    const out = f.shadowAmountOut == null ? null : BigInt(f.shadowAmountOut);
    if (out == null) continue;
    if (f.tokenInIsUsdc) {
      usdc -= inn;
      weth += out;
    } else {
      weth -= inn;
      usdc += out;
    }
  }
  return equityUsdc({ usdcUnits: usdc, wethWei: weth, ethUsdAnswer, usdcUsdAnswer });
}

export function labelTestnetArtifact({ testnetPnl, shadowPnl }) {
  if (testnetPnl == null) return { artifact: null, label: null };
  const t = BigInt(testnetPnl);
  const s = shadowPnl == null ? null : BigInt(shadowPnl);
  if (s == null) return { artifact: null, label: null };
  const extra = t - s;
  if (extra > 0n && t > 0n) {
    return { artifact: extra, label: 'testnet artifact', detail: 'testnet-only gains not reproduced by the mainnet shadow quote' };
  }
  return { artifact: extra > 0n ? extra : 0n, label: extra > 0n ? 'testnet artifact' : null };
}

export function aaveHoldBenchmark({ principalUsdc, startIndex, currentIndex }) {
  const p = BigInt(principalUsdc);
  if (startIndex == null || currentIndex == null || BigInt(startIndex) === 0n) {
    return { equity: p, pnl: 0n, note: 'Aave liquidity index unavailable; benchmark holds principal flat' };
  }
  const equity = (p * BigInt(currentIndex)) / BigInt(startIndex);
  return { equity, pnl: equity - p, note: 'principal marked by the Aave USDC liquidity index over the same window' };
}

export function shadowReport({ testnetPnl, shadowPnl, aavePnl }) {
  const artifact = labelTestnetArtifact({ testnetPnl, shadowPnl });
  return {
    approximation: SHADOW_APPROXIMATION,
    testnetPnlUsdc: testnetPnl == null ? null : usdcToDecimal(testnetPnl),
    shadowPnlUsdc: shadowPnl == null ? null : usdcToDecimal(shadowPnl),
    aaveHoldPnlUsdc: aavePnl == null ? null : usdcToDecimal(aavePnl),
    testnetArtifactUsdc: artifact.artifact == null ? null : usdcToDecimal(artifact.artifact),
    testnetArtifactLabel: artifact.label,
  };
}

export { computePnl };
