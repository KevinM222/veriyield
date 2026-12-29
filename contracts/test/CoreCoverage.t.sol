// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";

/// @dev Six-decimal token with no fork.
contract CovToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract CovHook {
    uint256 public room = type(uint256).max;

    function setRoom(uint256 room_) external {
        room = room_;
    }

    function available_deposit_limit(address) external view returns (uint256) {
        return room;
    }

    function post_deposit(address, address, uint256, uint256) external {}
}

/// @dev Configurable strategy for vault booking branches.
contract CovStrategy {
    IERC20 public immutable asset;
    address public immutable vault;
    uint256 public held;
    uint256 public creditBonus;
    uint256 public liveOverride;
    bool public useLiveOverride;
    bool public revertWithdraw;
    uint256 public withdrawPay;
    bool public useWithdrawPay;
    uint256 public reportedPull;
    bool public useReportedPull;

    constructor(address asset_, address vault_) {
        asset = IERC20(asset_);
        vault = vault_;
    }

    function setCreditBonus(uint256 bonus) external {
        creditBonus = bonus;
    }

    function setLive(uint256 live) external {
        useLiveOverride = true;
        liveOverride = live;
    }

    function clearLive() external {
        useLiveOverride = false;
    }

    function setRevertWithdraw(bool value) external {
        revertWithdraw = value;
    }

    function setWithdrawPay(uint256 pay) external {
        useWithdrawPay = true;
        withdrawPay = pay;
    }

    function setReportedPull(uint256 pull) external {
        useReportedPull = true;
        reportedPull = pull;
    }

    function clearReportedPull() external {
        useReportedPull = false;
        reportedPull = 0;
    }

    function deposit(uint256 assets, address) external returns (uint256 credited) {
        require(msg.sender == vault, "only vault");
        asset.transferFrom(msg.sender, address(this), assets);
        held += assets;
        credited = assets + creditBonus;
    }

    function withdraw(uint256 assets, address receiver, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        if (revertWithdraw) revert("nope");
        uint256 pay = assets > held ? held : assets;
        if (useWithdrawPay) pay = withdrawPay;
        if (pay > 0 && asset.balanceOf(address(this)) >= pay) asset.transfer(receiver, pay);
        if (held >= assets) held -= assets;
        else held = 0;
        if (useReportedPull) return reportedPull;
        return pay;
    }

    function estimatedAssets() external view returns (uint256) {
        if (useLiveOverride) return liveOverride;
        return held;
    }

    function donate(uint256 amount) external {
        held += amount;
    }
}

contract CovGuardVault {
    uint256 public totalAssets;
    uint256 public idle;
    uint256 public debt;
    bool public shutdown;

    function set(uint256 assets, uint256 idle_, uint256 debt_) external {
        totalAssets = assets;
        idle = idle_;
        debt = debt_;
    }

    function setShutdown(bool value) external {
        shutdown = value;
    }

    function totalIdle() external view returns (uint256) {
        return idle;
    }

    function isShutdown() external view returns (bool) {
        return shutdown;
    }

    function strategies(address) external view returns (uint256, uint256, uint256, uint256) {
        return (1, block.timestamp, debt, 100e6);
    }

    function update_debt(address, uint256 target, uint256) external returns (uint256) {
        debt = target;
        return target;
    }

    function update_max_debt_for_strategy(address, uint256) external {}

    function shutdown_vault() external {
        shutdown = true;
    }
}

contract CovTwoKey {
    bool public twoKeyShutdown;
    bool public requireConfirm;
    mapping(bytes32 => bool) public operationConfirmed;
    address public guardian;

    function set(bool value) external {
        twoKeyShutdown = value;
    }

    function setRequire(bool value) external {
        requireConfirm = value;
    }

    function confirm(bytes32 op) external {
        operationConfirmed[op] = true;
    }

    function setGuardian(address who) external {
        guardian = who;
    }

    function requiresLooseningConfirm() external view returns (bool) {
        return requireConfirm;
    }
}

contract CovHookDeRisk {
    uint256 public cap = 1_000e6;
    uint256 public pausedUntil;

    function pauseFor(uint256 until) external {
        pausedUntil = until;
    }

    function lowerCap(uint256 newCap) external {
        cap = newCap;
    }
}

contract CovStrategyControl {
    address public emergencyAdmin;
    bool public shutdown;

    constructor(address admin) {
        emergencyAdmin = admin;
    }

    function shutdownStrategy() external {
        shutdown = true;
    }

    function emergencyWithdraw(uint256) external {}
}

contract CovTimelock {
    function hashOperation(address, uint256, bytes calldata, bytes32, bytes32) external pure returns (bytes32) {
        return bytes32(uint256(1));
    }

    function cancel(bytes32) external {}

    function updateDelay(uint256) external {}

    function grantRole(bytes32, address) external {}

    function revokeRole(bytes32, address) external {}

    function renounceRole(bytes32, address) external {}
}

contract CovSafe {
    uint256 public threshold;

    constructor(uint256 threshold_) {
        threshold = threshold_;
    }

    function getThreshold() external view returns (uint256) {
        return threshold;
    }
}

contract CovRoleVault {
    address public immutable FACTORY;
    address public immutable asset;
    address public role_manager;
    address public future_role_manager;
    mapping(address => uint256) public roles;
    string public name = "n";
    string public symbol = "s";

    constructor(address factory_, address asset_, address manager_) {
        FACTORY = factory_;
        asset = asset_;
        role_manager = manager_;
    }

    function setFuture(address next) external {
        future_role_manager = next;
    }

    function setManager(address next) external {
        role_manager = next;
    }

    function accept_role_manager() external {
        role_manager = msg.sender;
        future_role_manager = address(0);
    }

    function set_role(address account, uint256 bits) external {
        roles[account] = bits;
    }

    function add_role(address account, uint256 bits) external {
        roles[account] |= bits;
    }

    function remove_role(address account, uint256 bits) external {
        roles[account] &= ~bits;
    }

    function setName(string calldata newName) external {
        name = newName;
    }

    function setSymbol(string calldata newSymbol) external {
        symbol = newSymbol;
    }
}

contract CovLockStrategy {
    address public asset;
    address public pendingManagement;
    uint256 public profitMaxUnlockTime;
    string public name;

    constructor(address asset_, address pending_) {
        asset = asset_;
        pendingManagement = pending_;
    }

    function acceptManagement() external {
        pendingManagement = address(0);
    }

    function setProfitMaxUnlockTime(uint256 unlock) external {
        profitMaxUnlockTime = unlock;
    }

    function setName(string calldata newName) external {
        name = newName;
    }
}

