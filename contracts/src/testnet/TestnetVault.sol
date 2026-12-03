// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IYearnVault} from "../interfaces/IYearnVault.sol";

interface ITestnetStrategy {
    function deposit(uint256 assets, address receiver) external returns (uint256);
    function withdraw(uint256 assets, address receiver, address owner) external returns (uint256);
    function estimatedAssets() external view returns (uint256);
}

interface ITestnetHook {
    function available_deposit_limit(address receiver) external view returns (uint256);
    function post_deposit(address sender, address receiver, uint256 assets, uint256 shares) external;
}

/// @title TestnetVault
/// @notice Stand-in for Yearn VaultV3 on Base Sepolia, where the Yearn factory
/// and TokenizedStrategy have no code. Share math and the role bits the rest of
/// the system calls are here. Idle is withdrawn before the strategy. That idle
/// race is the same residual as mainnet: a withdraw-limit module is forbidden.
contract TestnetVault is ERC20 {
    using SafeERC20 for IERC20;

    address public immutable asset;
    address public immutable factory;
    address public roleManager;
    address public futureRoleManager;
    address public depositHook;
    address public strategy;
    bool public shutdown;
    uint256 public minimumIdle;
    uint256 public idle;
    uint256 public debt;

    mapping(address => uint256) public roles;
    IYearnVault.StrategyParams internal params;

    error NotAllowed();
    error BadAmount();
    error Closed();
    error TooMuchLoss();

    event Deposit(address indexed sender, address indexed receiver, uint256 assets, uint256 shares);
    event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares);
    event Reported(uint256 profit, uint256 loss);

    uint256 internal constant MAX_BPS = 10_000;

    constructor(address asset_, address roleManager_, address factory_) ERC20("VeriYield USDC Testnet", "vyUSDC-test") {
        if (asset_ == address(0) || roleManager_ == address(0) || factory_ == address(0)) revert BadAmount();
        if (block.chainid == 8453) revert Closed();
        asset = asset_;
        roleManager = roleManager_;
        factory = factory_;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function FACTORY() external view returns (address) {
        return factory;
    }

    function apiVersion() external pure returns (string memory) {
        return "testnet-mock";
    }

    function role_manager() external view returns (address) {
        return roleManager;
    }

    function future_role_manager() external view returns (address) {
        return futureRoleManager;
    }

    function deposit_hook() external view returns (address) {
        return depositHook;
    }

    function isShutdown() external view returns (bool) {
        return shutdown;
    }

    function totalIdle() external view returns (uint256) {
        return idle;
    }

    function totalDebt() external view returns (uint256) {
        return debt;
    }

    function minimum_total_idle() external view returns (uint256) {
        return minimumIdle;
    }

    function totalAssets() public view returns (uint256) {
        return idle + debt;
    }

    function pricePerShare() external view returns (uint256) {
        uint256 supply = totalSupply();
        if (supply == 0) return 1e6;
        return totalAssets() * 1e6 / supply;
    }

    function convertToShares(uint256 assets) public view returns (uint256) {
        uint256 supply = totalSupply();
        uint256 total = totalAssets();
        if (supply == 0 || total == 0) return assets;
        return assets * supply / total;
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        uint256 supply = totalSupply();
        if (supply == 0) return shares;
        return shares * totalAssets() / supply;
    }

    /// @notice Full share value. This does not simulate Aave liquidity.
    function maxWithdraw(address owner) external view returns (uint256) {
        return convertToAssets(balanceOf(owner));
    }

    function maxWithdraw(address owner, uint256) external view returns (uint256) {
        return convertToAssets(balanceOf(owner));
    }

    function maxRedeem(address owner_) external view returns (uint256) {
        return balanceOf(owner_);
    }

    function maxRedeem(address owner_, uint256) external view returns (uint256) {
        return balanceOf(owner_);
    }

    function maxDeposit(address receiver) external view returns (uint256) {
        if (shutdown) return 0;
        if (depositHook == address(0)) return type(uint256).max;
        return ITestnetHook(depositHook).available_deposit_limit(receiver);
    }

    function maxMint(address receiver) external view returns (uint256) {
        if (shutdown) return 0;
        if (depositHook == address(0)) return type(uint256).max;
        return convertToShares(ITestnetHook(depositHook).available_deposit_limit(receiver));
    }

    function strategies(address who) external view returns (IYearnVault.StrategyParams memory) {
        if (who != strategy) return IYearnVault.StrategyParams(0, 0, 0, 0);
        return params;
    }

    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        shares = convertToShares(assets);
        _deposit(assets, shares, receiver);
    }

    /// @notice ERC-4626 mint. Returns the assets pulled in.
    function mint(uint256 shares, address receiver) external returns (uint256 assets) {
        assets = _convertToAssetsUp(shares);
        _deposit(assets, shares, receiver);
    }

    /// @dev Yearn's 3-arg withdraw. Default max_loss is 0 (no loss).
    function withdraw(uint256 assets, address receiver, address owner_) external returns (uint256 shares) {
        shares = _sharesUp(assets);
        _exit(assets, shares, receiver, owner_, 0);
    }

    /// @notice Explicit max loss in basis points. 10_000 allows a 100% shortfall.
    /// @dev An amount above {maxWithdraw} reverts {BadAmount}. After Aave's
    /// 1-wei index rounding, that amount is often the exact sum that was
    /// deposited: the share value rounded down, and the shares required to
    /// withdraw the original amount no longer fit the balance. Withdraw
    /// {maxWithdraw}, or redeem shares, instead.
    /// @return shares Shares burned. Same return as Yearn's withdraw.
    function withdraw(uint256 assets, address receiver, address owner_, uint256 maxLoss)
        external
        returns (uint256 shares)
    {
        shares = _sharesUp(assets);
        _exit(assets, shares, receiver, owner_, maxLoss);
    }

    /// @dev Yearn's 5-arg withdraw. The strategy list is ignored; this vault has one lender.
    function withdraw(uint256 assets, address receiver, address owner_, uint256 maxLoss, address[] calldata)
        external
        returns (uint256 shares)
    {
        shares = _sharesUp(assets);
        _exit(assets, shares, receiver, owner_, maxLoss);
    }

    /// @dev Yearn's 3-arg redeem. Default max_loss is 100% (MAX_BPS).
    function redeem(uint256 shares, address receiver, address owner_) external returns (uint256 assets) {
        assets = _exit(convertToAssets(shares), shares, receiver, owner_, MAX_BPS);
    }

    /// @notice Explicit max loss in basis points. Returns assets paid out, like Yearn redeem.
    function redeem(uint256 shares, address receiver, address owner_, uint256 maxLoss)
        external
        returns (uint256 assets)
    {
        assets = _exit(convertToAssets(shares), shares, receiver, owner_, maxLoss);
    }

    /// @dev Yearn's 5-arg redeem. The strategy list is ignored.
    function redeem(uint256 shares, address receiver, address owner_, uint256 maxLoss, address[] calldata)
        external
        returns (uint256 assets)
    {
        assets = _exit(convertToAssets(shares), shares, receiver, owner_, maxLoss);
    }

    function add_strategy(address strategy_, bool) external {
        _onlyManager(1);
        if (strategy != address(0) || strategy_ == address(0)) revert BadAmount();
        strategy = strategy_;
        params.activation = block.timestamp;
        params.last_report = block.timestamp;
    }

    function update_max_debt_for_strategy(address strategy_, uint256 newMax) external {
        _onlyManager(128);
        if (strategy_ != strategy) revert BadAmount();
        params.max_debt = newMax;
    }

    function update_debt(address strategy_, uint256 target, uint256) external returns (uint256) {
        _onlyManager(64);
        if (strategy_ != strategy || strategy == address(0)) revert BadAmount();
        if (target > params.max_debt) target = params.max_debt;
        if (target > params.current_debt) {
            uint256 amt = target - params.current_debt;
            if (amt > idle) amt = idle;
            if (amt > 0) {
                idle -= amt;
                IERC20(asset).forceApprove(strategy, amt);
                ITestnetStrategy(strategy).deposit(amt, address(this));
                IERC20(asset).forceApprove(strategy, 0);
                params.current_debt += amt;
                debt += amt;
            }
        } else if (target < params.current_debt) {
            uint256 want = params.current_debt - target;
            uint256 got = ITestnetStrategy(strategy).withdraw(want, address(this), address(this));
            if (got > params.current_debt) got = params.current_debt;
            params.current_debt -= got;
            debt -= got;
            idle += got;
        }
        return params.current_debt;
    }

    function process_report(address strategy_) external returns (uint256 profit, uint256 loss) {
        _onlyManager(32);
        if (strategy_ != strategy) revert BadAmount();
        uint256 live = ITestnetStrategy(strategy).estimatedAssets();
        uint256 booked = params.current_debt;
        if (live >= booked) profit = live - booked;
        else loss = booked - live;
        params.current_debt = live;
        params.last_report = block.timestamp;
        debt = live;
        emit Reported(profit, loss);
    }

    function shutdown_vault() external {
        _onlyManager(8192);
        shutdown = true;
    }

    function set_deposit_hook(address hook, bool) external {
        if (msg.sender != roleManager) revert NotAllowed();
        depositHook = hook;
    }

    function set_minimum_total_idle(uint256 minimum) external {
        _onlyManager(1024);
        minimumIdle = minimum;
    }

    function set_role(address account, uint256 role) external {
        if (msg.sender != roleManager) revert NotAllowed();
        roles[account] = role;
    }

    function add_role(address account, uint256 role) external {
        if (msg.sender != roleManager) revert NotAllowed();
        roles[account] |= role;
    }

    function remove_role(address account, uint256 role) external {
        if (msg.sender != roleManager) revert NotAllowed();
        roles[account] &= ~role;
    }

    function transfer_role_manager(address next) external {
        if (msg.sender != roleManager || next == address(0)) revert NotAllowed();
        futureRoleManager = next;
    }

    function accept_role_manager() external {
        if (msg.sender != futureRoleManager) revert NotAllowed();
        roleManager = msg.sender;
        futureRoleManager = address(0);
    }

    function _deposit(uint256 assets, uint256 shares, address receiver) internal {
        if (shutdown || assets == 0 || shares == 0 || receiver == address(0)) revert BadAmount();
        if (depositHook != address(0)) {
            uint256 room = ITestnetHook(depositHook).available_deposit_limit(receiver);
            if (assets > room) revert BadAmount();
        }
        IERC20(asset).safeTransferFrom(msg.sender, address(this), assets);
        idle += assets;
        _mint(receiver, shares);
        if (depositHook != address(0)) {
            ITestnetHook(depositHook).post_deposit(msg.sender, receiver, assets, shares);
        }
        emit Deposit(msg.sender, receiver, assets, shares);
    }

    /// @return assetsOut Assets actually paid. Reverts when the shortfall exceeds maxLoss.
    function _exit(uint256 assets, uint256 shares, address receiver, address owner_, uint256 maxLoss)
        internal
        returns (uint256 assetsOut)
    {
        if (assets == 0 || shares == 0 || receiver == address(0) || maxLoss > MAX_BPS) revert BadAmount();
        if (shares > balanceOf(owner_)) revert BadAmount();
        if (msg.sender != owner_) _spendAllowance(owner_, msg.sender, shares);
        uint256 fromIdle = assets > idle ? idle : assets;
        idle -= fromIdle;
        uint256 rest = assets - fromIdle;
        uint256 got = 0;
        if (rest > 0 && strategy != address(0)) {
            // A revert here pays only the idle already set aside. The shortfall
            // check below still applies, so shares are not burned for a failed
            // strategy pull when the gap is larger than maxLoss.
            try ITestnetStrategy(strategy).withdraw(rest, address(this), address(this)) returns (uint256 pulled) {
                got = pulled;
            } catch {
                got = 0;
            }
            if (got > debt) got = debt;
            debt -= got;
            params.current_debt = debt;
        }
        assetsOut = fromIdle + got;
        uint256 shortfall = assets > assetsOut ? assets - assetsOut : 0;
        if (shortfall > (assets * maxLoss) / MAX_BPS) revert TooMuchLoss();
        _burn(owner_, shares);
        if (assetsOut > 0) IERC20(asset).safeTransfer(receiver, assetsOut);
        emit Withdraw(msg.sender, receiver, owner_, assetsOut, shares);
    }

    function _sharesUp(uint256 assets) internal view returns (uint256) {
        uint256 supply = totalSupply();
        uint256 total = totalAssets();
        if (supply == 0 || total == 0) return assets;
        return (assets * supply + total - 1) / total;
    }

    function _convertToAssetsUp(uint256 shares) internal view returns (uint256) {
        uint256 supply = totalSupply();
        if (supply == 0) return shares;
        uint256 total = totalAssets();
        return (shares * total + supply - 1) / supply;
    }

    function _onlyManager(uint256 bit) internal view {
        if (msg.sender == roleManager) return;
        if (roles[msg.sender] & bit == 0) revert NotAllowed();
    }
}
