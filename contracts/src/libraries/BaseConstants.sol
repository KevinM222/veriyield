// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @notice Base mainnet addresses and launch numbers from the M1 spec v1.1.
library BaseConstants {
    uint256 internal constant CHAIN_ID = 8453;

    address internal constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address internal constant VAULT_FACTORY = 0x311de24e48C360B9A7765E7aB7eCDBABCd27B134;
    address internal constant TOKENIZED_STRATEGY = 0x3110D1Eec90f0651C18e75AD37711A8777342504;
    address internal constant AAVE_POOL = 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5;
    address internal constant AUSDC = 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB;
    address internal constant USDC_USD_FEED = 0x7e860098F58bBFC8648a4311b374B1D669a2bc6B;
    /// @dev Chainlink ETH/USD on Base. description "ETH / USD", decimals 8.
    address internal constant ETH_USD_FEED = 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70;
    /// @dev Canonical OP-stack WETH.
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    /// @dev Uniswap v3 SwapRouter02 and factory on Base mainnet.
    address internal constant SWAP_ROUTER_02 = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address internal constant UNISWAP_V3_FACTORY = 0x33128a8fC17869897dcE68Ed026d694621f6FDfD;
    address internal constant SEQUENCER_FEED = 0xBCF85224fc0756B9Fa45aA7892530B47e10b6433;

    /// @dev Yearn factory governance. Read-only for tests that prove a fee change cannot charge us.
    address internal constant FACTORY_GOVERNANCE = 0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8;

    uint256 internal constant USDC_UNIT = 1e6;
    uint256 internal constant DEPOSIT_CAP = 50_000 * USDC_UNIT;
    /// @dev Absolute idle minimum. Mainnet default is 0: withdrawals pull Aave.
    uint256 internal constant MIN_IDLE = 0;
    /// @dev Absolute strategy ceiling, sized to the vault deposit cap so a full
    /// vault can be fully invested. The 100% bps cap is then the binding limit.
    uint256 internal constant AAVE_CAP_ABS = DEPOSIT_CAP;
    uint256 internal constant SEED = 10 * USDC_UNIT;
    uint256 internal constant PROFIT_UNLOCK = 5 days;

    address internal constant BURN = 0x000000000000000000000000000000000000dEaD;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant AAVE_CAP_BPS = 10_000;
    /// @dev Idle floor in bps. Mainnet default is 0.
    uint256 internal constant MIN_IDLE_BPS = 0;
    uint256 internal constant EPOCH_MOVE_BPS = 2_500;
    uint256 internal constant MAX_LOSS_BPS = 10;
    uint256 internal constant COOLDOWN = 1 hours;
    uint256 internal constant EPOCH = 1 days;
    uint256 internal constant REPORT_INTERVAL = 12 hours;

    uint256 internal constant PRICE_DECIMALS = 1e8;
    uint256 internal constant DEPEG_MIN = 98_000_000;
    uint256 internal constant DEPEG_MAX = 102_000_000;
    /// @dev Base USDC/USD (`USDC_USD_FEED`) heartbeat. Confirmed in M3 from the
    /// phase-3 aggregator's round history (median gap 86,418s, max 86,490s)
    /// and from Chainlink's published 0.3% / 24h trigger. See M3_REPORT.md.
    uint256 internal constant PRICE_HEARTBEAT = 86_400;
    /// @dev One hour on top of the heartbeat. 90,000s total. The longest
    /// observed gap was 86,490s, so this margin still covers it.
    uint256 internal constant STALENESS_MARGIN = 1 hours;
    uint256 internal constant STALENESS = PRICE_HEARTBEAT + STALENESS_MARGIN;
    uint256 internal constant SEQUENCER_GRACE = 1 hours;
    /// @dev The Base sequencer feed is checked for answer, startedAt, and
    /// updatedAt == 0 or a future timestamp. A short max-age is not applied:
    /// this feed often updates only when status changes. On 2026-11-30 the
    /// mainnet feed's updatedAt was about 6 hours old while the sequencer had
    /// been up for months. Base Sepolia has no code at this address.
    uint256 internal constant PAUSE_MAX = 14 days;
    uint256 internal constant SHUTDOWN_TTL = 7 days;
    /// @dev Pending allocator adds expire after this window, same TTL as shutdown.
    uint256 internal constant ALLOCATOR_ADD_TTL = 7 days;
    /// @dev Pending performance-fee raises and recipient changes expire after this window.
    uint256 internal constant FEE_CHANGE_TTL = 7 days;
    /// @dev Default launch performance fee when the deploy config does not override it.
    /// 800 bps is 8%. The allowed launch range is 0 to {MAX_PERFORMANCE_FEE_BPS}.
    uint16 internal constant LAUNCH_PERFORMANCE_FEE_BPS = 800;
    /// @dev Hard cap enforced by StrategyManagerLock. Yearn TokenizedStrategy allows 5,000.
    uint16 internal constant MAX_PERFORMANCE_FEE_BPS = 2_500;
    /// @dev Mainnet timelock 48 minimum delay. 48 hours.
    uint256 internal constant TIMELOCK_48_MIN_DELAY = 172_800;
    /// @dev Mainnet timelock 72 minimum delay. 72 hours.
    uint256 internal constant TIMELOCK_72_MIN_DELAY = 259_200;

    string internal constant VAULT_NAME = "VeriYield USDC";
    string internal constant VAULT_SYMBOL = "vyUSDC";
    string internal constant STRATEGY_NAME = "VeriYield Aave V3 Lender";
}
