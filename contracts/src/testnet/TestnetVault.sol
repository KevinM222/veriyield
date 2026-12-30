// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IYearnVault} from "../interfaces/IYearnVault.sol";
import {ChainConfig} from "../libraries/ChainConfig.sol";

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
/// the system calls are here. Withdrawals pull idle first, then each strategy
/// in the default queue. That idle race is the same residual as mainnet: a
/// withdraw-limit module is forbidden.
///
/// `process_report(address(this))` books idle the way Yearn does, from the
/// token balance versus the idle accountant. While the vault is shut, a debt
/// increase reverts and any other debt update is forced to 0, matching
/// VaultV3 3.0.4.
contract TestnetVault is ERC20 {
    using SafeERC20 for IERC20;

    address public immutable asset;
    address public immutable factory;
    address public roleManager;
    address public futureRoleManager;
    address public depositHook;
    bool public shutdown;
    uint256 public minimumIdle;
    uint256 public idle;
    uint256 public debt;

    mapping(address => uint256) public roles;
    mapping(address => IYearnVault.StrategyParams) internal _strategyParams;
    address[] internal _strategies;
    address[] internal _queue;

    error NotAllowed();
    error BadAmount();
    error Closed();
    error TooMuchLoss();

    event Deposit(address indexed sender, address indexed receiver, uint256 assets, uint256 shares);
    event Withdraw(
        address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares
    );
    event Reported(uint256 profit, uint256 loss);

    uint256 internal constant MAX_BPS = 10_000;

    constructor(address asset_, address roleManager_, address factory_) ERC20("VeriYield USDC Testnet", "vyUSDC-test") {
        if (asset_ == address(0) || roleManager_ == address(0) || factory_ == address(0)) revert BadAmount();
        if (ChainConfig.isMainnet(block.chainid)) revert Closed();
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

    /// @notice The first strategy added. The Aave lender stays first so existing
    /// readers of `strategy()` keep seeing it when a second strategy is added.
    function strategy() external view returns (address) {
        return _strategies.length == 0 ? address(0) : _strategies[0];
    }

    function get_default_queue() external view returns (address[] memory) {
        return _queue;
    }

    function default_queue(uint256 index) external view returns (address) {
        return _queue[index];
    }

    function strategies(address who) external view returns (IYearnVault.StrategyParams memory) {
        return _strategyParams[who];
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

    /// @dev Rounds down. While price per share is below 1, this can return
    /// shares that `convertToAssets` prices at 0. `deposit` and `mint` reject
    /// that case. The view itself is unchanged, so `maxDeposit` stays a maximum.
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

    /// @notice Full share balance. This is the full-exit amount.
    /// While price per share is below 1, a partial redeem worth 0 assets
    /// reverts {BadAmount}. Redeeming this full balance burns the shares
    /// and pays 0 when that balance is worth 0 assets.
    function maxRedeem(address owner_) external view returns (uint256) {
        return balanceOf(owner_);
    }

    /// @notice Full share balance. This is the full-exit amount.
    /// While price per share is below 1, a partial redeem worth 0 assets
    /// reverts {BadAmount}. Redeeming this full balance burns the shares
    /// and pays 0 when that balance is worth 0 assets.
    function maxRedeem(address owner_, uint256) external view returns (uint256) {
        return balanceOf(owner_);
    }

    /// @notice Maximum assets `receiver` may deposit. This is not a minimum.
    /// While price per share is below 1, a 1-unit deposit can still be inside
    /// this maximum and revert, because the shares it would mint are worth 0.
    function maxDeposit(address receiver) external view returns (uint256) {
        if (shutdown) return 0;
        if (depositHook == address(0)) return type(uint256).max;
        return ITestnetHook(depositHook).available_deposit_limit(receiver);
    }

    /// @notice Maximum shares `receiver` may mint. This is not a minimum.
    /// A mint of shares that `convertToAssets` prices at 0 reverts.
    function maxMint(address receiver) external view returns (uint256) {
        if (shutdown) return 0;
        if (depositHook == address(0)) return type(uint256).max;
        return convertToShares(ITestnetHook(depositHook).available_deposit_limit(receiver));
    }

    /// @notice Deposit assets and mint shares.
    /// @dev Reverts when the minted shares would convert back to 0 assets.
    /// `maxDeposit` can still be above that amount. See {maxDeposit}.
    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        shares = convertToShares(assets);
        // A share that converts back to 0 assets cannot be redeemed for value.
        // Refuse the deposit so the caller keeps the USDC.
        if (shares == 0 || convertToAssets(shares) == 0) revert BadAmount();
        _deposit(assets, shares, receiver);
    }

    /// @notice ERC-4626 mint. Returns the assets pulled in.
    /// @dev Reverts when those shares convert back to 0 assets.
    function mint(uint256 shares, address receiver) external returns (uint256 assets) {
        assets = _convertToAssetsUp(shares);
        if (shares == 0 || convertToAssets(shares) == 0) revert BadAmount();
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

    /// @dev Yearn's 5-arg withdraw. A non-empty list replaces the default queue.
    function withdraw(uint256 assets, address receiver, address owner_, uint256 maxLoss, address[] calldata queue)
        external
        returns (uint256 shares)
    {
        shares = _sharesUp(assets);
        _exitQueue(assets, shares, receiver, owner_, maxLoss, queue);
    }

    /// @dev Yearn's 3-arg redeem. Default max_loss is 100% (MAX_BPS).
    /// A zero-value redeem burns shares and pays 0 only when it exits the
    /// owner's entire balance. A partial zero-value redeem reverts, so it
    /// cannot burn a share that still belongs to a larger claim.
    function redeem(uint256 shares, address receiver, address owner_) external returns (uint256 assets) {
        assets = convertToAssets(shares);
        if (assets == 0) return _redeemZero(shares, receiver, owner_);
        assets = _exit(assets, shares, receiver, owner_, MAX_BPS);
    }

    /// @notice Explicit max loss in basis points. Returns assets paid out, like Yearn redeem.
    function redeem(uint256 shares, address receiver, address owner_, uint256 maxLoss)
        external
        returns (uint256 assets)
    {
        assets = convertToAssets(shares);
        if (assets == 0) return _redeemZero(shares, receiver, owner_);
        assets = _exit(assets, shares, receiver, owner_, maxLoss);
    }

    /// @dev Yearn's 5-arg redeem. A non-empty list replaces the default queue.
    function redeem(uint256 shares, address receiver, address owner_, uint256 maxLoss, address[] calldata queue)
        external
        returns (uint256 assets)
    {
        assets = convertToAssets(shares);
        if (assets == 0) return _redeemZero(shares, receiver, owner_);
        assets = _exitQueue(assets, shares, receiver, owner_, maxLoss, queue);
    }

    /// @dev Burn an owner's entire zero-value balance and pay nothing.
    /// A partial amount reverts. The check uses the owner's balance, not the
    /// caller's allowance, so a spender cannot burn one share of a larger claim.
    /// Idle is not required.
    function _redeemZero(uint256 shares, address receiver, address owner_) internal returns (uint256) {
        if (shares == 0 || receiver == address(0) || shares != balanceOf(owner_)) revert BadAmount();
        if (msg.sender != owner_) _spendAllowance(owner_, msg.sender, shares);
        _burn(owner_, shares);
        emit Withdraw(msg.sender, receiver, owner_, 0, shares);
        return 0;
    }

    function add_strategy(address strategy_, bool addToQueue) external {
        _onlyManager(1);
        if (strategy_ == address(0) || strategy_ == address(this)) revert BadAmount();
        if (_strategyParams[strategy_].activation != 0) revert BadAmount();
        _strategyParams[strategy_].activation = block.timestamp;
        _strategyParams[strategy_].last_report = block.timestamp;
        _strategies.push(strategy_);
        if (addToQueue) _queue.push(strategy_);
    }

    function update_max_debt_for_strategy(address strategy_, uint256 newMax) external {
        _onlyManager(128);
        if (_strategyParams[strategy_].activation == 0) revert BadAmount();
        _strategyParams[strategy_].max_debt = newMax;
    }

    function update_debt(address strategy_, uint256 target, uint256) external returns (uint256) {
        _onlyManager(64);
        IYearnVault.StrategyParams storage sp = _strategyParams[strategy_];
        if (sp.activation == 0) revert BadAmount();
        // Yearn 3.0.4 forces the target to 0 while shut, so debt cannot increase.
        // An increase reverts. A decrease, including one that asked for a partial
        // pull, withdraws the whole position.
        if (shutdown) {
            if (target > sp.current_debt) revert Closed();
            target = 0;
        } else if (target > sp.max_debt) {
            target = sp.max_debt;
        }
        if (target > sp.current_debt) {
            uint256 amt = target - sp.current_debt;
            if (amt > idle) amt = idle;
            if (amt > 0) {
                idle -= amt;
                IERC20(asset).forceApprove(strategy_, amt);
                uint256 credited = ITestnetStrategy(strategy_).deposit(amt, address(this));
                IERC20(asset).forceApprove(strategy_, 0);
                if (credited > amt) credited = amt;
                // Book what the strategy can recover, not the USDC that left idle.
                // Aave's index can credit one unit less than the amount supplied.
                sp.current_debt += credited;
                debt += credited;
                uint256 live = ITestnetStrategy(strategy_).estimatedAssets();
                if (sp.current_debt > live) {
                    uint256 extra = sp.current_debt - live;
                    sp.current_debt = live;
                    debt -= extra;
                }
            }
        } else if (target < sp.current_debt) {
            uint256 want = sp.current_debt - target;
            uint256 cashBefore = IERC20(asset).balanceOf(address(this));
            uint256 got = ITestnetStrategy(strategy_).withdraw(want, address(this), address(this));
            uint256 received = IERC20(asset).balanceOf(address(this)) - cashBefore;
            if (got > received) got = received;
            if (got > sp.current_debt) got = sp.current_debt;
            sp.current_debt -= got;
            debt -= got;
            idle += got;
            uint256 live = ITestnetStrategy(strategy_).estimatedAssets();
            if (sp.current_debt > live) {
                uint256 extra = sp.current_debt - live;
                sp.current_debt = live;
                debt -= extra;
            }
        }
        return sp.current_debt;
    }

    /// @notice Book a strategy, or the vault itself for idle.
    /// Idle uses the token balance versus the accountant, which is how Yearn
    /// reports profit that was sent straight to the vault.
    function process_report(address strategy_) external returns (uint256 profit, uint256 loss) {
        _onlyManager(32);
        if (strategy_ == address(this)) {
            uint256 actual = IERC20(asset).balanceOf(address(this));
            if (actual >= idle) profit = actual - idle;
            else loss = idle - actual;
            idle = actual;
            emit Reported(profit, loss);
            return (profit, loss);
        }
        IYearnVault.StrategyParams storage sp = _strategyParams[strategy_];
        if (sp.activation == 0) revert BadAmount();
        uint256 live = ITestnetStrategy(strategy_).estimatedAssets();
        uint256 booked = sp.current_debt;
        if (live >= booked) profit = live - booked;
        else loss = booked - live;
        sp.current_debt = live;
        sp.last_report = block.timestamp;
        debt = debt - booked + live;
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

    function _exit(uint256 assets, uint256 shares, address receiver, address owner_, uint256 maxLoss)
        internal
        returns (uint256 assetsOut)
    {
        return _exitFrom(assets, shares, receiver, owner_, maxLoss, _queue);
    }

    function _exitQueue(
        uint256 assets,
        uint256 shares,
        address receiver,
        address owner_,
        uint256 maxLoss,
        address[] calldata queue
    ) internal returns (uint256 assetsOut) {
        if (queue.length == 0) return _exit(assets, shares, receiver, owner_, maxLoss);
        return _exitFrom(assets, shares, receiver, owner_, maxLoss, queue);
    }

    /// @return assetsOut Assets actually paid. Reverts when the shortfall exceeds maxLoss.
    function _exitFrom(
        uint256 assets,
        uint256 shares,
        address receiver,
        address owner_,
        uint256 maxLoss,
        address[] memory queue
    ) internal returns (uint256 assetsOut) {
        if (assets == 0 || shares == 0 || receiver == address(0) || maxLoss > MAX_BPS) revert BadAmount();
        if (shares > balanceOf(owner_)) revert BadAmount();
        if (msg.sender != owner_) _spendAllowance(owner_, msg.sender, shares);
        uint256 fromIdle = assets > idle ? idle : assets;
        idle -= fromIdle;
        uint256 rest = assets - fromIdle;
        uint256 got = _pullQueue(rest, queue);
        assetsOut = fromIdle + got;
        uint256 shortfall = assets > assetsOut ? assets - assetsOut : 0;
        if (shortfall > (assets * maxLoss) / MAX_BPS) revert TooMuchLoss();
        _burn(owner_, shares);
        if (assetsOut > 0) IERC20(asset).safeTransfer(receiver, assetsOut);
        emit Withdraw(msg.sender, receiver, owner_, assetsOut, shares);
    }

    /// @dev Idle is already taken. Walk the queue until `rest` is filled or the
    /// queue ends. A strategy that reverts is skipped. The same shortfall check
    /// as a single lender still applies, so shares are not burned for a gap
    /// larger than maxLoss.
    function _pullQueue(uint256 rest, address[] memory queue) internal returns (uint256 got) {
        uint256 n = queue.length;
        for (uint256 i = 0; i < n && rest > 0; ++i) {
            address s = queue[i];
            IYearnVault.StrategyParams storage sp = _strategyParams[s];
            if (sp.activation == 0 || sp.current_debt == 0) continue;
            uint256 want = rest > sp.current_debt ? sp.current_debt : rest;
            uint256 pulled;
            uint256 cashBefore = IERC20(asset).balanceOf(address(this));
            try ITestnetStrategy(s).withdraw(want, address(this), address(this)) returns (uint256 amount) {
                pulled = amount;
            } catch {
                pulled = 0;
            }
            uint256 received = IERC20(asset).balanceOf(address(this)) - cashBefore;
            if (pulled > received) pulled = received;
            if (pulled > sp.current_debt) pulled = sp.current_debt;
            if (pulled > rest) pulled = rest;
            sp.current_debt -= pulled;
            debt -= pulled;
            uint256 live = ITestnetStrategy(s).estimatedAssets();
            if (sp.current_debt > live) {
                uint256 extra = sp.current_debt - live;
                sp.current_debt = live;
                debt -= extra;
            }
            got += pulled;
            rest -= pulled;
        }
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