contract TestnetVaultCoverageTest is Test {
    CovToken internal token;
    TestnetVault internal vault;
    CovStrategy internal strategy;
    CovHook internal hook;
    address internal factory = address(uint160(uint256(keccak256("cov.factory"))));

    function setUp() public {
        vm.warp(1_700_000_000);
        token = new CovToken();
        vault = new TestnetVault(address(token), address(this), factory);
        strategy = new CovStrategy(address(token), address(vault));
        hook = new CovHook();
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), type(uint256).max);
        token.mint(address(this), 1_000_000e6);
        token.approve(address(vault), type(uint256).max);
    }

    function test_constructorAndViews() public {
        vm.expectRevert(TestnetVault.BadAmount.selector);
        new TestnetVault(address(0), address(this), factory);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        new TestnetVault(address(token), address(0), factory);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        new TestnetVault(address(token), address(this), address(0));

        TestnetVault empty = new TestnetVault(address(token), address(this), factory);
        assertEq(empty.strategy(), address(0));
        assertEq(vault.strategy(), address(strategy));
        assertEq(vault.apiVersion(), "testnet-mock");
        assertEq(vault.FACTORY(), factory);
        assertEq(vault.default_queue(0), address(strategy));
        assertEq(vault.role_manager(), address(this));
        assertEq(vault.future_role_manager(), address(0));
        assertEq(vault.deposit_hook(), address(0));
        assertFalse(vault.isShutdown());
        assertEq(vault.minimum_total_idle(), 0);
        assertEq(empty.pricePerShare(), 1e6);
        assertEq(empty.convertToShares(5), 5);
        assertEq(empty.convertToAssets(5), 5);
        assertEq(vault.maxWithdraw(address(this), 0), vault.convertToAssets(vault.balanceOf(address(this))));
        assertEq(vault.maxRedeem(address(this), 0), vault.balanceOf(address(this)));
        assertEq(vault.maxDeposit(address(this)), type(uint256).max);
        assertEq(vault.maxMint(address(this)), type(uint256).max);
        vault.shutdown_vault();
        assertEq(vault.maxDeposit(address(this)), 0);
        assertEq(vault.maxMint(address(this)), 0);
    }

    function test_depositMintWithdrawRedeemOverloadsAndHook() public {
        vault.set_deposit_hook(address(hook), false);
        hook.setRoom(50e6);
        assertEq(vault.maxDeposit(address(this)), 50e6);
        assertEq(vault.maxMint(address(this)), vault.convertToShares(50e6));
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(51e6, address(this));

        hook.setRoom(type(uint256).max);
        uint256 shares = vault.deposit(100e6, address(this));
        assertEq(shares, 100e6);
        uint256 minted = vault.mint(10e6, address(this));
        assertEq(minted, 10e6);

        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1e6, address(0));
        vault.shutdown_vault();
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1e6, address(this));
    }

    function test_withdrawAndRedeemPaths() public {
        vault.deposit(200e6, address(this));
        assertEq(vault.balanceOf(address(this)), 200e6);
        assertEq(vault.totalIdle(), 200e6);
        assertEq(vault.totalAssets(), 200e6);

        vault.update_debt(address(strategy), 80e6, 0);
        assertEq(vault.strategies(address(strategy)).current_debt, 80e6);
        assertEq(vault.totalIdle(), 120e6);
        assertEq(vault.totalDebt(), 80e6);
        assertEq(vault.totalAssets(), 200e6);
        assertEq(token.balanceOf(address(strategy)), 80e6);

        uint256 cash = token.balanceOf(address(this));
        uint256 burned = vault.withdraw(10e6, address(this), address(this));
        assertEq(burned, 10e6);
        assertEq(vault.balanceOf(address(this)), 190e6);
        assertEq(token.balanceOf(address(this)), cash + 10e6);
        assertEq(vault.totalIdle(), 110e6);
        assertEq(vault.totalAssets(), 190e6);

        cash = token.balanceOf(address(this));
        burned = vault.withdraw(10e6, address(this), address(this), 0, new address[](0));
        assertEq(burned, 10e6);
        assertEq(vault.balanceOf(address(this)), 180e6);
        assertEq(token.balanceOf(address(this)), cash + 10e6);
        assertEq(vault.totalIdle(), 100e6);
        assertEq(vault.totalAssets(), 180e6);

        address[] memory q = new address[](1);
        q[0] = address(strategy);
        cash = token.balanceOf(address(this));
        burned = vault.withdraw(90e6, address(this), address(this), 0, q);
        assertEq(burned, 90e6);
        assertEq(vault.balanceOf(address(this)), 90e6);
        assertEq(token.balanceOf(address(this)), cash + 90e6);
        assertEq(vault.totalIdle(), 10e6);
        assertEq(vault.totalDebt(), 80e6);
        assertEq(vault.totalAssets(), 90e6);

        uint256 shares = vault.balanceOf(address(this)) / 4;
        assertEq(shares, 22_500_000);
        cash = token.balanceOf(address(this));
        uint256 paid = vault.redeem(shares, address(this), address(this), 10_000, new address[](0));
        assertEq(paid, 22_500_000);
        assertEq(vault.balanceOf(address(this)), 67_500_000);
        assertEq(token.balanceOf(address(this)), cash + 22_500_000);
        assertEq(vault.totalIdle(), 0);
        assertEq(vault.totalDebt(), 67_500_000);
        assertEq(vault.totalAssets(), 67_500_000);

        cash = token.balanceOf(address(this));
        paid = vault.redeem(shares, address(this), address(this), 10_000, q);
        assertEq(paid, 22_500_000);
        assertEq(vault.balanceOf(address(this)), 45_000_000);
        assertEq(token.balanceOf(address(this)), cash + 22_500_000);
        assertEq(vault.totalDebt(), 45_000_000);
        assertEq(vault.totalAssets(), 45_000_000);

        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.withdraw(0, address(this), address(this), 0);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.withdraw(1e6, address(0), address(this), 0);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.withdraw(1e6, address(this), address(this), 10_001);
        uint256 tooMany = vault.balanceOf(address(this)) + 1;
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(tooMany, address(this), address(this), 0);
        assertEq(vault.balanceOf(address(this)), 45_000_000);
        assertEq(vault.totalAssets(), 45_000_000);

        address spender = makeAddr("spender");
        uint256 left = vault.balanceOf(address(this));
        vault.approve(spender, left);
        cash = token.balanceOf(spender);
        vm.prank(spender);
        burned = vault.withdraw(1e6, spender, address(this), 0);
        assertEq(burned, 1e6);
        assertEq(vault.balanceOf(address(this)), left - 1e6);
        assertEq(token.balanceOf(spender), cash + 1e6);
        assertEq(vault.totalDebt(), 44_000_000);
        assertEq(vault.totalAssets(), 44_000_000);

        vault.approve(spender, vault.balanceOf(address(this)));
        cash = token.balanceOf(spender);
        vm.prank(spender);
        paid = vault.redeem(1, spender, address(this), 10_000);
        assertEq(paid, 1);
        assertEq(vault.balanceOf(address(this)), 43_999_999);
        assertEq(token.balanceOf(spender), cash + 1);
        assertEq(vault.totalDebt(), 43_999_999);
        assertEq(vault.totalAssets(), 43_999_999);
    }

    function test_roleManagerSurfaceAndUnauthorized() public {
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.set_deposit_hook(address(hook), false);
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.set_role(stranger, 1);
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.add_role(stranger, 1);
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.remove_role(stranger, 1);
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.transfer_role_manager(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.transfer_role_manager(address(0));
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.accept_role_manager();
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.add_strategy(makeAddr("s"), true);
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.update_max_debt_for_strategy(address(strategy), 1);
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.update_debt(address(strategy), 1, 0);
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.process_report(address(strategy));
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.shutdown_vault();
        vm.prank(stranger);
        vm.expectRevert(TestnetVault.NotAllowed.selector);
        vault.set_minimum_total_idle(1);

        vault.set_role(stranger, VaultRoles.MINIMUM_IDLE_MANAGER);
        vm.prank(stranger);
        vault.set_minimum_total_idle(7);
        assertEq(vault.minimum_total_idle(), 7);
        vault.add_role(stranger, VaultRoles.DEPOSIT_LIMIT_MANAGER);
        vault.remove_role(stranger, VaultRoles.DEPOSIT_LIMIT_MANAGER);

        address next = makeAddr("next-manager");
        vault.transfer_role_manager(next);
        vm.prank(next);
        vault.accept_role_manager();
        assertEq(vault.role_manager(), next);
        vm.prank(next);
        vault.set_deposit_hook(address(hook), true);
        assertEq(vault.deposit_hook(), address(hook));
    }

    function test_strategyAdminAndDebtBookingBranches() public {
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.add_strategy(address(0), true);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.add_strategy(address(vault), false);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.update_max_debt_for_strategy(makeAddr("missing"), 1);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.update_debt(makeAddr("missing"), 1, 0);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.process_report(makeAddr("missing"));

        vault.deposit(100e6, address(this));
        assertEq(vault.balanceOf(address(this)), 100e6);
        assertEq(vault.totalIdle(), 100e6);
        assertEq(vault.totalAssets(), 100e6);

        vault.update_max_debt_for_strategy(address(strategy), 40e6);
        assertEq(vault.strategies(address(strategy)).max_debt, 40e6);
        uint256 booked = vault.update_debt(address(strategy), 90e6, 0);
        assertEq(booked, 40e6);
        assertEq(vault.strategies(address(strategy)).current_debt, 40e6);
        assertEq(vault.totalIdle(), 60e6);
        assertEq(vault.totalDebt(), 40e6);
        assertEq(vault.totalAssets(), 100e6);
        assertEq(token.balanceOf(address(strategy)), 40e6);

        vault.update_max_debt_for_strategy(address(strategy), type(uint256).max);
        strategy.setCreditBonus(5);
        booked = vault.update_debt(address(strategy), 50e6, 0);
        strategy.setCreditBonus(0);
        // The strategy reports a 5 unit bonus, and the vault books at most the amount sent.
        assertEq(booked, 50e6);
        assertEq(vault.totalIdle(), 50e6);
        assertEq(vault.totalDebt(), 50e6);
        assertEq(vault.totalAssets(), 100e6);
        assertEq(token.balanceOf(address(strategy)), 50e6);

        strategy.setLive(1);
        booked = vault.update_debt(address(strategy), 60e6, 0);
        strategy.clearLive();
        // Live assets of 1 snap the booked debt down after the increase.
        assertEq(booked, 1);
        assertEq(vault.strategies(address(strategy)).current_debt, 1);
        assertEq(vault.totalIdle(), 40e6);
        assertEq(vault.totalDebt(), 1);
        assertEq(vault.totalAssets(), 40e6 + 1);

        uint256 idle = vault.totalIdle();
        assertEq(idle, 40e6);
        booked = vault.update_debt(address(strategy), vault.strategies(address(strategy)).current_debt + idle + 50e6, 0);
        // Idle caps the increase at 40e6, so debt becomes 40e6 + 1.
        assertEq(booked, 40e6 + 1);
        assertEq(vault.totalIdle(), 0);
        assertEq(vault.totalDebt(), 40e6 + 1);
        assertEq(vault.totalAssets(), 40e6 + 1);

        strategy.setReportedPull(1_000_000e6);
        booked = vault.update_debt(address(strategy), 0, 0);
        strategy.clearReportedPull();
        // The strategy reports a huge pull, and the vault books only the USDC received.
        assertEq(booked, 0);
        assertEq(vault.totalDebt(), 0);
        assertEq(vault.totalIdle(), 40e6 + 1);
        assertEq(vault.totalAssets(), 40e6 + 1);
        assertEq(token.balanceOf(address(vault)), 40e6 + 1);

        booked = vault.update_debt(address(strategy), 20e6, 0);
        assertEq(booked, 20e6);
        assertEq(vault.totalDebt(), 20e6);
        assertEq(vault.totalIdle(), 20e6 + 1);
        assertEq(vault.totalAssets(), 40e6 + 1);

        strategy.setWithdrawPay(0);
        strategy.setLive(0);
        booked = vault.update_debt(address(strategy), 0, 0);
        // The strategy pays 0, then the live override snaps the unpaid debt to 0.
        assertEq(booked, 0);
        assertEq(vault.totalDebt(), 0);
        assertEq(vault.totalIdle(), 20e6 + 1);
        assertEq(vault.totalAssets(), 20e6 + 1);
        strategy.setWithdrawPay(0);
        strategy.clearLive();
        // The mock paid 0, so its token balance stayed 79_999_999 while held fell by the 20e6 request.
        assertEq(token.balanceOf(address(strategy)), 79_999_999);
        assertEq(strategy.estimatedAssets(), 59_999_999);
        assertEq(vault.totalIdle(), 20_000_001);
        assertEq(vault.totalAssets(), 20_000_001);
    }

    function test_idleLossQueueSkipAndCustomQueue() public {
        vault.deposit(50e6, address(this));
        vm.prank(address(vault));
        token.transfer(makeAddr("sink"), 5e6);
        (uint256 profit, uint256 loss) = vault.process_report(address(vault));
        assertEq(profit, 0);
        assertEq(loss, 5e6);

        CovStrategy idleOnly = new CovStrategy(address(token), address(vault));
        vault.add_strategy(address(idleOnly), false);
        vault.update_max_debt_for_strategy(address(idleOnly), type(uint256).max);

        vault.update_debt(address(strategy), 10e6, 0);
        strategy.setRevertWithdraw(true);
        uint256 shares = vault.balanceOf(address(this));
        vm.expectRevert(TestnetVault.TooMuchLoss.selector);
        vault.redeem(shares, address(this), address(this), 0);

        strategy.setRevertWithdraw(false);
        strategy.clearReportedPull();
        strategy.setWithdrawPay(0);

        address[] memory q = new address[](3);
        q[0] = makeAddr("inactive");
        q[1] = address(idleOnly);
        q[2] = address(strategy);
        uint256 before = vault.balanceOf(address(this));
        vault.withdraw(5e6, address(this), address(this), 10_000, q);
        assertLt(vault.balanceOf(address(this)), before);
    }

    function test_pullQueueCapsAndZeroValueFiveArg() public {
        vault.deposit(80e6, address(this));
        vault.update_debt(address(strategy), 30e6, 0);
        assertEq(vault.totalIdle(), 50e6);
        assertEq(vault.totalDebt(), 30e6);
        assertEq(vault.balanceOf(address(this)), 80e6);

        strategy.setReportedPull(100e6);
        token.mint(address(strategy), 100e6);
        uint256 cash = token.balanceOf(address(this));
        uint256 burned = vault.withdraw(60e6, address(this), address(this), 10_000);
        // Idle pays 50e6. The queue asks the strategy for 10e6. The strategy
        // reports 100e6 and sends 100e6, and the vault books only the 10e6 still owed.
        assertEq(burned, 60e6);
        assertEq(token.balanceOf(address(this)), cash + 60e6);
        assertEq(vault.balanceOf(address(this)), 20e6);
        assertEq(vault.totalIdle(), 0);
        assertEq(vault.totalDebt(), 20e6);
        assertEq(vault.totalAssets(), 20e6);

        strategy.clearReportedPull();
        uint256 booked = vault.update_debt(address(strategy), 10e6, 0);
        assertEq(booked, 10e6);
        assertEq(vault.totalDebt(), 10e6);
        assertEq(vault.totalIdle(), 10e6);
        assertEq(vault.totalAssets(), 20e6);

        strategy.setLive(1);
        cash = token.balanceOf(address(this));
        burned = vault.withdraw(15e6, address(this), address(this), 10_000);
        assertEq(burned, 15e6);
        assertEq(token.balanceOf(address(this)), cash + 15e6);
        assertEq(vault.balanceOf(address(this)), 5e6);
        assertEq(vault.totalIdle(), 0);
        // Live assets of 1 snap the remaining strategy debt from 5e6 down to 1.
        assertEq(vault.totalDebt(), 1);
        assertEq(vault.totalAssets(), 1);
        strategy.clearLive();

        strategy.setLive(0);
        (uint256 profit, uint256 loss) = vault.process_report(address(strategy));
        assertEq(profit, 0);
        assertEq(loss, 1);
        assertEq(vault.totalDebt(), 0);
        assertEq(vault.totalAssets(), 0);
        strategy.clearLive();

        // Supply is 5e6 and assets are 0, so the whole balance is a zero-value exit.
        uint256 shares = vault.balanceOf(address(this));
        assertEq(shares, 5e6);
        assertEq(vault.convertToAssets(shares), 0);
        cash = token.balanceOf(address(this));
        address[] memory queue = new address[](1);
        queue[0] = address(strategy);
        uint256 paid = vault.redeem(shares, address(this), address(this), 10_000, queue);
        assertEq(paid, 0);
        assertEq(vault.balanceOf(address(this)), 0);
        assertEq(token.balanceOf(address(this)), cash);
        assertEq(vault.totalSupply(), 0);
        assertEq(vault.totalAssets(), 0);
    }

    function test_totalLossShareMathAndZeroRedeemOverloads() public {
        vault.deposit(20e6, address(this));
        vault.update_debt(address(strategy), 10e6, 0);
        strategy.setLive(0);
        vault.process_report(address(strategy));
        uint256 vaultCash = token.balanceOf(address(vault));
        vm.prank(address(vault));
        token.transfer(makeAddr("gone"), vaultCash);
        vault.process_report(address(vault));
        assertEq(vault.totalAssets(), 0);
        assertEq(vault.convertToShares(3), 3);
        uint256 shares = vault.balanceOf(address(this));
        uint256 cashBefore = token.balanceOf(address(this));
        uint256 paid = vault.redeem(shares, address(this), address(this), 10_000);
        assertEq(paid, 0);
        assertEq(token.balanceOf(address(this)), cashBefore);
        assertEq(vault.balanceOf(address(this)), 0);
        assertEq(vault.totalAssets(), 0);

        vault.deposit(10e6, address(this));
        vault.update_debt(address(strategy), 0, 0);
        strategy.clearLive();
        strategy.setLive(0);
        vault.deposit(10e6, address(this));
        // recreate loss with two holders
        address dust = makeAddr("dust");
        vault.transfer(dust, 1);
        vm.prank(dust);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(1, address(0), dust);
        vm.prank(dust);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(0, dust, dust);
    }

    function test_fiveArgRedeemAfterLossAndEmptyVaultShareMath() public {
        TestnetVault empty = new TestnetVault(address(token), address(this), factory);
        token.mint(address(this), 6e6);
        token.approve(address(empty), type(uint256).max);

        uint256 cash = token.balanceOf(address(this));
        uint256 assetsIn = empty.mint(5e6, address(this));
        assertEq(assetsIn, 5e6);
        assertEq(empty.balanceOf(address(this)), 5e6);
        assertEq(token.balanceOf(address(this)), cash - 5e6);
        assertEq(empty.totalAssets(), 5e6);
        assertEq(token.balanceOf(address(empty)), 5e6);

        cash = token.balanceOf(address(this));
        uint256 minted = empty.deposit(1e6, address(this));
        assertEq(minted, 1e6);
        assertEq(empty.balanceOf(address(this)), 6e6);
        assertEq(token.balanceOf(address(this)), cash - 1e6);
        assertEq(empty.totalAssets(), 6e6);
        assertEq(token.balanceOf(address(empty)), 6e6);

        uint256 shares = vault.deposit(20e6, address(this));
        assertEq(shares, 20e6);
        assertEq(vault.balanceOf(address(this)), 20e6);
        assertEq(vault.totalIdle(), 20e6);
        assertEq(vault.totalAssets(), 20e6);

        uint256 booked = vault.update_debt(address(strategy), 10e6, 0);
        assertEq(booked, 10e6);
        assertEq(vault.strategies(address(strategy)).current_debt, 10e6);
        assertEq(vault.totalIdle(), 10e6);
        assertEq(vault.totalDebt(), 10e6);
        assertEq(vault.totalAssets(), 20e6);
        assertEq(token.balanceOf(address(strategy)), 10e6);

        strategy.setLive(0);
        (uint256 profit, uint256 loss) = vault.process_report(address(strategy));
        assertEq(profit, 0);
        assertEq(loss, 10e6);
        assertEq(vault.totalDebt(), 0);
        assertEq(vault.totalIdle(), 10e6);
        assertEq(vault.totalAssets(), 10e6);
        assertEq(vault.balanceOf(address(this)), 20e6);

        shares = vault.balanceOf(address(this));
        uint256 quoted = vault.convertToAssets(shares);
        assertEq(quoted, 10e6);
        cash = token.balanceOf(address(this));
        uint256 paid = vault.redeem(shares, address(this), address(this), 10_000, new address[](0));
        assertEq(paid, quoted);
        assertEq(vault.balanceOf(address(this)), 0);
        assertEq(token.balanceOf(address(this)), cash + paid);
        assertEq(vault.totalIdle(), 0);
        assertEq(vault.totalAssets(), 0);
        assertEq(vault.totalSupply(), 0);

        shares = vault.deposit(30e6, address(this));
        assertEq(shares, 30e6);
        assertEq(vault.balanceOf(address(this)), 30e6);
        assertEq(vault.totalIdle(), 30e6);
        assertEq(vault.totalAssets(), 30e6);

        strategy.clearLive();
        assertEq(strategy.estimatedAssets(), token.balanceOf(address(strategy)));

        booked = vault.update_debt(address(strategy), 10e6, 0);
        assertEq(booked, 10e6);
        assertEq(vault.totalIdle(), 20e6);
        assertEq(vault.totalDebt(), 10e6);
        assertEq(vault.totalAssets(), 30e6);
        assertEq(vault.balanceOf(address(this)), 30e6);

        strategy.setReportedPull(1_000_000e6);
        uint256 strategyCash = token.balanceOf(address(strategy));
        booked = vault.update_debt(address(strategy), 0, 0);
        // The strategy reports a huge pull and sends the 10e6 it holds. The vault books the USDC received.
        assertEq(booked, 0);
        assertEq(vault.totalDebt(), 0);
        assertEq(vault.totalIdle(), 30e6);
        assertEq(vault.totalAssets(), 30e6);
        assertEq(token.balanceOf(address(strategy)), strategyCash - 10e6);
        assertEq(vault.balanceOf(address(this)), 30e6);
        strategy.setReportedPull(0);

        shares = vault.deposit(20e6, address(this));
        assertEq(shares, 20e6);
        assertEq(vault.balanceOf(address(this)), 50e6);
        assertEq(vault.totalIdle(), 50e6);
        assertEq(vault.totalAssets(), 50e6);

        booked = vault.update_debt(address(strategy), 8e6, 0);
        assertEq(booked, 8e6);
        assertEq(vault.totalIdle(), 42e6);
        assertEq(vault.totalDebt(), 8e6);
        assertEq(vault.totalAssets(), 50e6);
        assertEq(vault.balanceOf(address(this)), 50e6);

        address[] memory q = new address[](2);
        q[0] = makeAddr("missing");
        q[1] = address(strategy);
        strategy.setReportedPull(50e6);
        token.mint(address(strategy), 50e6);
        cash = token.balanceOf(address(this));
        uint256 burned = vault.withdraw(12e6, address(this), address(this), 10_000, q);
        // Idle covers the 12e6, so the missing queue entry and the reported pull are not used.
        assertEq(burned, 12e6);
        assertEq(vault.balanceOf(address(this)), 38e6);
        assertEq(token.balanceOf(address(this)), cash + 12e6);
        assertEq(vault.totalIdle(), 30e6);
        assertEq(vault.totalDebt(), 8e6);
        assertEq(vault.totalAssets(), 38e6);

        strategy.setReportedPull(4e6);
        cash = token.balanceOf(address(this));
        burned = vault.withdraw(6e6, address(this), address(this), 10_000, q);
        assertEq(burned, 6e6);
        assertEq(vault.balanceOf(address(this)), 32e6);
        assertEq(token.balanceOf(address(this)), cash + 6e6);
        assertEq(vault.totalIdle(), 24e6);
        assertEq(vault.totalDebt(), 8e6);
        assertEq(vault.totalAssets(), 32e6);
        strategy.clearReportedPull();
        // The extra 50e6 minted onto the strategy is not part of `held`, so the
        // token balance and the live estimate differ by that donation.
        assertEq(token.balanceOf(address(strategy)), 68e6);
        assertEq(strategy.estimatedAssets(), 18e6);
        assertEq(vault.balanceOf(address(this)), 32e6);
        assertEq(vault.totalAssets(), 32e6);
    }

    function testFuzz_depositThenMaxRedeem(uint96 raw) public {
        uint256 amount = bound(uint256(raw), 1e6, 100_000e6);
        token.mint(address(this), amount);
        uint256 shares = vault.deposit(amount, address(this));
        assertEq(vault.maxRedeem(address(this)), vault.balanceOf(address(this)));
        assertGt(shares, 0);

        uint256 redeemShares = vault.maxRedeem(address(this));
        uint256 quoted = vault.convertToAssets(redeemShares);
        uint256 assetsBefore = vault.totalAssets();
        uint256 cashBefore = token.balanceOf(address(this));
        uint256 paid = vault.redeem(redeemShares, address(this), address(this));
        assertEq(paid, quoted);
        assertEq(vault.balanceOf(address(this)), 0);
        assertEq(token.balanceOf(address(this)), cashBefore + paid);
        assertEq(vault.totalAssets(), assetsBefore - paid);
    }
}

