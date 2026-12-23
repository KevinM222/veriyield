// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @dev Strategy that credits and returns one unit less than requested, the
/// Aave index pattern observed on Base Sepolia.
contract OneUnitShortStrategy {
    IERC20 public immutable asset;
    address public immutable vault;
    uint256 public held;

    constructor(address asset_, address vault_) {
        asset = IERC20(asset_);
        vault = vault_;
    }

    function deposit(uint256 assets, address) external returns (uint256 credited) {
        require(msg.sender == vault, "only vault");
        asset.transferFrom(msg.sender, address(this), assets);
        credited = assets > 0 ? assets - 1 : 0;
        held += credited;
    }

    function withdraw(uint256 assets, address receiver, address) external returns (uint256 paid) {
        require(msg.sender == vault, "only vault");
        // Observed Aave pattern: the request is paid in full, and the remaining
        // aToken balance can fall by one extra unit.
        paid = assets > held ? held : assets;
        uint256 drop = paid;
        if (held > drop) drop += 1;
        if (drop > held) drop = held;
        held -= drop;
        if (paid > 0) asset.transfer(receiver, paid);
    }

    function estimatedAssets() external view returns (uint256) {
        return held;
    }
}

contract QueueToken6 {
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

/// @notice Unit tests for booking the credited Aave amount. No fork.
contract AaveRoundingUnitTest is Test {
    function test_allocateBooksCreditedAssetsNotTheRequestedAmount() public {
        QueueToken6 token = new QueueToken6();
        TestnetVault vault = new TestnetVault(address(token), address(this), address(uint160(uint256(keccak256("round")))));
        OneUnitShortStrategy strategy = new OneUnitShortStrategy(address(token), address(vault));
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), 1_000e6);

        token.mint(address(this), 60e6);
        token.approve(address(vault), 60e6);
        vault.deposit(60e6, address(this));

        vault.update_debt(address(strategy), 15e6, 0);
        assertEq(vault.totalDebt(), 15e6 - 1);
        assertEq(strategy.estimatedAssets(), 15e6 - 1);
        assertEq(vault.totalIdle(), 45e6);
        assertEq(vault.totalAssets(), 60e6 - 1);
        assertLe(vault.totalDebt(), strategy.estimatedAssets());
        assertEq(vault.totalIdle() + strategy.estimatedAssets(), vault.totalAssets());
    }

    function test_deallocateAndLastRedeemStayInsideRecoverableAssets() public {
        QueueToken6 token = new QueueToken6();
        TestnetVault vault = new TestnetVault(address(token), address(this), address(uint160(uint256(keccak256("round2")))));
        OneUnitShortStrategy strategy = new OneUnitShortStrategy(address(token), address(vault));
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), 1_000e6);

        token.mint(address(this), 60e6);
        token.approve(address(vault), 60e6);
        vault.deposit(60e6, address(this));
        vault.update_debt(address(strategy), 15e6, 0);

        vault.update_debt(address(strategy), 10e6, 0);
        assertLe(vault.totalDebt(), strategy.estimatedAssets());
        assertEq(vault.totalIdle(), token.balanceOf(address(vault)));

        uint256 maxOut = vault.maxWithdraw(address(this));
        uint256 before = token.balanceOf(address(this));
        uint256 shares = vault.balanceOf(address(this));
        vm.prank(address(this));
        vault.withdraw(maxOut, address(this), address(this), 0);
        assertEq(token.balanceOf(address(this)) - before, maxOut);
        assertEq(vault.balanceOf(address(this)), 0);
        assertEq(shares, 60e6);
        assertLe(vault.totalDebt(), strategy.estimatedAssets());
    }

    function testFuzz_bookedDebtNeverExceedsRecoverable(uint96 depositAmt, uint96 target) public {
        uint256 assets = bound(uint256(depositAmt), 2, 1_000e6);
        QueueToken6 token = new QueueToken6();
        TestnetVault vault = new TestnetVault(address(token), address(this), address(uint160(uint256(keccak256("round3")))));
        OneUnitShortStrategy strategy = new OneUnitShortStrategy(address(token), address(vault));
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), 1_000e6);
        token.mint(address(this), assets);
        token.approve(address(vault), assets);
        vault.deposit(assets, address(this));

        uint256 want = bound(uint256(target), 0, assets);
        vault.update_debt(address(strategy), want, 0);
        assertLe(vault.totalDebt(), strategy.estimatedAssets());

        uint256 lower = bound(uint256(target) / 2, 0, vault.totalDebt());
        vault.update_debt(address(strategy), lower, 0);
        assertLe(vault.totalDebt(), strategy.estimatedAssets());

        uint256 shares = vault.balanceOf(address(this));
        uint256 quoted = vault.convertToAssets(shares);
        if (quoted == 0) return;
        uint256 before = token.balanceOf(address(this));
        vm.prank(address(this));
        uint256 paid = vault.redeem(shares, address(this), address(this));
        assertEq(vault.balanceOf(address(this)), 0);
        assertEq(paid, quoted);
        assertEq(token.balanceOf(address(this)) - before, quoted);
        assertLe(vault.totalDebt(), strategy.estimatedAssets());
    }
}

