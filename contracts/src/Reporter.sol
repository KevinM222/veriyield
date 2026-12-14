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

    constructor(address vault_) {
        if (vault_ == address(0)) revert Inactive();
        VAULT = vault_;
    }

    function reportStrategy(address strategy) external nonReentrant {
        if (IYearnVault(VAULT).strategies(strategy).activation == 0) revert Inactive();
        // A detected shortfall reports immediately. Healthy reports stay on the 12h cooldown.
        // Illiquidity (Aave cash below book) is not a loss and does not take this path.
        if (!_impaired(strategy)) _pace(lastReport[strategy]);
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

    /// @notice Calls {IStrategyControl.tend} when the strategy says it is ready.
    /// A false trigger is a no-op. It does not revert.
    function tend(address strategy) external nonReentrant {
        if (IYearnVault(VAULT).strategies(strategy).activation == 0) revert Inactive();
        (bool ready,) = IStrategyControl(strategy).tendTrigger();
        if (!ready) return;
        IStrategyControl(strategy).tend();
        emit Tended(strategy);
    }

    /// @dev Compares a live estimate with the vault's booked debt. Dust of 1 unit is ignored.
    function _impaired(address strategy) internal view returns (bool) {
        (bool ok, bytes memory data) = strategy.staticcall(abi.encodeWithSignature("estimatedAssets()"));
        if (!ok || data.length < 32) return false;
        uint256 assets = abi.decode(data, (uint256));
        uint256 debt = IYearnVault(VAULT).strategies(strategy).current_debt;
        return debt > assets && debt - assets > 1;
    }

    function _pace(uint256 last) internal view {
        if (block.timestamp < last + BaseConstants.REPORT_INTERVAL) {
            revert TooSoon(last + BaseConstants.REPORT_INTERVAL);
        }
    }
}