contract GuardianCoverageTest is Test {
    CovGuardVault internal vault;
    CovHookDeRisk internal hook;
    CovTimelock internal tl48;
    CovTimelock internal tl72;
    GuardianModule internal gm;
    address internal owner = makeAddr("owner");
    address internal guardian = makeAddr("guardian");
    address internal deployer = address(this);

    function setUp() public {
        vm.warp(1_700_000_000);
        vault = new CovGuardVault();
        hook = new CovHookDeRisk();
        tl48 = new CovTimelock();
        tl72 = new CovTimelock();
        gm = new GuardianModule(owner, guardian, address(vault), address(tl48), address(tl72), deployer, true, false);
        gm.setHook(address(hook));
        gm.close();
        vault.set(100e6, 40e6, 60e6);
    }

    function test_constructorRejectsZerosAndSameOwner() public {
        vm.expectRevert(GuardianModule.BadTarget.selector);
        new GuardianModule(address(0), guardian, address(vault), address(tl48), address(tl72), deployer, true, false);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        new GuardianModule(owner, address(0), address(vault), address(tl48), address(tl72), deployer, true, false);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        new GuardianModule(owner, guardian, address(0), address(tl48), address(tl72), deployer, true, false);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        new GuardianModule(owner, guardian, address(vault), address(0), address(tl72), deployer, true, false);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        new GuardianModule(owner, guardian, address(vault), address(tl48), address(0), deployer, true, false);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        new GuardianModule(owner, guardian, address(vault), address(tl48), address(tl72), address(0), true, false);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        new GuardianModule(owner, owner, address(vault), address(tl48), address(tl72), deployer, true, false);
    }

    function test_setHookCloseAndSetGuardian() public {
        GuardianModule fresh =
            new GuardianModule(owner, guardian, address(vault), address(tl48), address(tl72), deployer, true, false);
        vm.prank(makeAddr("nope"));
        vm.expectRevert(GuardianModule.AlreadyClosed.selector);
        fresh.setHook(address(hook));
        vm.expectRevert(GuardianModule.BadTarget.selector);
        fresh.setHook(address(0));
        fresh.setHook(address(hook));
        vm.expectRevert(GuardianModule.AlreadyClosed.selector);
        fresh.setHook(address(hook));

        GuardianModule unhooked =
            new GuardianModule(owner, guardian, address(vault), address(tl48), address(tl72), deployer, true, false);
        vm.expectRevert(GuardianModule.AlreadyClosed.selector);
        unhooked.close();
        vm.prank(makeAddr("nope"));
        vm.expectRevert(GuardianModule.NotDeployer.selector);
        fresh.close();
        fresh.close();
        vm.expectRevert(GuardianModule.AlreadyClosed.selector);
        fresh.setHook(address(hook));

        vm.prank(guardian);
        vm.expectRevert(GuardianModule.NotTimelock.selector);
        gm.setGuardian(makeAddr("g2"));
        vm.prank(address(tl72));
        vm.expectRevert(GuardianModule.BadTarget.selector);
        gm.setGuardian(address(0));
        vm.prank(address(tl72));
        vm.expectRevert(GuardianModule.BadTarget.selector);
        gm.setGuardian(owner);
        vm.prank(address(tl72));
        gm.setGuardian(makeAddr("g2"));
        assertEq(gm.guardian(), makeAddr("g2"));
    }

    function test_deriskRevertsAndShutdownLossAllowance() public {
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.pauseDeposits();
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.lowerCap(1);
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.lowerMaxDebt(address(1), 1);
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.deallocate(address(1), 0, 0);
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.confirmOperation(bytes32(uint256(1)));

        vm.prank(guardian);
        gm.lowerCap(500e6);
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.NotLower.selector);
        gm.lowerMaxDebt(address(strategyStub()), 101e6);

        vm.prank(guardian);
        vm.expectRevert(GuardianModule.NotLower.selector);
        gm.deallocate(address(1), 61e6, 0);
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.LossTooHigh.selector);
        gm.deallocate(address(1), 10e6, 11);

        vault.setShutdown(true);
        vm.prank(guardian);
        gm.deallocate(address(1), 10e6, 10_000);

        CovStrategyControl bad = new CovStrategyControl(makeAddr("other"));
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        gm.shutdownStrategy(address(bad));
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        gm.emergencyWithdraw(address(bad), 1);

        CovStrategyControl good = new CovStrategyControl(address(gm));
        vm.prank(guardian);
        gm.shutdownStrategy(address(good));
        vm.prank(guardian);
        gm.emergencyWithdraw(address(good), 1);
        vm.prank(guardian);
        gm.confirmOperation(bytes32(uint256(9)));
        assertTrue(gm.operationConfirmed(bytes32(uint256(9))));
        assertFalse(gm.requiresLooseningConfirm());
    }

    function test_cancelProtectedOpsAndShutdownModes() public {
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.BadTarget.selector);
        gm.cancelTimelockOp(address(0xBEEF), address(vault), 0, hex"12345678", bytes32(0), bytes32(0));

        vm.prank(guardian);
        vm.expectRevert(GuardianModule.ProtectedOp.selector);
        gm.cancelTimelockOp(address(tl72), address(vault), 0, hex"01", bytes32(0), bytes32(0));

        bytes memory delayData = abi.encodeWithSelector(CovTimelock.updateDelay.selector, uint256(1));
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.ProtectedOp.selector);
        gm.cancelTimelockOp(address(tl48), address(tl48), 0, delayData, bytes32(0), bytes32(0));

        bytes memory grant = abi.encodeWithSelector(CovTimelock.grantRole.selector, bytes32(0), address(1));
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.ProtectedOp.selector);
        gm.cancelTimelockOp(address(tl72), address(tl72), 0, grant, bytes32(0), bytes32(0));

        bytes memory revoke = abi.encodeWithSelector(CovTimelock.revokeRole.selector, bytes32(0), address(1));
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.ProtectedOp.selector);
        gm.cancelTimelockOp(address(tl72), address(tl72), 0, revoke, bytes32(0), bytes32(0));

        bytes memory renounce = abi.encodeWithSelector(CovTimelock.renounceRole.selector, bytes32(0), address(1));
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.ProtectedOp.selector);
        gm.cancelTimelockOp(address(tl72), address(tl72), 0, renounce, bytes32(0), bytes32(0));

        bytes memory ok = abi.encodeWithSignature("set_minimum_total_idle(uint256)", uint256(1));
        vm.prank(guardian);
        gm.cancelTimelockOp(address(tl48), address(vault), 0, ok, bytes32(0), bytes32(0));

        vm.prank(guardian);
        gm.shutdownVault();
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.AlreadyShutdown.selector);
        gm.shutdownVault();

        CovGuardVault vault2 = new CovGuardVault();
        GuardianModule gm2 =
            new GuardianModule(owner, guardian, address(vault2), address(tl48), address(tl72), deployer, true, false);
        vm.prank(owner);
        gm2.enableTwoKeyShutdown();
        vm.prank(guardian);
        vm.expectRevert(GuardianModule.TwoKeyOn.selector);
        gm2.shutdownVault();
        vm.prank(owner);
        vm.expectRevert(GuardianModule.NoProposal.selector);
        gm2.confirmShutdown();
        vm.prank(guardian);
        gm2.proposeShutdown();
        vm.prank(owner);
        gm2.confirmShutdown();
        assertTrue(vault2.isShutdown());
    }

    function test_safeThresholdCallFailure() public {
        GuardianModule gmFail = new GuardianModule(
            makeAddr("eoa-safe"), guardian, address(vault), address(tl48), address(tl72), deployer, false, true
        );
        vm.prank(makeAddr("eoa-safe"));
        vm.expectRevert(GuardianModule.SafeThreshold.selector);
        gmFail.enableTwoKeyShutdown();

        CovSafe short = new CovSafe(2);
        // Force a short return by etching empty code after deploy is not needed:
        // an EOA already covers the failed staticcall. A Safe with threshold 2 works.
        GuardianModule gmOk = new GuardianModule(
            address(short), guardian, address(vault), address(tl48), address(tl72), deployer, false, true
        );
        vm.prank(address(short));
        gmOk.enableTwoKeyShutdown();
        assertTrue(gmOk.requiresLooseningConfirm());
    }

    function strategyStub() internal returns (address) {
        return address(1);
    }
}

