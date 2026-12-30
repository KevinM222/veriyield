// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IYearnVault} from "./interfaces/IYearnVault.sol";
import {IAggregatorV3} from "./interfaces/IChainlink.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";
import {ChainConfig} from "./libraries/ChainConfig.sol";

/// @title OracleDepositHook
/// @notice Vault deposit hook. Caps deposits and shuts them off when USDC/USD
/// is unhealthy. On Base, Arbitrum, and Optimism the L2 sequencer feed is
/// checked too. Ethereum, Polygon, and Avalanche skip that check and keep the
/// staleness window. `available_deposit_limit` and `post_deposit` never revert
/// and never touch withdrawals. The pause, cap, and unpause functions revert
/// when the caller is not allowed. Oracle thresholds are immutables: loosening
/// them means replacing the hook through TL48, not a setter.
contract OracleDepositHook {
    address public immutable VAULT;
    address public immutable GUARDIAN_MODULE;
    address public immutable TIMELOCK;

    IAggregatorV3 public immutable priceFeed;
    IAggregatorV3 public immutable sequencerFeed;
    /// @dev {ChainConfig.SEQUENCER_REAL} or {ChainConfig.SEQUENCER_NONE}.
    uint8 public immutable SEQUENCER_MODE;
    /// @dev Seconds after which a USDC/USD round is stale.
    uint256 public immutable USDC_STALENESS;
    /// @dev True only for a testnet profile. The constructor reverts on a mainnet chain id.
    bool public immutable TESTNET_PROFILE;

    uint256 public cap;
    /// @dev False until TL48 calls {unpauseDeposits}, unless the testnet profile starts open.
    bool public launchUnpaused;
    /// @dev Guardian pause expiry. Zero means no guardian pause.
    uint256 public pausedUntil;
    /// @dev Cumulative guardian pause time. Further extension is {extendPause} via TL48.
    uint256 public pauseUsed;

    event CapUpdated(uint256 oldCap, uint256 newCap);
    event DepositsPausedUntil(uint256 until);
    event DepositsUnpaused();

    error NotGuardian();
    error NotTimelock();
    error TwoKeyRequired();
    error NotARaise();
    error NotLower();
    error PauseBudget();
    error TestnetOnMainnet();

    /// @param priceFeed_ Ignored unless `testnetProfile_` is true. Mainnet pins the chain feed.
    /// @param sequencerFeed_ Ignored unless `testnetProfile_` is true. REAL testnet
    /// mode requires a {TestnetSequencerBypass}. NONE ignores this address.
    constructor(
        address vault_,
        address guardianModule_,
        address timelock_,
        address priceFeed_,
        address sequencerFeed_,
        uint256 initialCap_,
        bool startUnpaused_,
        bool testnetProfile_
    ) {
        if (vault_ == address(0) || guardianModule_ == address(0) || timelock_ == address(0)) {
            revert NotTimelock();
        }
        VAULT = vault_;
        GUARDIAN_MODULE = guardianModule_;
        TIMELOCK = timelock_;
        TESTNET_PROFILE = testnetProfile_;
        ChainConfig.Config memory cfg = _config();
        SEQUENCER_MODE = cfg.sequencerMode;
        USDC_STALENESS = cfg.usdcUsdStaleness;
        if (testnetProfile_) {
            if (ChainConfig.isMainnet(block.chainid)) revert TestnetOnMainnet();
            if (priceFeed_ == address(0)) revert NotTimelock();
            if (cfg.sequencerMode == ChainConfig.SEQUENCER_REAL) {
                if (sequencerFeed_ == address(0)) revert NotTimelock();
                (bool ok, bytes memory data) =
                    sequencerFeed_.staticcall(abi.encodeWithSignature("isTestnetSequencerBypass()"));
                if (!ok || data.length < 32 || !abi.decode(data, (bool))) revert NotTimelock();
            }
            priceFeed = IAggregatorV3(priceFeed_);
            sequencerFeed = IAggregatorV3(sequencerFeed_);
            launchUnpaused = startUnpaused_;
        } else {
            priceFeed = IAggregatorV3(cfg.usdcUsdFeed);
            sequencerFeed = IAggregatorV3(cfg.sequencerFeed);
        }
        cap = initialCap_ == 0 ? BaseConstants.DEPOSIT_CAP : initialCap_;
    }

    function _config() internal view returns (ChainConfig.Config memory cfg) {
        // Local harnesses etch the Base tokens. Any other unknown chain reverts.
        if (block.chainid == ChainConfig.LOCAL_CHAIN_ID) return ChainConfig.base();
        if (!ChainConfig.known(block.chainid)) revert ChainConfig.UnknownChain(block.chainid);
        return ChainConfig.forChain(block.chainid);
    }

    /// @notice Yearn calls this before every deposit. Any failed check returns 0.
    function available_deposit_limit(address) external view returns (uint256) {
        if (!launchUnpaused) return 0;
        if (pausedUntil != 0 && block.timestamp < pausedUntil) return 0;
        if (!_sequencerOk()) return 0;
        if (!_priceOk()) return 0;
        uint256 assets = IYearnVault(VAULT).totalAssets();
        return cap > assets ? cap - assets : 0;
    }

    /// @notice Yearn calls this after a deposit. Must not revert.
    function post_deposit(address, address, uint256, uint256) external pure {}

    function pauseFor(uint256 until) external {
        if (msg.sender != GUARDIAN_MODULE) revert NotGuardian();
        uint256 start = pausedUntil > block.timestamp ? pausedUntil : block.timestamp;
        if (until > start) {
            uint256 extra = until - start;
            if (pauseUsed + extra > BaseConstants.PAUSE_MAX) revert PauseBudget();
            pauseUsed += extra;
        }
        pausedUntil = until;
        emit DepositsPausedUntil(until);
    }

    /// @notice TL48 can extend a pause after the guardian's 14-day budget is spent.
    function extendPause(uint256 until) external {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        pausedUntil = until;
        emit DepositsPausedUntil(until);
    }

    function lowerCap(uint256 newCap) external {
        if (msg.sender != GUARDIAN_MODULE) revert NotGuardian();
        if (newCap > cap) revert NotLower();
        emit CapUpdated(cap, newCap);
        cap = newCap;
    }

    function raiseCap(uint256 newCap) external {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        if (!_twoKey()) revert TwoKeyRequired();
        if (!_looseningOk(keccak256(abi.encode("raiseCap", newCap)))) revert TwoKeyRequired();
        if (newCap <= cap) revert NotARaise();
        emit CapUpdated(cap, newCap);
        cap = newCap;
    }

    function unpauseDeposits() external {
        if (msg.sender != TIMELOCK) revert NotTimelock();
        launchUnpaused = true;
        pausedUntil = 0;
        emit DepositsUnpaused();
    }

    function _twoKey() internal view returns (bool enabled) {
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("twoKeyShutdown()"));
        return ok && data.length >= 32 && abi.decode(data, (bool));
    }

    /// @dev When the guardian does not require a confirmation, this returns true.
    function _looseningOk(bytes32 op) internal view returns (bool) {
        (bool ok, bytes memory data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("requiresLooseningConfirm()"));
        if (!ok || data.length < 32 || !abi.decode(data, (bool))) return true;
        (ok, data) = GUARDIAN_MODULE.staticcall(abi.encodeWithSignature("operationConfirmed(bytes32)", op));
        return ok && data.length >= 32 && abi.decode(data, (bool));
    }

    function _priceOk() internal view returns (bool) {
        try priceFeed.latestRoundData() returns (
            uint80 roundId, int256 answer, uint256, uint256 updatedAt, uint80 answeredInRound
        ) {
            if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp) return false;
            if (block.timestamp - updatedAt > USDC_STALENESS) return false;
            if (answeredInRound < roundId) return false;
            uint256 price = uint256(answer);
            return price >= BaseConstants.DEPEG_MIN && price <= BaseConstants.DEPEG_MAX;
        } catch {
            return false;
        }
    }

    function _sequencerOk() internal view returns (bool) {
        if (SEQUENCER_MODE == ChainConfig.SEQUENCER_NONE) return true;
        try sequencerFeed.latestRoundData() returns (
            uint80, int256 answer, uint256 startedAt, uint256 updatedAt, uint80
        ) {
            // 0 = sequencer up, 1 = down.
            if (answer != 0 || startedAt == 0) return false;
            // Sanity only. A short max-age would brick deposits: this feed does not heartbeat.
            if (updatedAt == 0 || updatedAt > block.timestamp) return false;
            if (block.timestamp < startedAt) return false;
            return block.timestamp - startedAt > BaseConstants.SEQUENCER_GRACE;
        } catch {
            return false;
        }
    }
}
