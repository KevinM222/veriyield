// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IYearnVault} from "./interfaces/IYearnVault.sol";
import {IAggregatorV3} from "./interfaces/IChainlink.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";

/// @title OracleDepositHook
/// @notice Vault deposit hook. Caps deposits and shuts them off when USDC/USD
/// or the Base sequencer feed is unhealthy. It never reverts and never touches
/// withdrawals. Oracle thresholds are constants: loosening them means replacing
/// the hook through TL48, not a setter.
contract OracleDepositHook {
    address public immutable VAULT;
    address public immutable GUARDIAN_MODULE;
    address public immutable TIMELOCK;

    IAggregatorV3 public immutable priceFeed;
    IAggregatorV3 public immutable sequencerFeed;

    uint256 public cap;
    /// @dev False until TL48 calls {unpauseDeposits}. Independent of the 14-day guardian pause.
    bool public launchUnpaused;
    /// @dev Guardian pause expiry. Zero means no guardian pause.
    uint256 public pausedUntil;

    event CapUpdated(uint256 oldCap, uint256 newCap);
    event DepositsPausedUntil(uint256 until);
    event DepositsUnpaused();

    error NotGuardian();
    error NotTimelock();
    error TwoKeyRequired();
    error NotARaise();
    error NotLower();

    constructor(address vault_, address guardianModule_, address timelock_) {
        if (vault_ == address(0) || guardianModule_ == address(0) || timelock_ == address(0)) revert NotTimelock();
        VAULT = vault_;
        GUARDIAN_MODULE = guardianModule_;
        TIMELOCK = timelock_;
        priceFeed = IAggregatorV3(BaseConstants.USDC_USD_FEED);
        sequencerFeed = IAggregatorV3(BaseConstants.SEQUENCER_FEED);
        cap = BaseConstants.DEPOSIT_CAP;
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

    function _priceOk() internal view returns (bool) {
        try priceFeed.latestRoundData() returns (
            uint80 roundId, int256 answer, uint256, uint256 updatedAt, uint80 answeredInRound
        ) {
            if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp) return false;
            if (block.timestamp - updatedAt > BaseConstants.STALENESS) return false;
            if (answeredInRound < roundId) return false;
            uint256 price = uint256(answer);
            return price >= BaseConstants.DEPEG_MIN && price <= BaseConstants.DEPEG_MAX;
        } catch {
            return false;
        }
    }

    function _sequencerOk() internal view returns (bool) {
        try sequencerFeed.latestRoundData() returns (uint80, int256 answer, uint256 startedAt, uint256, uint80) {
            // 0 = sequencer up, 1 = down.
            if (answer != 0 || startedAt == 0) return false;
            if (block.timestamp < startedAt) return false;
            return block.timestamp - startedAt > BaseConstants.SEQUENCER_GRACE;
        } catch {
            return false;
        }
    }
}
