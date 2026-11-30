// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IStrategyControl} from "./interfaces/IStrategyControl.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";

/// @title StrategyManagerLock
/// @notice Permanent `management` for one TokenizedStrategy. There is no
/// handoff, keeper, emergency admin, fee, pause, or arbitrary call.
contract StrategyManagerLock is ReentrancyGuard {
    address public immutable OWNER;
    address public immutable DEPLOYER;

    address public strategy;
    bool public accepted;
    bool public closed;

    event UnlockTimeSet(uint256 oldUnlock, uint256 newUnlock);
    event ManagementAccepted(address strategy);
    event NameSet(string name);
    event ConfigurationClosed();

    error NotOwner();
    error NotDeployer();
    error AlreadyClosed();
    error BadStrategy();
    error AlreadyAccepted();

    constructor(address owner_, address deployer_) {
        if (owner_ == address(0) || deployer_ == address(0)) revert NotOwner();
        OWNER = owner_;
        DEPLOYER = deployer_;
    }

    modifier onlyOwner() {
        if (msg.sender != OWNER) revert NotOwner();
        _;
    }

    function commitStrategy(address strategy_) external nonReentrant {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (closed || strategy != address(0)) revert AlreadyClosed();
        if (strategy_ == address(0)) revert BadStrategy();
        if (IStrategyControl(strategy_).asset() != BaseConstants.USDC) revert BadStrategy();
        if (IStrategyControl(strategy_).pendingManagement() != address(this)) revert BadStrategy();
        strategy = strategy_;
    }

    /// @notice One-time accept. Clears pendingManagement inside TokenizedStrategy.
    function acceptManagement() external nonReentrant {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (closed || accepted || strategy == address(0)) revert AlreadyAccepted();
        accepted = true;
        IStrategyControl(strategy).acceptManagement();
        emit ManagementAccepted(strategy);
    }

    function close() external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (!accepted) revert AlreadyAccepted();
        closed = true;
        emit ConfigurationClosed();
    }

    function setProfitMaxUnlockTime(uint256 newUnlock) external nonReentrant onlyOwner {
        uint256 oldUnlock = IStrategyControl(strategy).profitMaxUnlockTime();
        IStrategyControl(strategy).setProfitMaxUnlockTime(newUnlock);
        emit UnlockTimeSet(oldUnlock, newUnlock);
    }

    function setName(string calldata newName) external nonReentrant onlyOwner {
        IStrategyControl(strategy).setName(newName);
        emit NameSet(newName);
    }
}
