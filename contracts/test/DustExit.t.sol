// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {Reporter} from "../src/Reporter.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @dev Force a booked loss so price per share falls below 1.
contract LossyStrategy {
    IERC20 public immutable asset;
    address public immutable vault;
    uint256 public held;

    constructor(address asset_, address vault_) {
        asset = IERC20(asset_);
        vault = vault_;
    }

    function deposit(uint256 assets, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        asset.transferFrom(msg.sender, address(this), assets);
        held += assets;
        return assets;
    }

    function withdraw(uint256 assets, address receiver, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        uint256 pay = assets > held ? held : assets;
        held -= pay;
        if (pay > 0) asset.transfer(receiver, pay);
        return pay;
    }

    function estimatedAssets() external view returns (uint256) {
        return held;
    }

    function lose(uint256 amount) external {
        if (amount > held) amount = held;
        held -= amount;
    }

    function gain(uint256 amount) external {
        held += amount;
    }
}

contract DustToken {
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

contract DustExitUnitTest is Test {
    function _open() internal returns (TestnetVault vault, LossyStrategy strategy, DustToken token) {
        token = new DustToken();
        vault = new TestnetVault(address(token), address(this), address(uint160(uint256(keccak256("dust")))));
        strategy = new LossyStrategy(address(token), address(vault));
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), type(uint256).max);
        token.mint(address(this), 10_000_000);
        token.approve(address(vault), 10_000_000);
        vault.deposit(10_000_000, address(this));
        vault.update_debt(address(strategy), 1_000_000, 0);
        strategy.lose(2);
        vault.process_report(address(strategy));
        vault.update_debt(address(strategy), 0, 0);
        assertLt(vault.pricePerShare(), 1e6);
        assertGe(vault.totalIdle(), vault.totalAssets());
        assertEq(vault.convertToAssets(1), 0);
    }

    function test_depositOfOneUnitRevertsWhenShareWouldBeWorthZero() public {
        (TestnetVault vault,, DustToken token) = _open();
        token.mint(address(this), 1);
        token.approve(address(vault), 1);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1, address(this));
        assertEq(token.balanceOf(address(this)), 1);
    }

    function test_mintOfWorthlessSharesReverts() public {
        (TestnetVault vault,, DustToken token) = _open();
        token.mint(address(this), 1);
        token.approve(address(vault), 1);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.mint(1, address(this));
    }

    function test_postYieldShareWorthOneRedeemsForOne() public {
        (TestnetVault vault, LossyStrategy strategy,) = _open();
        assertEq(vault.convertToAssets(1), 0);
        // Lift assets until one share is worth 1 again, matching a later yield report.
        strategy.gain(3);
        vault.process_report(address(strategy));
        assertGe(vault.pricePerShare(), 1e6);
        assertEq(vault.convertToAssets(1), 1);
        uint256 paid = vault.redeem(1, address(this), address(this));
        assertEq(paid, 1);
    }

    function test_partialZeroValueRedeemRevertsAndKeepsTheShares() public {
        (TestnetVault vault,, DustToken token) = _open();
        uint256 beforeShares = vault.balanceOf(address(this));
        assertGt(beforeShares, 1);
        assertEq(vault.convertToAssets(1), 0);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(1, address(this), address(this));
        assertEq(vault.balanceOf(address(this)), beforeShares);
        token;
    }

    function test_fullZeroValueBalanceBurnsAndPaysZero() public {
        (TestnetVault vault,, DustToken token) = _open();
        address dust = makeAddr("dust-holder");
        vault.transfer(dust, 1);
        assertEq(vault.balanceOf(dust), 1);
        assertEq(vault.convertToAssets(1), 0);
        uint256 beforeCash = token.balanceOf(dust);
        vm.prank(dust);
        uint256 paid = vault.redeem(1, dust, dust);
        assertEq(paid, 0);
        assertEq(vault.balanceOf(dust), 0);
        assertEq(token.balanceOf(dust), beforeCash);
    }

    function test_mixedPositionsPartialRevertsAndDustHolderStillExits() public {
        (TestnetVault vault,,) = _open();
        address dust = makeAddr("mixed-dust");
        vault.transfer(dust, 1);
        uint256 large = vault.balanceOf(address(this));
        assertGt(vault.convertToAssets(large), 0);

        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(1, address(this), address(this));
        assertEq(vault.balanceOf(address(this)), large);

        vm.prank(dust);
        assertEq(vault.redeem(1, dust, dust), 0);
        assertEq(vault.balanceOf(dust), 0);

        uint256 quoted = vault.convertToAssets(large);
        uint256 paid = vault.redeem(large, address(this), address(this));
        assertEq(paid, quoted);
        assertEq(vault.balanceOf(address(this)), 0);
    }

    function test_delegatedPartialZeroRedeemRevertsAndFullDustRedeemSpendsAllowance() public {
        (TestnetVault vault,,) = _open();
        address spender = makeAddr("share-spender");
        address dust = makeAddr("delegated-dust");
        vault.transfer(dust, 1);

        vault.approve(spender, 1);
        vm.prank(spender);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(1, spender, address(this));
        assertEq(vault.allowance(address(this), spender), 1);
        assertGt(vault.balanceOf(address(this)), 1);

        vm.prank(dust);
        vault.approve(spender, 1);
        vm.prank(spender);
        uint256 paid = vault.redeem(1, spender, dust);
        assertEq(paid, 0);
        assertEq(vault.balanceOf(dust), 0);
        assertEq(vault.allowance(dust, spender), 0);
    }

    function test_holderCanRedeemEveryShareWhenIdleCoversTheQuote() public {
        (TestnetVault vault,, DustToken token) = _open();
        uint256 shares = vault.balanceOf(address(this));
        assertGt(shares, 0);
        uint256 quoted = vault.convertToAssets(shares);
        uint256 idle = vault.totalIdle();
        assertGe(idle, quoted);
        uint256 before = token.balanceOf(address(this));
        uint256 paid = vault.redeem(shares, address(this), address(this));
        assertEq(vault.balanceOf(address(this)), 0);
        assertGe(paid, 0);
        assertEq(paid, quoted);
        assertEq(token.balanceOf(address(this)) - before, paid);
    }

    function testFuzz_nonzeroBalanceRedeemsWhenIdleCoversQuote(uint96 raw) public {
        (TestnetVault vault,, DustToken token) = _open();
        uint256 shares = vault.balanceOf(address(this));
        uint256 redeemShares = bound(uint256(raw), 1, shares);
        uint256 quoted = vault.convertToAssets(redeemShares);
        if (quoted > vault.totalIdle()) return;
        if (quoted == 0 && redeemShares != shares) {
            vm.expectRevert(TestnetVault.BadAmount.selector);
            vault.redeem(redeemShares, address(this), address(this));
            assertEq(vault.balanceOf(address(this)), shares);
            return;
        }
        uint256 paid = vault.redeem(redeemShares, address(this), address(this));
        assertEq(paid, quoted);
        assertEq(vault.balanceOf(address(this)), shares - redeemShares);
        token;
    }
}

