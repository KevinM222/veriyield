// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {GuardianModule} from "../src/GuardianModule.sol";

/// @dev Faucet stand-in etched at the Sepolia USDC address. The shutdown tests
/// move idle USDC only, so they do not call Aave.
contract ShutdownFaucet {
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

/// @dev Holds USDC the testnet vault pushes in. No Aave.
contract HoldingStrategy {
    IERC20 public immutable asset;
    address public immutable vault;

    constructor(address asset_, address vault_) {
        asset = IERC20(asset_);
        vault = vault_;
    }

    function deposit(uint256 amount, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        asset.transferFrom(msg.sender, address(this), amount);
        return amount;
    }

    function withdraw(uint256 amount, address receiver, address) external returns (uint256) {
        require(msg.sender == vault, "only vault");
        asset.transfer(receiver, amount);
        return amount;
    }

    function estimatedAssets() external view returns (uint256) {
        return asset.balanceOf(address(this));
    }
}

/// @notice Shutdown modes on the testnet profile: testnetMode on, Safe threshold off,
/// twoKeyShutdown starting false. Same constructor flags as the live Sepolia modules.
/// No fork and no broadcast.
contract ShutdownModesTest is Test, TestnetDeployer {
    uint256 internal constant DEPOSIT = 1_000e6;

    TestnetDeployment internal d;
    TestnetVault internal vault;
    GuardianModule internal gm;
    TestnetDirectAaveStrategy internal strategy;
    address internal user;
    address internal stranger;

    function setUp() public {
        // The sequencer bypass subtracts two hours from the block time. Foundry
        // starts at timestamp 1, which would underflow that subtraction and close deposits.
        vm.warp(1_796_829_190);
        vm.chainId(TestnetConstants.CHAIN_ID);
        ShutdownFaucet impl = new ShutdownFaucet();
        vm.etch(TestnetConstants.USDC, address(impl).code);
        ShutdownFaucet(TestnetConstants.USDC).mint(address(this), TestnetConstants.SEED);

        d = _deploy(
            address(this), makeAddr("owner"), makeAddr("guardian"), makeAddr("allocator"), TestnetConstants.SEED
        );
        vault = TestnetVault(d.vault);
        gm = GuardianModule(d.guardianModule);
        strategy = TestnetDirectAaveStrategy(d.strategy);
        user = makeAddr("user");
        stranger = makeAddr("stranger");

        assertTrue(gm.testnetMode());
        assertFalse(gm.enforceSafeThreshold());
        assertFalse(gm.twoKeyShutdown());
        assertEq(gm.twoKeyEnabledAt(), 0);
        assertEq(gm.shutdownAt(), 0);
        assertFalse(gm.shutdownConfirmed());
        assertFalse(vault.isShutdown());
        assertFalse(strategy.isShutdown());
        assertEq(vault.roles(d.guardianModule), VaultRoles.GUARDIAN_ROLES);

        _mockPrice();
        ShutdownFaucet(TestnetConstants.USDC).mint(user, DEPOSIT);
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(d.vault, DEPOSIT);
        vault.deposit(DEPOSIT, user);
        vm.stopPrank();
        assertEq(vault.balanceOf(user), DEPOSIT);
        assertGt(vault.maxDeposit(user), 0);
    }

    function test_guardianAloneShutsTheVaultAndWithdrawalsStayOpen() public {
        uint256 debt = vault.totalDebt();
        uint256 quoted = vault.maxWithdraw(user);
        assertEq(quoted, vault.convertToAssets(vault.balanceOf(user)));
        assertEq(vault.maxRedeem(user), vault.balanceOf(user));
        assertGt(quoted, 0);

        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.shutdownVault();
        vm.prank(d.ownerSafe);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.shutdownVault();
        vm.prank(d.allocator);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.shutdownVault();

        vm.expectEmit(true, false, false, true, address(gm));
        emit GuardianModule.VaultShutdown(d.guardian, gm.MODE_GUARDIAN());
        vm.prank(d.guardian);
        gm.shutdownVault();

        assertTrue(vault.isShutdown());
        assertTrue(vault.shutdown());
        assertEq(gm.shutdownAt(), block.timestamp);
        assertFalse(gm.shutdownConfirmed());
        assertFalse(gm.twoKeyShutdown());
        assertEq(vault.totalDebt(), debt);
        assertFalse(strategy.isShutdown());
        assertEq(strategy.emergencyAdmin(), address(gm));

        assertEq(vault.maxDeposit(user), 0);
        assertEq(vault.maxMint(user), 0);
        vm.prank(user);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1, user);

        assertEq(vault.maxWithdraw(user), quoted);
        assertEq(vault.maxRedeem(user), DEPOSIT);
        uint256 cash = IERC20(TestnetConstants.USDC).balanceOf(user);
        vm.prank(user);
        vault.withdraw(quoted, user, user, 0);
        assertEq(vault.balanceOf(user), 0);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(user), cash + quoted);

        vm.prank(d.guardian);
        vm.expectRevert(GuardianModule.AlreadyShutdown.selector);
        gm.shutdownVault();
        assertTrue(vault.isShutdown());

        (bool cleared,) = address(gm).call(abi.encodeWithSignature("disableTwoKeyShutdown()"));
        assertFalse(cleared);
        (bool reopened,) = address(vault).call(abi.encodeWithSignature("unshutdown_vault()"));
        assertFalse(reopened);
    }

    function test_ownerEnablesTwoKeyAndTheGuardianCannotShutDownAlone() public {
        vm.prank(d.guardian);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        gm.enableTwoKeyShutdown();
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        gm.enableTwoKeyShutdown();
        vm.prank(d.allocator);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        gm.enableTwoKeyShutdown();

        vm.expectEmit(true, false, false, true, address(gm));
        emit GuardianModule.TwoKeyShutdownEnabled(d.ownerSafe);
        vm.prank(d.ownerSafe);
        gm.enableTwoKeyShutdown();

        assertTrue(gm.twoKeyShutdown());
        assertEq(gm.twoKeyEnabledAt(), block.timestamp);
        assertFalse(vault.isShutdown());
        assertGt(vault.maxDeposit(user), 0);
        assertEq(vault.maxWithdraw(user), vault.convertToAssets(DEPOSIT));

        vm.prank(d.ownerSafe);
        vm.expectRevert(GuardianModule.TwoKeyOn.selector);
        gm.enableTwoKeyShutdown();
        (bool cleared,) = address(gm).call(abi.encodeWithSignature("disableTwoKeyShutdown()"));
        assertFalse(cleared);
        assertTrue(gm.twoKeyShutdown());

        vm.prank(d.guardian);
        vm.expectRevert(GuardianModule.TwoKeyOn.selector);
        gm.shutdownVault();
        vm.prank(d.ownerSafe);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.shutdownVault();
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.shutdownVault();
        assertFalse(vault.isShutdown());
        assertFalse(strategy.isShutdown());
    }

    function test_ownerConfirmsALiveGuardianProposal() public {
        vm.prank(d.ownerSafe);
        gm.enableTwoKeyShutdown();

        vm.prank(d.ownerSafe);
        vm.expectRevert(GuardianModule.NoProposal.selector);
        gm.confirmShutdown();

        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.proposeShutdown();
        vm.prank(d.ownerSafe);
        vm.expectRevert(GuardianModule.NotGuardian.selector);
        gm.proposeShutdown();

        uint256 expiry = block.timestamp + BaseConstants.SHUTDOWN_TTL;
        vm.expectEmit(true, false, false, true, address(gm));
        emit GuardianModule.ShutdownProposed(d.guardian, expiry);
        vm.prank(d.guardian);
        gm.proposeShutdown();
        assertEq(gm.shutdownProposalExpiry(), expiry);
        assertEq(gm.shutdownProposer(), d.guardian);
        assertFalse(vault.isShutdown());

        vm.prank(d.guardian);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        gm.confirmShutdown();
        vm.prank(stranger);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        gm.confirmShutdown();
        vm.prank(d.allocator);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        gm.confirmShutdown();

        vm.warp(expiry);
        _mockPrice();
        uint256 quoted = vault.maxWithdraw(user);
        vm.expectEmit(true, false, false, true, address(gm));
        emit GuardianModule.ShutdownConfirmed(d.ownerSafe);
        vm.expectEmit(true, false, false, true, address(gm));
        emit GuardianModule.VaultShutdown(d.ownerSafe, gm.MODE_TWO_KEY());
        vm.prank(d.ownerSafe);
        gm.confirmShutdown();

        assertTrue(vault.isShutdown());
        assertTrue(gm.shutdownConfirmed());
        assertEq(gm.shutdownAt(), expiry);
        assertEq(gm.confirmedAt(), expiry);
        assertEq(gm.confirmedExpiry(), expiry);
        assertGe(gm.shutdownAt(), gm.twoKeyEnabledAt());
        assertEq(gm.shutdownProposalExpiry(), 0);
        assertEq(vault.maxDeposit(user), 0);
        assertEq(vault.maxWithdraw(user), quoted);
        assertFalse(strategy.isShutdown());

        uint256 cash = IERC20(TestnetConstants.USDC).balanceOf(user);
        uint256 shares = vault.maxRedeem(user);
        vm.prank(user);
        uint256 paid = vault.redeem(shares, user, user, BaseConstants.MAX_LOSS_BPS);
        assertEq(paid, quoted);
        assertEq(vault.balanceOf(user), 0);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(user), cash + paid);

        vm.prank(d.guardian);
        vm.expectRevert(GuardianModule.TwoKeyOn.selector);
        gm.shutdownVault();
    }

    function test_expiredProposalRevertsAndAFreshOneCanBeConfirmed() public {
        vm.prank(d.guardian);
        gm.proposeShutdown();
        uint256 expiry = gm.shutdownProposalExpiry();
        vm.warp(expiry + 1);
        vm.prank(d.ownerSafe);
        vm.expectRevert(GuardianModule.NoProposal.selector);
        gm.confirmShutdown();
        assertFalse(vault.isShutdown());
        assertFalse(gm.shutdownConfirmed());

        vm.prank(d.guardian);
        gm.proposeShutdown();
        vm.prank(d.ownerSafe);
        gm.confirmShutdown();
        assertTrue(vault.isShutdown());
        assertTrue(gm.shutdownConfirmed());
        assertFalse(gm.twoKeyShutdown());
        assertGt(vault.maxWithdraw(user), 0);
        assertEq(vault.maxWithdraw(user), vault.convertToAssets(vault.balanceOf(user)));
    }

    function test_mainnetProfileRejectsAnEoaUntilTheSafeThresholdIsTwo() public {
        address safe = makeAddr("mainnet-safe");
        GuardianModule mainnet =
            new GuardianModule(safe, d.guardian, d.vault, d.timelock48, d.timelock72, address(this), false, true);
        assertFalse(mainnet.testnetMode());
        assertTrue(mainnet.enforceSafeThreshold());
        assertFalse(mainnet.twoKeyShutdown());

        vm.prank(d.guardian);
        vm.expectRevert(GuardianModule.NotOwner.selector);
        mainnet.enableTwoKeyShutdown();

        vm.prank(safe);
        vm.expectRevert(GuardianModule.SafeThreshold.selector);
        mainnet.enableTwoKeyShutdown();

        vm.mockCall(safe, abi.encodeWithSignature("getThreshold()"), abi.encode(uint256(1)));
        vm.prank(safe);
        vm.expectRevert(GuardianModule.SafeThreshold.selector);
        mainnet.enableTwoKeyShutdown();

        vm.mockCall(safe, abi.encodeWithSignature("getThreshold()"), abi.encode(uint256(2)));
        vm.prank(safe);
        mainnet.enableTwoKeyShutdown();
        assertTrue(mainnet.twoKeyShutdown());
        assertEq(mainnet.twoKeyEnabledAt(), block.timestamp);

        vm.prank(safe);
        vm.expectRevert(GuardianModule.TwoKeyOn.selector);
        mainnet.enableTwoKeyShutdown();

        vm.prank(d.guardian);
        vm.expectRevert(GuardianModule.TwoKeyOn.selector);
        mainnet.shutdownVault();
    }

    /// @dev Yearn VaultV3 3.0.4 forces the debt target to 0 while shutdown.
    /// An increase reverts. Idle can still be withdrawn.
    function test_testnetVaultShutdownRejectsAHigherDebtTarget() public {
        ShutdownFaucet usdc = new ShutdownFaucet();
        TestnetVault bare = new TestnetVault(address(usdc), address(this), address(uint160(uint256(keccak256("bare")))));
        HoldingStrategy lender = new HoldingStrategy(address(usdc), address(bare));
        bare.add_strategy(address(lender), true);
        bare.update_max_debt_for_strategy(address(lender), 1_000e6);

        usdc.mint(address(this), 100e6);
        usdc.approve(address(bare), 100e6);
        bare.deposit(100e6, address(this));
        uint256 quoted = bare.maxWithdraw(address(this));

        bare.update_debt(address(lender), 40e6, 0);
        assertEq(bare.totalDebt(), 40e6);

        bare.shutdown_vault();
        assertTrue(bare.isShutdown());
        assertEq(bare.maxDeposit(address(this)), 0);

        vm.expectRevert(TestnetVault.Closed.selector);
        bare.update_debt(address(lender), 50e6, 0);
        assertEq(bare.totalDebt(), 40e6);

        bare.update_debt(address(lender), 10e6, 0);
        assertEq(bare.totalDebt(), 0);
        assertEq(bare.totalIdle(), 100e6);
        assertEq(bare.maxWithdraw(address(this)), quoted);

        uint256 cash = usdc.balanceOf(address(this));
        bare.withdraw(quoted, address(this), address(this), 0);
        assertEq(bare.balanceOf(address(this)), 0);
        assertEq(usdc.balanceOf(address(this)), cash + quoted);
    }

    function _mockPrice() internal {
        vm.mockCall(
            TestnetConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), int256(100_000_000), block.timestamp, block.timestamp, uint80(1))
        );
    }
}