contract AllocatorCoverageTest is Test {
    CovGuardVault internal vault;
    CovTwoKey internal twoKey;
    AllocatorGuard internal guard;
    address internal allocator = makeAddr("allocator");
    address internal strategy = makeAddr("strategy");
    address internal timelock = makeAddr("timelock");

    function setUp() public {
        vault = new CovGuardVault();
        twoKey = new CovTwoKey();
        guard = new AllocatorGuard(address(vault), address(twoKey), timelock, allocator, strategy);
        vault.set(40_000e6, 40_000e6, 0);
    }

    function test_constructorBootstrapSealAndAllocatorAdmin() public {
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        new AllocatorGuard(address(0), address(twoKey), timelock, allocator, strategy);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        new AllocatorGuard(address(vault), address(0), timelock, allocator, strategy);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        new AllocatorGuard(address(vault), address(twoKey), address(0), allocator, strategy);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        new AllocatorGuard(address(vault), address(twoKey), timelock, address(0), strategy);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        new AllocatorGuard(address(vault), address(twoKey), timelock, allocator, address(0));

        vm.prank(makeAddr("nope"));
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.bootstrapStrategy(makeAddr("trade"), 1, 1, 1);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.bootstrapStrategy(address(0), 1, 1, 1);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.bootstrapStrategy(strategy, 1, 1, 1);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.bootstrapStrategy(makeAddr("trade"), 1, 10_001, 1);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.bootstrapStrategy(makeAddr("trade"), 1, 1, 0);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.bootstrapStrategy(makeAddr("trade"), 1, 1, 10_001);
        guard.bootstrapStrategy(makeAddr("trade"), 1_000e6, 5_000, 50);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.sealBootstrap();
        guard.sealBootstrap();
        vm.prank(timelock);
        guard.sealBootstrap();

        vm.prank(makeAddr("nope"));
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.setAllocator(allocator, false);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setAllocator(address(0), true);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.TwoKeyRequired.selector);
        guard.setAllocator(makeAddr("fresh-allocator"), true);
        vm.prank(timelock);
        guard.setAllocator(allocator, false);
        assertFalse(guard.allocators(allocator));
    }

    function test_setParamsAndMaxLossAdminPaths() public {
        AllocatorGuard.Params memory next = AllocatorGuard.Params({
            strategy: strategy,
            approved: true,
            capAbs: BaseConstants.AAVE_CAP_ABS,
            capBps: BaseConstants.AAVE_CAP_BPS,
            epochMoveBps: BaseConstants.EPOCH_MOVE_BPS,
            cooldown: 2 hours,
            minIdleBps: BaseConstants.MIN_IDLE_BPS
        });
        vm.prank(makeAddr("nope"));
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.setParams(next);
        next.strategy = address(0);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setParams(next);
        next.strategy = strategy;
        next.capBps = 10_001;
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setParams(next);
        next.capBps = BaseConstants.AAVE_CAP_BPS;
        next.epochMoveBps = 10_001;
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setParams(next);
        next.epochMoveBps = BaseConstants.EPOCH_MOVE_BPS;
        next.minIdleBps = 10_001;
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setParams(next);

        next.minIdleBps = BaseConstants.MIN_IDLE_BPS;
        next.cooldown = 2 hours;
        vm.prank(timelock);
        guard.setParams(next);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.setMaxLossBps(strategy, 1);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setMaxLossBps(address(0), 1);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setMaxLossBps(makeAddr("missing"), 1);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setMaxLossBps(strategy, 10_001);

        twoKey.set(true);
        twoKey.setRequire(true);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.TwoKeyRequired.selector);
        guard.setMaxLossBps(strategy, 100);
        twoKey.confirm(keccak256(abi.encode("maxLoss", strategy, uint256(100))));
        vm.prank(timelock);
        guard.setMaxLossBps(strategy, 100);

        next.capAbs = BaseConstants.AAVE_CAP_ABS + 1;
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.TwoKeyRequired.selector);
        guard.setParams(next);
        twoKey.confirm(
            keccak256(
                abi.encode(
                    next.strategy, next.approved, next.capAbs, next.capBps, next.epochMoveBps, next.cooldown, next.minIdleBps
                )
            )
        );
        vm.prank(timelock);
        guard.setParams(next);
    }

    function test_idleFloorIncreaseExceedsIdle() public {
        vault.set(40_000e6, 1e6, 0);
        vm.prank(allocator);
        vm.expectRevert(AllocatorGuard.IdleFloor.selector);
        guard.setTargetDebt(strategy, 2e6, 0);
    }

    function test_unapprovedAndNoChange() public {
        vm.prank(allocator);
        vm.expectRevert(AllocatorGuard.NotApproved.selector);
        guard.setTargetDebt(makeAddr("other"), 1, 0);
        vm.prank(allocator);
        vm.expectRevert(AllocatorGuard.NoChange.selector);
        guard.setTargetDebt(strategy, 0, 0);
        vm.prank(allocator);
        vm.expectRevert(AllocatorGuard.AboveCapAbs.selector);
        guard.setTargetDebt(strategy, BaseConstants.AAVE_CAP_ABS + 1, 0);
    }

    function test_epochRollsAfterADay() public {
        vm.prank(allocator);
        guard.setTargetDebt(strategy, 1_000e6, 0);
        vault.set(40_000e6, 39_000e6, 1_000e6);
        vm.warp(block.timestamp + 1 days + 1 hours);
        vm.prank(allocator);
        guard.setTargetDebt(strategy, 2_000e6, 0);
        assertEq(vault.debt(), 2_000e6);
    }
}

