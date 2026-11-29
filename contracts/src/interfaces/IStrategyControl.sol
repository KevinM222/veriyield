// SPDX-License-Identifier: AGPL-3.0
pragma solidity >=0.8.20;

/// @notice The TokenizedStrategy surface our modules call. Implemented by the
/// deployed v3.1.1 implementation via the strategy's fallback.
interface IStrategyControl {
    function asset() external view returns (address);
    function management() external view returns (address);
    function pendingManagement() external view returns (address);
    function keeper() external view returns (address);
    function emergencyAdmin() external view returns (address);
    function performanceFee() external view returns (uint16);
    function performanceFeeRecipient() external view returns (address);
    function profitMaxUnlockTime() external view returns (uint256);
    function isShutdown() external view returns (bool);
    function lastTotalAssets() external view returns (uint256);

    function report() external returns (uint256 profit, uint256 loss);
    function tend() external;
    function tendTrigger() external view returns (bool, bytes memory);

    function setPerformanceFee(uint16 fee) external;
    function setPerformanceFeeRecipient(address recipient) external;
    function setProfitMaxUnlockTime(uint256 unlockTime) external;
    function setKeeper(address keeper) external;
    function setEmergencyAdmin(address admin) external;
    function setPendingManagement(address pending) external;
    function acceptManagement() external;
    function setName(string calldata newName) external;
    function shutdownStrategy() external;
    function emergencyWithdraw(uint256 amount) external;
    function setPaused(bool paused) external;
}
