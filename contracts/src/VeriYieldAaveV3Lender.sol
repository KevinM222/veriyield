// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {BaseStrategy} from "@tokenized-strategy/BaseStrategy.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "./libraries/BaseConstants.sol";
import {IAaveV3Pool} from "./interfaces/IAaveV3Pool.sol";

/// @title VeriYieldAaveV3Lender
/// @notice Supplies USDC to Aave v3 on Base. Share accounting is Yearn's
/// deployed TokenizedStrategy v3.1.1 (delegatecall). This contract does not
/// copy the pinned `tokenized-aave-v3` reward auction: those paths need
/// management setters, and StrategyManagerLock deliberately has none.
/// Supply yield still accrues in aUSDC. Incentive rewards are left unclaimed.
contract VeriYieldAaveV3Lender is BaseStrategy {
    using SafeERC20 for IERC20;

    uint256 private constant SUPPLY_CAP_MASK =
        0xFFFFFFFFFFFFFFFFFFFFFFFFFF000000000FFFFFFFFFFFFFFFFFFFFFFFFFFFFF;
    uint256 private constant SUPPLY_CAP_BIT = 116;
    uint256 private constant PAUSED_BIT = 60;
    uint256 private constant FROZEN_BIT = 57;

    address public immutable vault;
    IAaveV3Pool public immutable lendingPool;
    IERC20 public immutable aToken;

    error OnlyVault();
    error WrongAToken(address found);

    constructor(address vault_) BaseStrategy(BaseConstants.USDC, BaseConstants.STRATEGY_NAME) {
        if (vault_ == address(0)) revert OnlyVault();
        vault = vault_;
        lendingPool = IAaveV3Pool(BaseConstants.AAVE_POOL);
        aToken = IERC20(BaseConstants.AUSDC);

        address listed = _aTokenFromPool();
        if (listed != address(aToken)) revert WrongAToken(listed);

        IERC20(BaseConstants.USDC).forceApprove(BaseConstants.AAVE_POOL, type(uint256).max);
    }

    /// @inheritdoc BaseStrategy
    function availableDepositLimit(address receiver) public view override returns (uint256) {
        if (receiver != vault) return 0;
        try lendingPool.getConfiguration(BaseConstants.USDC) returns (IAaveV3Pool.ReserveConfigurationMap memory cfg) {
            if (_flag(cfg.data, PAUSED_BIT) || _flag(cfg.data, FROZEN_BIT)) return 0;
            uint256 cap = _supplyCap(cfg.data);
            if (cap == 0) return type(uint256).max;
            uint256 supplied = aToken.totalSupply() + asset.balanceOf(address(this));
            if (supplied >= cap) return 0;
            return cap - supplied;
        } catch {
            return 0;
        }
    }

    /// @inheritdoc BaseStrategy
    function availableWithdrawLimit(address) public view override returns (uint256) {
        uint256 idle = asset.balanceOf(address(this));
        uint256 supplied = aToken.balanceOf(address(this));
        if (supplied == 0) return idle;
        uint256 liquid = _liquidUnderlying();
        if (liquid > supplied) liquid = supplied;
        return idle + liquid;
    }

    /// @dev Only the vault can mint strategy shares, and only to itself.
    function deposit(uint256, address receiver) external returns (uint256 shares) {
        if (msg.sender != vault || receiver != vault) revert OnlyVault();
        shares = abi.decode(_delegateCall(msg.data), (uint256));
    }

    /// @dev Same restriction as {deposit}.
    function mint(uint256, address receiver) external returns (uint256 assets) {
        if (msg.sender != vault || receiver != vault) revert OnlyVault();
        assets = abi.decode(_delegateCall(msg.data), (uint256));
    }

    function _deployFunds(uint256 amount) internal override {
        lendingPool.supply(address(asset), amount, address(this), 0);
    }

    function _freeFunds(uint256 amount) internal override {
        uint256 supplied = aToken.balanceOf(address(this));
        if (amount > supplied) amount = supplied;
        if (amount == 0) return;
        // Aave reverts when cash is short. That is preferable to booking a
        // fake loss. Callers are limited by availableWithdrawLimit first.
        uint256 freed = lendingPool.withdraw(address(asset), amount, address(this));
        if (freed == 0) return;
    }

    function _harvestAndReport() internal override returns (uint256) {
        return aToken.balanceOf(address(this)) + asset.balanceOf(address(this));
    }

    function _emergencyWithdraw(uint256 amount) internal override {
        _freeFunds(amount);
    }

    function _liquidUnderlying() internal view returns (uint256 liquid) {
        try lendingPool.getConfiguration(BaseConstants.USDC) returns (IAaveV3Pool.ReserveConfigurationMap memory cfg) {
            if (_flag(cfg.data, PAUSED_BIT)) return 0;
        } catch {
            return 0;
        }
        uint256 cash = asset.balanceOf(address(aToken));
        try lendingPool.getVirtualUnderlyingBalance(BaseConstants.USDC) returns (uint128 virtualBalance) {
            liquid = uint256(virtualBalance);
            if (cash < liquid) liquid = cash;
        } catch {
            liquid = cash;
        }
    }

    /// @dev aTokenAddress is the first address word of getReserveData(address).
    function _aTokenFromPool() internal view returns (address listed) {
        (bool ok, bytes memory data) =
            BaseConstants.AAVE_POOL.staticcall(abi.encodeWithSignature("getReserveData(address)", BaseConstants.USDC));
        if (!ok || data.length < 32 * 9) return address(0);
        // configuration, 5x uint128 packed into 3 words, timestamp/id, then aToken.
        // Layout differs across Aave versions, so scan the first addresses and
        // accept the pinned aUSDC if it appears. Constructor still requires a match.
        uint256 words = data.length / 32;
        for (uint256 i = 0; i < words && i < 16; ++i) {
            bytes32 word;
            assembly {
                word := mload(add(add(data, 32), mul(i, 32)))
            }
            if (address(uint160(uint256(word))) == BaseConstants.AUSDC) return BaseConstants.AUSDC;
        }
        return address(0);
    }

    function _supplyCap(uint256 data) internal view returns (uint256) {
        uint256 whole = (data & ~SUPPLY_CAP_MASK) >> SUPPLY_CAP_BIT;
        return whole * (10 ** uint256(asset.decimals()));
    }

    function _flag(uint256 data, uint256 index) internal pure returns (bool) {
        return (data & (uint256(1) << index)) != 0;
    }
}