contract RoleManagerCoverageTest is Test {
    address internal owner = makeAddr("tl72");
    address internal tl48 = makeAddr("tl48");
    address internal module = makeAddr("module");
    address internal alloc = makeAddr("alloc");
    address internal reporter = makeAddr("reporter");
    address internal factory = makeAddr("factory");
    address internal asset = makeAddr("asset");
    VeriYieldRoleManager internal rm;
    CovRoleVault internal vault;

    function setUp() public {
        rm = new VeriYieldRoleManager(owner, tl48, address(this), module, alloc, reporter, asset, factory);
        vault = new CovRoleVault(factory, asset, address(this));
        vault.setFuture(address(rm));
    }

    function test_constructorAndCommitAcceptGrantClose() public {
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        new VeriYieldRoleManager(address(0), tl48, address(this), module, alloc, reporter, asset, factory);
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        new VeriYieldRoleManager(owner, address(0), address(this), module, alloc, reporter, asset, factory);
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        new VeriYieldRoleManager(owner, tl48, address(0), module, alloc, reporter, asset, factory);
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        new VeriYieldRoleManager(owner, tl48, address(this), address(0), alloc, reporter, asset, factory);
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        new VeriYieldRoleManager(owner, tl48, address(this), module, address(0), reporter, asset, factory);
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        new VeriYieldRoleManager(owner, tl48, address(this), module, alloc, address(0), asset, factory);

        VeriYieldRoleManager defaults =
            new VeriYieldRoleManager(owner, tl48, address(this), module, alloc, reporter, address(0), address(0));
        assertEq(defaults.EXPECTED_ASSET(), BaseConstants.USDC);
        assertEq(defaults.EXPECTED_FACTORY(), BaseConstants.VAULT_FACTORY);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldRoleManager.NotDeployer.selector);
        rm.commitVault(address(vault));
        vm.expectRevert(VeriYieldRoleManager.BadVault.selector);
        rm.commitVault(address(0));
        CovRoleVault badFactory = new CovRoleVault(makeAddr("other-factory"), asset, address(this));
        vm.expectRevert(VeriYieldRoleManager.BadVault.selector);
        rm.commitVault(address(badFactory));
        CovRoleVault badAsset = new CovRoleVault(factory, makeAddr("other-asset"), address(this));
        vm.expectRevert(VeriYieldRoleManager.BadVault.selector);
        rm.commitVault(address(badAsset));
        CovRoleVault unbound = new CovRoleVault(factory, asset, makeAddr("someone"));
        vm.expectRevert(VeriYieldRoleManager.BadVault.selector);
        rm.commitVault(address(unbound));

        rm.commitVault(address(vault));
        vm.expectRevert(VeriYieldRoleManager.AlreadyClosed.selector);
        rm.commitVault(address(vault));

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldRoleManager.NotDeployer.selector);
        rm.acceptVaultRoleManager();
        rm.acceptVaultRoleManager();
        vm.expectRevert(VeriYieldRoleManager.AlreadyClosed.selector);
        rm.acceptVaultRoleManager();

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldRoleManager.NotDeployer.selector);
        rm.grantLaunchRoles(tl48);
        vm.expectRevert(VeriYieldRoleManager.BadVault.selector);
        rm.grantLaunchRoles(makeAddr("wrong-tl48"));
        rm.grantLaunchRoles(tl48);
        vm.expectRevert(VeriYieldRoleManager.AlreadyClosed.selector);
        rm.grantLaunchRoles(tl48);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldRoleManager.NotDeployer.selector);
        rm.close();
        rm.close();

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.EMERGENCY_MANAGER));
        rm.setRole(module, 0);
        vm.prank(owner);
        rm.setRole(module, VaultRoles.GUARDIAN_ROLES);
        vm.prank(owner);
        rm.addRole(owner, VaultRoles.PROFIT_UNLOCK_MANAGER);
        vm.prank(owner);
        rm.setVaultName("VeriYield");
        vm.prank(owner);
        rm.setVaultSymbol("vy");
        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        rm.setVaultName("x");
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.DEBT_PURCHASER));
        rm.addRole(owner, VaultRoles.DEBT_PURCHASER);
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.ADD_STRATEGY_MANAGER)
        );
        rm.addRole(makeAddr("eoa"), VaultRoles.ADD_STRATEGY_MANAGER);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.MAX_DEBT_MANAGER));
        rm.addRole(makeAddr("eoa"), VaultRoles.MAX_DEBT_MANAGER);
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(VeriYieldRoleManager.ForbiddenRole.selector, VaultRoles.DEPOSIT_LIMIT_MANAGER)
        );
        rm.addRole(makeAddr("eoa"), VaultRoles.DEPOSIT_LIMIT_MANAGER);
        vm.prank(owner);
        rm.removeRole(makeAddr("eoa"), VaultRoles.ADD_STRATEGY_MANAGER);
        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        rm.addRole(owner, 1);
        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        rm.removeRole(owner, 1);
        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldRoleManager.NotOwner.selector);
        rm.setRole(owner, 1);
    }

    function test_acceptBeforeCommitAndGrantBeforeAccept() public {
        VeriYieldRoleManager fresh =
            new VeriYieldRoleManager(owner, tl48, address(this), module, alloc, reporter, asset, factory);
        vm.expectRevert(VeriYieldRoleManager.AlreadyClosed.selector);
        fresh.acceptVaultRoleManager();
        vm.expectRevert(VeriYieldRoleManager.AlreadyClosed.selector);
        fresh.grantLaunchRoles(tl48);
        vm.expectRevert(VeriYieldRoleManager.AlreadyClosed.selector);
        fresh.close();
    }

    function test_commitWhenCurrentManagerIsDeployer() public {
        CovRoleVault owned = new CovRoleVault(factory, asset, address(this));
        VeriYieldRoleManager local =
            new VeriYieldRoleManager(owner, tl48, address(this), module, alloc, reporter, asset, factory);
        local.commitVault(address(owned));
        assertEq(local.vault(), address(owned));
    }
}

