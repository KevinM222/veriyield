// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IYearnVault} from "./interfaces/IYearnVault.sol";
import {IStrategyControl} from "./interfaces/IStrategyControl.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";

/// @title Reporter
/// @notice Permissionless, rate-limited keeper. Callers choose an address that
/// is already an active vault strategy. They cannot choose amounts or recipients.
contract Reporter is ReentrancyGuard {
    address public immutable VAULT;

    mapping(address => uint256) public lastReport;
    uint256 public lastVaultReport;

    event Reported(address indexed strategy, uint256 profit, uint256 loss, address indexed caller);
    event Tended(address indexed strategy);

    error TooSoon(uint256 next);
    error Inactive();
    error TendNotReady();

    constructor(address vault_) {
        if (vault_ == address(0)) revert Inactive();
        VAULT = vault_;
    }

    function reportStrategy(address strategy) external nonReentrant {
        _pace(lastReport[strategy]);
        if (IYearnVault(VAULT).strategies(strategy).activation == 0) revert Inactive();
        lastReport[strategy] = block.timestamp;
        (uint256 profit, uint256 loss) = IStrategyControl(strategy).report();
        IYearnVault(VAULT).process_report(strategy);
        emit Reported(strategy, profit, loss, msg.sender);
    }

    function reportVaultIdle() external nonReentrant {
        _pace(lastVaultReport);
        lastVaultReport = block.timestamp;
        (uint256 profit, uint256 loss) = IYearnVault(VAULT).process_report(VAULT);
        emit Reported(VAULT, profit, loss, msg.sender);
    }

    function tend(address strategy) external nonReentrant {
        if (IYearnVault(VAULT).strategies(strategy).activation == 0) revert Inactive();
        (bool ready,) = IStrategyControl(strategy).tendTrigger();
        if (!ready) revert TendNotReady();
        IStrategyControl(strategy).tend();
        emit Tended(strategy);
    }

    function _pace(uint256 last) internal view {
        if (block.timestamp < last + BaseConstants.REPORT_INTERVAL) {
            revert TooSoon(last + BaseConstants.REPORT_INTERVAL);
        }
    }
}
