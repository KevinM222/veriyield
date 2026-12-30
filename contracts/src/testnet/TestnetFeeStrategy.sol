// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IAaveV3Pool} from "../interfaces/IAaveV3Pool.sol";
import {ChainConfig} from "../libraries/ChainConfig.sol";
import {SafeThreshold} from "../libraries/SafeThreshold.sol";

/// @title TestnetFeeStrategy
/// @notice Testnet Aave USDC strategy that {TestnetVault} can use.
/// Share accounting is a TokenizedStrategy deployed on this chain. Yearn's
/// mainnet implementation has no code on the testnets, so this contract takes
/// the implementation as an immutable. Deposits and withdrawals are vault-only.
/// Management is handed to {StrategyManagerLock}. The fee recipient must be a
/// contract whose `getThreshold()` is at least 2.
contract TestnetFeeStrategy {
    using SafeERC20 for IERC20;

    address public immutable implementation;
    address public immutable vault;
    IERC20 public immutable asset;
    IAaveV3Pool public immutable lendingPool;
    IERC20 public immutable aToken;

    error BadConfig();
    error OnlySelf();
    error OnlyVault();
    error MainnetBlocked();
    error BadRecipient();

    constructor(address implementation_, address vault_, address management_) {
        if (ChainConfig.isMainnet(block.chainid)) revert MainnetBlocked();
        if (implementation_ == address(0) || implementation_.code.length == 0) revert BadConfig();
        if (vault_ == address(0) || management_ == address(0)) revert BadConfig();
        ChainConfig.Config memory cfg =
            block.chainid == 31337 ? ChainConfig.baseSepolia() : ChainConfig.forChain(block.chainid);
        if (cfg.aavePool == address(0) || cfg.aUsdc == address(0) || cfg.usdc == address(0)) revert BadConfig();
        implementation = implementation_;
        vault = vault_;
        asset = IERC20(cfg.usdc);
        lendingPool = IAaveV3Pool(cfg.aavePool);
        aToken = IERC20(cfg.aUsdc);

        (bool ok,) = implementation_.delegatecall(
            abi.encodeWithSignature(
                "initialize(address,string,address,address,address)",
                cfg.usdc,
                "VeriYield Testnet Fee Lender",
                management_,
                management_,
                management_
            )
        );
        if (!ok) revert BadConfig();
    }

    /// @notice USDC on hand plus aUSDC. {TestnetVault} books this figure.
    function estimatedAssets() external view returns (uint256) {
        return _total();
    }

    function totalAssets() external view returns (uint256) {
        return _total();
    }

    /// @notice Pull `assets` from the vault and supply them to Aave.
    /// TokenizedStrategy mints the vault's strategy shares so a later report
    /// can mint the performance fee. The vault books recoverable assets, not shares.
    /// @return credited Recoverable assets Aave actually added.
    function deposit(uint256 assets, address receiver) external returns (uint256 credited) {
        if (msg.sender != vault || receiver != vault) revert OnlyVault();
        uint256 liveBefore = _total();
        (bool ok,) = implementation.delegatecall(abi.encodeWithSignature("deposit(uint256,address)", assets, receiver));
        if (!ok) revert BadConfig();
        uint256 liveAfter = _total();
        credited = liveAfter > liveBefore ? liveAfter - liveBefore : 0;
        if (credited > assets) credited = assets;
    }

    /// @notice Send up to `assets` USDC to `receiver`.
    /// Pays idle USDC first, then pulls Aave. Fee shares stay with the recipient
    /// and do not change the USDC the vault can pull.
    function withdraw(uint256 assets, address receiver, address) external returns (uint256 paid) {
        if (msg.sender != vault) revert OnlyVault();
        uint256 before = asset.balanceOf(receiver);
        uint256 loose = asset.balanceOf(address(this));
        uint256 fromLoose = assets > loose ? loose : assets;
        if (fromLoose > 0) asset.safeTransfer(receiver, fromLoose);
        uint256 rest = assets - fromLoose;
        if (rest > 0) {
            uint256 book = aToken.balanceOf(address(this));
            if (rest > book) rest = book;
            if (rest > 0) lendingPool.withdraw(address(asset), rest, receiver);
        }
        paid = asset.balanceOf(receiver) - before;
    }

    function availableDepositLimit(address receiver) external view returns (uint256) {
        return receiver == vault ? type(uint256).max : 0;
    }

    function availableWithdrawLimit(address) external view returns (uint256) {
        return _total();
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

    function report() external returns (uint256 profit, uint256 loss) {
        (bool ok, bytes memory data) = implementation.delegatecall(abi.encodeWithSignature("report()"));
        if (!ok) revert BadConfig();
        return abi.decode(data, (uint256, uint256));
    }

    /// @dev Recipient must be a threshold-2 contract. Called after management is the lock,
    /// or by the deployer before the lock takes over.
    function requireSafeRecipient(address recipient) external view {
        if (!SafeThreshold.atLeastTwo(recipient)) revert BadRecipient();
    }

    function _total() internal view returns (uint256) {
        return asset.balanceOf(address(this)) + aToken.balanceOf(address(this));
    }

    /// @notice Current TokenizedStrategy management. Reads the implementation
    /// storage slot so this stays correct after `acceptManagement`.
    function management() external view returns (address current) {
        bytes32 slot = bytes32(uint256(BASE_STRATEGY_STORAGE) + MANAGEMENT_SLOT_OFFSET);
        bytes32 word;
        assembly {
            word := sload(slot)
        }
        // `lastReport` is uint96 in the low bits. `management` is the next address.
        current = address(uint160(uint256(word) >> 96));
    }

    /// @notice Current TokenizedStrategy pending management.
    function pendingManagement() external view returns (address pending) {
        bytes32 slot = bytes32(uint256(BASE_STRATEGY_STORAGE) + PENDING_MANAGEMENT_SLOT_OFFSET);
        bytes32 word;
        assembly {
            word := sload(slot)
        }
        pending = address(uint160(uint256(word)));
    }

    fallback() external {
        // TokenizedStrategy deposit/withdraw stay vault-only. Other management
        // calls go through the fallback to the implementation.
        bytes4 sel;
        assembly {
            sel := calldataload(0)
        }
        if (
            sel == IERC4626.deposit.selector || sel == IERC4626.mint.selector || sel == IERC4626.withdraw.selector
                || sel == IERC4626.redeem.selector || sel == WITHDRAW_MAX_LOSS || sel == REDEEM_MAX_LOSS
        ) {
            if (msg.sender != vault) revert OnlyVault();
        }
        if (sel == SET_RECIPIENT) {
            address recipient = abi.decode(msg.data[4:], (address));
            if (!SafeThreshold.atLeastTwo(recipient)) revert BadRecipient();
        }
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

    bytes4 private constant SET_RECIPIENT = bytes4(keccak256("setPerformanceFeeRecipient(address)"));
    bytes4 private constant WITHDRAW_MAX_LOSS = bytes4(keccak256("withdraw(uint256,address,address,uint256)"));
    bytes4 private constant REDEEM_MAX_LOSS = bytes4(keccak256("redeem(uint256,address,address,uint256)"));
    bytes32 private constant BASE_STRATEGY_STORAGE = bytes32(uint256(keccak256("yearn.base.strategy.storage")) - 1);
    /// @dev Slot offset of the packed `lastReport`/`management` word in TokenizedStrategy.
    uint256 private constant MANAGEMENT_SLOT_OFFSET = 10;
    uint256 private constant PENDING_MANAGEMENT_SLOT_OFFSET = 11;
}

interface IERC4626 {
    function deposit(uint256 assets, address receiver) external returns (uint256);
    function mint(uint256 shares, address receiver) external returns (uint256);
    function withdraw(uint256 assets, address receiver, address owner) external returns (uint256);
    function redeem(uint256 shares, address receiver, address owner) external returns (uint256);
}
