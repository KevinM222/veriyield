// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {BaseStrategy} from "@tokenized-strategy/BaseStrategy.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "./libraries/BaseConstants.sol";
import {ChainConfig} from "./libraries/ChainConfig.sol";
import {IAaveV3Pool} from "./interfaces/IAaveV3Pool.sol";

/// @title VeriYieldAaveV3Lender
/// @notice Supplies USDC to Aave v3. Share accounting is Yearn's deployed
/// TokenizedStrategy v3.1.1 (delegatecall). Pool, USDC, and aUSDC come from
/// {ChainConfig} for this chain, so the same bytecode deploys everywhere.
/// This contract does not copy the pinned `tokenized-aave-v3` reward auction:
/// those paths need management setters, and StrategyManagerLock deliberately
/// has none. Supply yield still accrues in aUSDC. Incentive rewards are left unclaimed.
contract VeriYieldAaveV3Lender is BaseStrategy {
    using SafeERC20 for IERC20;

    uint256 private constant SUPPLY_CAP_MASK = 0xFFFFFFFFFFFFFFFFFFFFFFFFFF000000000FFFFFFFFFFFFFFFFFFFFFFFFFFFFF;
    uint256 private constant SUPPLY_CAP_BIT = 116;
    uint256 private constant PAUSED_BIT = 60;
    uint256 private constant FROZEN_BIT = 57;

    address public immutable vault;
    IAaveV3Pool public immutable lendingPool;
    IERC20 public immutable aToken;

    error OnlyVault();
    error WrongAToken(address found);
    /// @notice Aave returned less USDC than `_freeFunds` asked for.
    error Shortfall(uint256 requested, uint256 received);

    constructor(address vault_) BaseStrategy(_usdc(), BaseConstants.STRATEGY_NAME) {
        if (vault_ == address(0)) revert OnlyVault();
        vault = vault_;
        ChainConfig.Config memory cfg = _cfg();
        lendingPool = IAaveV3Pool(cfg.aavePool);
        aToken = IERC20(cfg.aUsdc);

        address listed = _aTokenFromPool();
        if (listed != address(aToken)) revert WrongAToken(listed);
    }

    function _cfg() internal view returns (ChainConfig.Config memory) {
        return ChainConfig.current();
    }

    function _usdc() private view returns (address) {
        return ChainConfig.current().usdc;
    }

    /// @notice Live aToken value plus idle, after any reserve deficit. Used by the
    /// reporter to notice a loss without waiting for the 12h cooldown.
    function estimatedAssets() external view returns (uint256) {
        return _fairSupplied() + asset.balanceOf(address(this));
    }

    /// @inheritdoc BaseStrategy
    function availableDepositLimit(address receiver) public view override returns (uint256) {
        if (receiver != vault) return 0;
        try lendingPool.getConfiguration(address(asset)) returns (IAaveV3Pool.ReserveConfigurationMap memory cfg) {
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
        // Exact approval for this supply, then clear it. No standing max allowance.
        IERC20(address(asset)).forceApprove(address(lendingPool), amount);
        lendingPool.supply(address(asset), amount, address(this), 0);
        IERC20(address(asset)).forceApprove(address(lendingPool), 0);
    }

    function _freeFunds(uint256 amount) internal override {
        if (amount == 0) return;
        uint256 supplied = aToken.balanceOf(address(this));
        // TokenizedStrategy emergencyWithdraw uses uint256.max to mean "all".
        if (amount == type(uint256).max) amount = supplied;
        if (amount == 0) return;
        if (amount > supplied) revert Shortfall(amount, supplied);
        // Trust the USDC balance, not the pool's return value. A pool that
        // returns 0, or returns the request without transferring, must not
        // look like a successful free. Yearn's 3-arg redeem defaults maxLoss
        // to 10,000 and would otherwise burn shares and pay 0.
        uint256 before = asset.balanceOf(address(this));
        uint256 freed = lendingPool.withdraw(address(asset), amount, address(this));
        uint256 received = asset.balanceOf(address(this)) - before;
        if (received < amount || freed < amount) revert Shortfall(amount, received);
    }

    function _harvestAndReport() internal override returns (uint256) {
        return _fairSupplied() + asset.balanceOf(address(this));
    }

    /// @dev Pro-rata share of `getReserveDeficit` when the pool exposes it.
    /// Utilization and cash are not treated as a deficit.
    function _fairSupplied() internal view returns (uint256) {
        uint256 book = aToken.balanceOf(address(this));
        if (book == 0) return 0;
        (bool ok, bytes memory data) =
            address(lendingPool).staticcall(abi.encodeWithSignature("getReserveDeficit(address)", address(asset)));
        if (!ok || data.length < 32) return book;
        uint256 deficit = abi.decode(data, (uint256));
        if (deficit == 0) return book;
        uint256 supply = aToken.totalSupply();
        if (supply == 0 || deficit >= supply) return 0;
        return book * (supply - deficit) / supply;
    }

    function _emergencyWithdraw(uint256 amount) internal override {
        _freeFunds(amount);
    }

    function _liquidUnderlying() internal view returns (uint256 liquid) {
        try lendingPool.getConfiguration(address(asset)) returns (IAaveV3Pool.ReserveConfigurationMap memory cfg) {
            if (_flag(cfg.data, PAUSED_BIT)) return 0;
        } catch {
            return 0;
        }
        uint256 cash = asset.balanceOf(address(aToken));
        try lendingPool.getVirtualUnderlyingBalance(address(asset)) returns (uint128 virtualBalance) {
            liquid = uint256(virtualBalance);
            if (cash < liquid) liquid = cash;
        } catch {
            liquid = cash;
        }
    }

    /// @dev aTokenAddress is the first address word of getReserveData(address).
    function _aTokenFromPool() internal view returns (address listed) {
        (bool ok, bytes memory data) =
            address(lendingPool).staticcall(abi.encodeWithSignature("getReserveData(address)", address(asset)));
        if (!ok || data.length < 32 * 9) return address(0);
        // configuration, 5x uint128 packed into 3 words, timestamp/id, then aToken.
        // Layout differs across Aave versions, so scan the first addresses and
        // accept the pinned aUSDC if it appears. Constructor still requires a match.
        uint256 words = data.length / 32;
        address want = address(aToken);
        for (uint256 i = 0; i < words && i < 16; ++i) {
            bytes32 word;
            assembly {
                word := mload(add(add(data, 32), mul(i, 32)))
            }
            if (address(uint160(uint256(word))) == want) return want;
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
