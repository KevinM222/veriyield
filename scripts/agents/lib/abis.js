import { parseAbi } from 'viem';

export const vaultAbi = parseAbi([
  'function totalAssets() view returns (uint256)',
  'function totalIdle() view returns (uint256)',
  'function isShutdown() view returns (bool)',
  'function asset() view returns (address)',
  'function strategies(address) view returns (uint256 activation, uint256 last_report, uint256 current_debt, uint256 max_debt)',
]);

export const strategyAbi = parseAbi([
  'function estimatedAssets() view returns (uint256)',
  'function isShutdown() view returns (bool)',
  'function totalAssets() view returns (uint256)',
  'function emergencyAdmin() view returns (address)',
]);

export const guardAbi = parseAbi([
  'function configs(address) view returns (bool approved, uint256 capAbs, uint256 capBps, uint256 maxLossBps)',
  'function epochMoveBps() view returns (uint256)',
  'function cooldown() view returns (uint256)',
  'function minIdleBps() view returns (uint256)',
  'function movedThisEpoch() view returns (uint256)',
  'function epochStart() view returns (uint256)',
  'function lastMove(address) view returns (uint256)',
  'function allocators(address) view returns (bool)',
  'function setTargetDebt(address strategy, uint256 targetDebt, uint256 maxLossBps)',
  'function VAULT() view returns (address)',
]);

export const keeperAbi = parseAbi([
  'function preview() view returns (bool canReport, bool canAllocate, uint256 currentDebt, uint256 targetDebt, bytes32 reportSkip, bytes32 allocateSkip)',
  'function vault() view returns (address)',
  'function strategy() view returns (address)',
  'function guard() view returns (address)',
  'function reporter() view returns (address)',
]);

export const feedAbi = parseAbi([
  'function decimals() view returns (uint8)',
  'function description() view returns (string)',
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
]);

export const hookAbi = parseAbi([
  'function cap() view returns (uint256)',
  'function launchUnpaused() view returns (bool)',
  'function pausedUntil() view returns (uint256)',
  'function pauseUsed() view returns (uint256)',
]);

export const guardianAbi = parseAbi(['function guardian() view returns (address)']);
export const seqAbi = parseAbi(['function isTestnetSequencerBypass() view returns (bool)']);

export const tradingAbi = parseAbi([
  'struct PositionState { uint256 idleUsdc; uint256 heldWeth; uint256 oracleNav; uint256 remainingTurnover; uint256 nextTradeTime; uint256 highWaterMark; bool breakerTripped; }',
  'function getPositionState() view returns (PositionState)',
  'function limits() view returns (uint256 maxTradeAbs, uint256 turnoverAbs, uint256 maxExposureBps, uint256 cooldown, uint256 maxSlippageBps, uint256 maxDrawdownBps, uint256 ethStaleAfter, uint256 usdcStaleAfter)',
  'function isShutdown() view returns (bool)',
  'function isTrader(address) view returns (bool)',
  'function executeTrade(bytes32 intentId, address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint24 poolFee, uint256 deadline) returns (uint256)',
  'function flattenToUSDC(bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee, uint256 deadline) returns (uint256)',
]);

export const quoterAbi = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
]);

export const factoryAbi = parseAbi(['function getPool(address,address,uint24) view returns (address)']);
export const poolAbi = parseAbi(['function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)']);
export const erc20Abi = parseAbi(['function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)']);

export const aavePoolAbi = parseAbi([
  'function getReserveData(address asset) view returns (uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt)',
]);
