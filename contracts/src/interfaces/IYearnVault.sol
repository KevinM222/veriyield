// SPDX-License-Identifier: AGPL-3.0
pragma solidity >=0.8.20;

interface IYearnVault {
    struct StrategyParams {
        uint256 activation;
        uint256 last_report;
        uint256 current_debt;
        uint256 max_debt;
    }

    function asset() external view returns (address);
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function totalSupply() external view returns (uint256);
    function balanceOf(address owner) external view returns (uint256);
    function totalAssets() external view returns (uint256);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function convertToShares(uint256 assets) external view returns (uint256);
    function maxDeposit(address receiver) external view returns (uint256);
    function maxWithdraw(address owner) external view returns (uint256);
    function maxRedeem(address owner) external view returns (uint256);
    function previewRedeem(uint256 shares) external view returns (uint256);
    function pricePerShare() external view returns (uint256);

    function deposit(uint256 assets, address receiver) external returns (uint256);
    function withdraw(uint256 assets, address receiver, address owner) external returns (uint256);
    function withdraw(uint256 assets, address receiver, address owner, uint256 maxLoss) external returns (uint256);
    function withdraw(uint256 assets, address receiver, address owner, uint256 maxLoss, address[] calldata strategies)
        external
        returns (uint256);
    function redeem(uint256 shares, address receiver, address owner) external returns (uint256);
    function redeem(uint256 shares, address receiver, address owner, uint256 maxLoss) external returns (uint256);
    function redeem(uint256 shares, address receiver, address owner, uint256 maxLoss, address[] calldata strategies)
        external
        returns (uint256);

    function FACTORY() external view returns (address);
    function apiVersion() external view returns (string memory);
    function strategies(address strategy) external view returns (StrategyParams memory);
    function default_queue(uint256 index) external view returns (address);
    function get_default_queue() external view returns (address[] memory);
    function use_default_queue() external view returns (bool);
    function auto_allocate() external view returns (bool);
    function minimum_total_idle() external view returns (uint256);
    function deposit_limit() external view returns (uint256);
    function deposit_hook() external view returns (address);
    function withdraw_hook() external view returns (address);
    function transfer_hook() external view returns (address);
    function accountant() external view returns (address);
    function roles(address account) external view returns (uint256);
    function role_manager() external view returns (address);
    function future_role_manager() external view returns (address);
    function isShutdown() external view returns (bool);
    function isPaused() external view returns (bool);
    function totalIdle() external view returns (uint256);
    function totalDebt() external view returns (uint256);
    function profitMaxUnlockTime() external view returns (uint256);

    function setName(string calldata newName) external;
    function setSymbol(string calldata newSymbol) external;
    function set_accountant(address newAccountant) external;
    function set_default_queue(address[] calldata newQueue) external;
    function set_use_default_queue(bool useDefault) external;
    function set_auto_allocate(bool autoAllocate) external;
    function set_deposit_limit(uint256 limit, bool overrideHook) external;
    function set_deposit_hook(address hook, bool overrideLimit) external;
    function set_withdraw_hook(address hook) external;
    function set_transfer_hook(address hook) external;
    function set_minimum_total_idle(uint256 minimum) external;
    function setProfitMaxUnlockTime(uint256 unlockTime) external;
    function set_role(address account, uint256 role) external;
    function add_role(address account, uint256 role) external;
    function remove_role(address account, uint256 role) external;
    function transfer_role_manager(address newManager) external;
    function accept_role_manager() external;
    function setPaused(bool paused) external;
    function shutdown_vault() external;
    function add_strategy(address strategy, bool addToQueue) external;
    function revoke_strategy(address strategy) external;
    function force_revoke_strategy(address strategy) external;
    function update_max_debt_for_strategy(address strategy, uint256 newMaxDebt) external;
    function update_debt(address strategy, uint256 targetDebt, uint256 maxLoss) external returns (uint256);
    function process_report(address strategy) external returns (uint256 gain, uint256 loss);
    function buy_debt(address strategy, uint256 amount) external;
}

interface IYearnVaultFactory {
    function deploy_new_vault(
        address asset,
        string calldata name,
        string calldata symbol,
        address roleManager,
        uint256 profitMaxUnlockTime
    ) external returns (address);

    function apiVersion() external view returns (string memory);
    function vault_original() external view returns (address);
    function governance() external view returns (address);
    function pendingGovernance() external view returns (address);
    function shutdown() external view returns (bool);
    function set_protocol_fee_recipient(address newRecipient) external;
    function set_protocol_fee_bps(uint16 newFeeBps) external;
    function protocol_fee_config() external view returns (uint16 feeBps, address recipient);
    function protocol_fee_config(address vault) external view returns (uint16 feeBps, address recipient);
    function use_custom_protocol_fee(address vault) external view returns (bool);
    function set_custom_protocol_fee_bps(address vault, uint16 newCustomProtocolFee) external;
}