/// @notice Fork cases: PPS below 1, a rejected dust deposit, and a post-yield exit.
contract DustExitForkTest is Test, TestnetDeployer {
    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), 72_539_000);
        vm.mockCall(
            TestnetConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), block.timestamp, block.timestamp, uint80(1))
        );
    }

    function test_fork_dustDepositRejectedWhilePpsBelowOneAndHolderStillExits() public {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(this), 10e6));
        require(ok, "seed");
        TestnetDeployment memory d =
            _deploy(address(this), makeAddr("dust-o"), makeAddr("dust-g"), makeAddr("dust-a"), 10e6);
        TestnetVault vault = TestnetVault(d.vault);

        address user = makeAddr("dust-user");
        vm.prank(TestnetConstants.USDC_OWNER);
        (ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", user, 20e6 + 1));
        require(ok, "user");
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(d.vault, 20e6);
        vault.deposit(20e6, user);
        vm.stopPrank();

        vm.prank(d.allocator);
        AllocatorGuard(d.allocatorGuard).setTargetDebt(d.strategy, 5e6, BaseConstants.MAX_LOSS_BPS);
        assertLt(vault.pricePerShare(), 1e6);

        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(d.vault, 1);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1, user);
        vm.stopPrank();

        assertEq(vault.convertToAssets(1), 0);
        vm.prank(user);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(1, user, user);

        uint256 shares = vault.balanceOf(user);
        uint256 quoted = vault.convertToAssets(shares);
        assertGt(quoted, 0);
        vm.prank(user);
        uint256 paid = vault.redeem(shares, user, user);
        assertEq(paid, quoted);
        assertEq(vault.balanceOf(user), 0);

        // After the holder exits, yield can lift price per share. A later
        // 1-unit deposit is accepted only when that share is worth at least 1.
        for (uint256 i; i < 8 && vault.pricePerShare() < 1e6; i++) {
            vm.warp(block.timestamp + 12 hours);
            vm.mockCall(
                TestnetConstants.USDC_USD_FEED,
                abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
                abi.encode(uint80(1), int256(100_000_000), block.timestamp, block.timestamp, uint80(1))
            );
            try Reporter(d.reporter).reportStrategy(d.strategy) {} catch {}
        }
        if (vault.pricePerShare() >= 1e6 && vault.convertToAssets(vault.convertToShares(1)) > 0) {
            vm.startPrank(user);
            IERC20(TestnetConstants.USDC).approve(d.vault, 1);
            uint256 minted = vault.deposit(1, user);
            vm.stopPrank();
            assertGt(vault.convertToAssets(minted), 0);
            vm.prank(user);
            uint256 dustPaid = vault.redeem(minted, user, user);
            assertGe(dustPaid, 1);
        }
    }
}
