// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IAaveV3Pool} from "../interfaces/IAaveV3Pool.sol";
import {TestnetConstants} from "./TestnetConstants.sol";

/// @title TestnetFeeStrategy
/// @notice Base Sepolia Aave USDC strategy whose share accounting is a
/// TokenizedStrategy deployed on this chain. Yearn's mainnet implementation
/// address has no code on 84532, so this contract takes the implementation
/// as an immutable instead of using BaseStrategy's hardcoded address.
/// Deposits are open. This is a testnet proof strategy, not the live vault.
contract TestnetFeeStrategy {
    using SafeERC20 for IERC20;

    address public immutable implementation;
    IERC20 public immutable asset;
    IAaveV3Pool public immutable lendingPool;
    IERC20 public immutable aToken;

    error BadConfig();
    error OnlySelf();
    error MainnetBlocked();

    constructor(address implementation_) {
        if (block.chainid == 8453) revert MainnetBlocked();
        if (implementation_ == address(0) || implementation_.code.length == 0) revert BadConfig();
        implementation = implementation_;
        asset = IERC20(TestnetConstants.USDC);
        lendingPool = IAaveV3Pool(TestnetConstants.AAVE_POOL);
        aToken = IERC20(TestnetConstants.AUSDC);

        (bool ok,) = implementation_.delegatecall(
            abi.encodeWithSignature(
                "initialize(address,string,address,address,address)",
                TestnetConstants.USDC,
                "VeriYield Testnet Fee Lender",
                msg.sender,
                msg.sender,
                msg.sender
            )
        );
        if (!ok) revert BadConfig();
    }

    function availableDepositLimit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function availableWithdrawLimit(address) external view returns (uint256) {
        return asset.balanceOf(address(this)) + aToken.balanceOf(address(this));
    }

    function deployFunds(uint256 amount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        if (amount == 0) return;
        asset.forceApprove(address(lendingPool), amount);
        lendingPool.supply(address(asset), amount, address(this), 0);
        asset.forceApprove(address(lendingPool), 0);
    }

    function freeFunds(uint256 amount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        uint256 idle = asset.balanceOf(address(this));
        if (amount <= idle) return;
        uint256 need = amount - idle;
        uint256 supplied = aToken.balanceOf(address(this));
        if (need > supplied) need = supplied;
        if (need == 0) return;
        lendingPool.withdraw(address(asset), need, address(this));
    }

    function harvestAndReport() external view returns (uint256) {
        if (msg.sender != address(this)) revert OnlySelf();
        return _total();
    }

    function strategyTotalAssets() external view returns (uint256) {
        return _total();
    }

    function _total() internal view returns (uint256) {
        return asset.balanceOf(address(this)) + aToken.balanceOf(address(this));
    }

    function tendThis(uint256) external view {
        if (msg.sender != address(this)) revert OnlySelf();
    }

    function shutdownWithdraw(uint256 amount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        this.freeFunds(amount);
    }

    function tendTrigger() external pure returns (bool, bytes memory) {
        return (false, bytes(""));
    }

    fallback() external {
        address impl = implementation;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let result := delegatecall(gas(), impl, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch result
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}