/// @notice Fresh deploy on Base Sepolia. Reproduces the 15 USDC supply and
/// checks the booked gap is closed. The live shut vault is unchanged.
contract AaveRoundingForkTest is Test, TestnetDeployer {
    uint256 internal constant FORK_BLOCK = 72_539_000;

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")), FORK_BLOCK);
        vm.mockCall(
            TestnetConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), block.timestamp, block.timestamp, uint80(1))
        );
    }

    function testFuzz_allocateLossIsAtMostTwoUnits(uint96 raw) public {
        uint256 size = bound(uint256(raw), 1e6, 15e6);
        (TestnetVault vault, TestnetDirectAaveStrategy strategy, address user) = _openSized(size * 4);
        uint256 beforeAssets = vault.totalAssets();
        vm.prank(_allocator(vault));
        AllocatorGuard(_guard(vault)).setTargetDebt(address(strategy), size, BaseConstants.MAX_LOSS_BPS);
        uint256 loss = beforeAssets - vault.totalAssets();
        assertLe(loss, 2);
        assertLe(vault.totalDebt(), strategy.estimatedAssets());
        assertEq(vault.totalDebt(), strategy.estimatedAssets());
        user;
    }

    function test_freshAllocateOf15UsdcBooksRecoverableAssets() public {
        (TestnetVault vault, TestnetDirectAaveStrategy strategy, address user) = _open();
        vm.prank(_allocator(vault));
        AllocatorGuard(_guard(vault)).setTargetDebt(address(strategy), 15e6, BaseConstants.MAX_LOSS_BPS);

        uint256 live = strategy.estimatedAssets();
        assertGt(live, 0);
        assertLe(vault.totalDebt(), live);
        assertEq(vault.totalDebt(), live);
        assertEq(vault.totalIdle() + live, vault.totalAssets());
        assertEq(
            IERC20(TestnetConstants.USDC).balanceOf(address(vault)) + live,
            vault.totalAssets()
        );

        uint256 maxOut = vault.maxWithdraw(user);
        uint256 before = IERC20(TestnetConstants.USDC).balanceOf(user);
        vm.prank(user);
        vault.withdraw(maxOut, user, user, 0);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(user) - before, maxOut);
        assertEq(vault.balanceOf(user), 0);
        assertLe(vault.totalDebt(), strategy.estimatedAssets());
    }

    function _open() internal returns (TestnetVault vault, TestnetDirectAaveStrategy strategy, address user) {
        uint256 seed = TestnetConstants.SEED;
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(this), seed));
        require(ok, "seed");
        TestnetDeployment memory d = _deploy(
            address(this), makeAddr("round-owner"), makeAddr("round-guardian"), makeAddr("round-allocator"), seed
        );
        vault = TestnetVault(d.vault);
        strategy = TestnetDirectAaveStrategy(d.strategy);
        user = makeAddr("round-user");
        vm.prank(TestnetConstants.USDC_OWNER);
        (ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", user, 50e6));
        require(ok, "user mint");
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(address(vault), 50e6);
        vault.deposit(50e6, user);
        vm.stopPrank();
        _guardOf[address(vault)] = d.allocatorGuard;
        _allocatorOf[address(vault)] = d.allocator;
    }

    function _openSized(uint256 amount) internal returns (TestnetVault vault, TestnetDirectAaveStrategy strategy, address user) {
        (vault, strategy, user) = _open();
        if (amount <= 50e6) return (vault, strategy, user);
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", user, amount - 50e6));
        require(ok, "extra");
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(address(vault), amount - 50e6);
        vault.deposit(amount - 50e6, user);
        vm.stopPrank();
    }

    mapping(address => address) private _guardOf;
    mapping(address => address) private _allocatorOf;

    function _guard(TestnetVault vault) internal view returns (address) {
        return _guardOf[address(vault)];
    }

    function _allocator(TestnetVault vault) internal view returns (address) {
        return _allocatorOf[address(vault)];
    }
}