/// @notice Live Base Sepolia shutdown flags at block 69,536,608.
/// Read with eth_call against https://sepolia.base.org on 2026-12-09. No broadcast.
contract LiveShutdownStateTest is Test {
    uint256 internal constant SNAPSHOT_BLOCK = 69_536_608;

    address internal constant V2_MODULE = 0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD;
    address internal constant V2_VAULT = 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0;
    address internal constant V2_STRATEGY = 0xF601913951B09889067BaDC2ebD582ec9366db46;
    address internal constant V2_OWNER = 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2;
    address internal constant GUARDIAN = 0xb1d573Af3cD813530858E675a977DC9D29E51d89;

    address internal constant V1_MODULE = 0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C;
    address internal constant V1_VAULT = 0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2;
    address internal constant V1_STRATEGY = 0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD;
    address internal constant V1_OWNER = 0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        vm.createSelectFork(rpc, SNAPSHOT_BLOCK);
        assertEq(block.number, SNAPSHOT_BLOCK);
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
    }

    function test_v2ShutdownFlagsAtTheSnapshot() public view {
        GuardianModule gm = GuardianModule(V2_MODULE);
        TestnetVault vault = TestnetVault(V2_VAULT);
        TestnetDirectAaveStrategy strategy = TestnetDirectAaveStrategy(V2_STRATEGY);

        assertEq(gm.VAULT(), V2_VAULT);
        assertEq(gm.OWNER_SAFE(), V2_OWNER);
        assertEq(gm.guardian(), GUARDIAN);
        assertTrue(gm.testnetMode());
        assertFalse(gm.enforceSafeThreshold());
        assertTrue(gm.closed());
        assertFalse(gm.twoKeyShutdown());
        assertEq(gm.twoKeyEnabledAt(), 0);
        assertEq(gm.shutdownAt(), 0);
        assertFalse(gm.shutdownConfirmed());
        assertEq(gm.shutdownProposalExpiry(), 0);
        assertEq(gm.shutdownProposer(), address(0));
        assertEq(address(gm).code.length, 7_532);
        assertEq(V2_OWNER.code.length, 0);
        assertEq(GUARDIAN.code.length, 0);

        assertFalse(vault.isShutdown());
        assertFalse(vault.shutdown());
        assertEq(vault.totalAssets(), 60_000_000);
        assertEq(vault.totalIdle(), 60_000_000);
        assertEq(vault.totalDebt(), 0);
        assertEq(vault.totalSupply(), 60_000_000);
        assertGt(vault.maxDeposit(address(1)), 0);
        assertEq(vault.roles(V2_MODULE), VaultRoles.GUARDIAN_ROLES);
        assertEq(address(vault).code.length, 8_838);

        assertEq(strategy.emergencyAdmin(), V2_MODULE);
        assertFalse(strategy.isShutdown());
        assertEq(address(strategy).code.length, 4_475);
    }

    function test_v1ShutdownFlagsAtTheSnapshot() public view {
        GuardianModule gm = GuardianModule(V1_MODULE);
        TestnetVault vault = TestnetVault(V1_VAULT);

        assertEq(gm.VAULT(), V1_VAULT);
        assertEq(gm.OWNER_SAFE(), V1_OWNER);
        assertEq(gm.guardian(), GUARDIAN);
        assertEq(gm.DEPLOYER(), V1_OWNER);
        assertTrue(gm.testnetMode());
        assertFalse(gm.enforceSafeThreshold());
        assertTrue(gm.closed());
        assertFalse(gm.twoKeyShutdown());
        assertEq(gm.twoKeyEnabledAt(), 0);
        assertEq(gm.shutdownAt(), 0);
        assertFalse(gm.shutdownConfirmed());
        assertEq(gm.shutdownProposalExpiry(), 0);
        assertEq(gm.shutdownProposer(), address(0));
        assertEq(address(gm).code.length, 7_532);
        assertEq(V1_OWNER.code.length, 0);

        assertFalse(vault.isShutdown());
        assertFalse(vault.shutdown());
        assertEq(vault.totalAssets(), 10_000_000);
        assertEq(vault.totalIdle(), 6_000_001);
        assertEq(vault.totalDebt(), 3_999_999);
        assertEq(vault.totalSupply(), 10_000_000);
        assertGt(vault.maxDeposit(address(1)), 0);
        assertEq(vault.roles(V1_MODULE), VaultRoles.GUARDIAN_ROLES);
        assertEq(address(vault).code.length, 8_646);
        assertEq(V1_STRATEGY.code.length, 3_090);

        (bool ok, bytes memory data) = V1_STRATEGY.staticcall(abi.encodeWithSignature("isShutdown()"));
        assertFalse(ok);
        assertEq(data.length, 0);
        (ok, data) = V1_STRATEGY.staticcall(abi.encodeWithSignature("emergencyAdmin()"));
        assertFalse(ok);
        assertEq(data.length, 0);
        (ok, data) = V1_STRATEGY.staticcall(abi.encodeWithSignature("shutdownStrategy()"));
        assertFalse(ok);
        assertEq(data.length, 0);
    }
}
