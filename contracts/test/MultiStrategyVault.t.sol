// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {Reporter} from "../src/Reporter.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @dev Six-decimal token the vault can hold without a fork.
contract QueueToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint8 public constant decimals = 6;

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

/// @dev Records each pull so the test can see idle, then Aave, then trading.
contract Bucket {
    IERC20 public immutable token;
    address public immutable vault;
    uint256 public pulls;

    constructor(address token_, address vault_) {
        token = IERC20(token_);
        vault = vault_;
    }

    function deposit(uint256 assets, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        token.transferFrom(msg.sender, address(this), assets);
        return assets;
    }

    function withdraw(uint256 assets, address receiver, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        pulls++;
        uint256 bal = token.balanceOf(address(this));
        uint256 pay = assets > bal ? bal : assets;
        if (pay > 0) token.transfer(receiver, pay);
        return pay;
    }

    function estimatedAssets() external view returns (uint256) {
        return token.balanceOf(address(this));
    }

    function tendTrigger() external pure returns (bool, bytes memory) {
        return (false, "");
    }

    function tend() external pure {}
}

/// @notice More than one strategy, idle reported the Yearn way, and shutdown
/// blocking a debt increase. No fork.
contract MultiStrategyVaultTest is Test {
    QueueToken internal usdc;
    TestnetVault internal vault;
    Bucket internal aave;
    Bucket internal trading;
    Reporter internal reporter;

    function setUp() public {
        vm.warp(1_700_000_000);
        usdc = new QueueToken();
        vault = new TestnetVault(address(usdc), address(this), address(uint160(uint256(keccak256("queue")))));
        aave = new Bucket(address(usdc), address(vault));
        trading = new Bucket(address(usdc), address(vault));
        reporter = new Reporter(address(vault));
        vault.add_role(address(reporter), VaultRoles.REPORTER_ROLES);

        vault.add_strategy(address(aave), true);
        vault.add_strategy(address(trading), true);
        vault.update_max_debt_for_strategy(address(aave), 1_000e6);
        vault.update_max_debt_for_strategy(address(trading), 1_000e6);

        usdc.mint(address(this), 100e6);
        usdc.approve(address(vault), 100e6);
        vault.deposit(100e6, address(this));
        vault.update_debt(address(aave), 40e6, 0);
        vault.update_debt(address(trading), 25e6, 0);
    }

    function test_queueIsIdleThenAaveThenTrading() public {
        assertEq(vault.strategy(), address(aave));
        address[] memory queue = vault.get_default_queue();
        assertEq(queue.length, 2);
        assertEq(queue[0], address(aave));
        assertEq(queue[1], address(trading));
        assertEq(vault.totalIdle(), 35e6);
        assertEq(vault.totalDebt(), 65e6);
        assertEq(vault.strategies(address(aave)).current_debt, 40e6);
        assertEq(vault.strategies(address(trading)).current_debt, 25e6);

        // 50 = 35 idle + 15 from Aave. Trading is not touched.
        vault.withdraw(50e6, address(this), address(this), 0);
        assertEq(aave.pulls(), 1);
        assertEq(trading.pulls(), 0);
        assertEq(usdc.balanceOf(address(aave)), 25e6);
        assertEq(usdc.balanceOf(address(trading)), 25e6);
        assertEq(vault.totalIdle(), 0);
        assertEq(vault.totalDebt(), 50e6);

        // Next 30 takes the rest of Aave, then 5 from trading.
        vault.withdraw(30e6, address(this), address(this), 0);
        assertEq(aave.pulls(), 2);
        assertEq(trading.pulls(), 1);
        assertEq(usdc.balanceOf(address(aave)), 0);
        assertEq(usdc.balanceOf(address(trading)), 20e6);
        assertEq(vault.strategies(address(trading)).current_debt, 20e6);
    }

    function test_idleReportBooksADonationAndReporterDoesNotRevert() public {
        uint256 pps = vault.pricePerShare();
        usdc.mint(address(vault), 5e6);
        (uint256 profit, uint256 loss) = vault.process_report(address(vault));
        assertEq(profit, 5e6);
        assertEq(loss, 0);
        assertEq(vault.totalIdle(), 40e6);
        assertGt(vault.pricePerShare(), pps);

        reporter.reportVaultIdle();

        TestnetDirectAaveStrategy lender = new TestnetDirectAaveStrategy(
            address(vault), address(usdc), address(uint160(1)), address(uint160(2)), address(uint160(3))
        );
        (bool ready, bytes memory data) = lender.tendTrigger();
        assertFalse(ready);
        assertEq(data.length, 0);
        lender.tend();
        reporter.tend(address(aave));
        reporter.tend(address(trading));
    }

    function test_shutdownBlocksADebtIncreaseAndForcesTheRestToZero() public {
        vault.shutdown_vault();
        vm.expectRevert(TestnetVault.Closed.selector);
        vault.update_debt(address(aave), 50e6, 0);
        assertEq(vault.strategies(address(aave)).current_debt, 40e6);

        vault.update_debt(address(aave), 10e6, 0);
        assertEq(vault.strategies(address(aave)).current_debt, 0);
        assertEq(vault.totalIdle(), 75e6);
        assertEq(usdc.balanceOf(address(aave)), 0);
    }

    function test_secondAddOfTheSameStrategyReverts() public {
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.add_strategy(address(aave), true);
    }

}