contract StrategyLockCoverageTest is Test {
    StrategyManagerLock internal lock;
    address internal owner = makeAddr("tl72");
    address internal module = makeAddr("gm");

    function setUp() public {
        lock = new StrategyManagerLock(owner, address(this), module);
    }

    function test_lockLifecycleAndRejects() public {
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        new StrategyManagerLock(address(0), address(this), module);
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        new StrategyManagerLock(owner, address(0), module);
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        new StrategyManagerLock(owner, address(this), address(0));

        vm.prank(makeAddr("nope"));
        vm.expectRevert(StrategyManagerLock.NotDeployer.selector);
        lock.commitStrategy(address(1));
        vm.expectRevert(StrategyManagerLock.BadStrategy.selector);
        lock.commitStrategy(address(0));
        CovLockStrategy wrongAsset = new CovLockStrategy(makeAddr("dai"), address(lock));
        vm.expectRevert(StrategyManagerLock.BadStrategy.selector);
        lock.commitStrategy(address(wrongAsset));
        CovLockStrategy wrongPending = new CovLockStrategy(BaseConstants.USDC, makeAddr("other"));
        vm.expectRevert(StrategyManagerLock.BadStrategy.selector);
        lock.commitStrategy(address(wrongPending));

        CovLockStrategy strat = new CovLockStrategy(BaseConstants.USDC, address(lock));
        lock.commitStrategy(address(strat));
        vm.expectRevert(StrategyManagerLock.AlreadyClosed.selector);
        lock.commitStrategy(address(strat));

        vm.prank(makeAddr("nope"));
        vm.expectRevert(StrategyManagerLock.NotDeployer.selector);
        lock.acceptManagement();
        lock.acceptManagement();
        vm.expectRevert(StrategyManagerLock.AlreadyAccepted.selector);
        lock.acceptManagement();

        vm.prank(makeAddr("nope"));
        vm.expectRevert(StrategyManagerLock.NotDeployer.selector);
        lock.close();
        lock.close();
        vm.expectRevert(StrategyManagerLock.AlreadyClosed.selector);
        lock.commitStrategy(address(strat));

        vm.prank(makeAddr("nope"));
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        lock.setProfitMaxUnlockTime(1);
        vm.prank(owner);
        lock.setProfitMaxUnlockTime(3 days);
        vm.prank(makeAddr("nope"));
        vm.expectRevert(StrategyManagerLock.NotOwner.selector);
        lock.setName("x");
        vm.prank(owner);
        lock.setName("locked");
        assertEq(strat.profitMaxUnlockTime(), 3 days);
        assertEq(strat.name(), "locked");
    }

    function test_closeBeforeAccept() public {
        StrategyManagerLock fresh = new StrategyManagerLock(owner, address(this), module);
        vm.expectRevert(StrategyManagerLock.AlreadyAccepted.selector);
        fresh.close();
        vm.expectRevert(StrategyManagerLock.AlreadyAccepted.selector);
        fresh.acceptManagement();
    }
}
