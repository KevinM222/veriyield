// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetSequencerBypass} from "../src/testnet/TestnetSequencerBypass.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {VeriYieldTimelock} from "../src/VeriYieldTimelock.sol";
import {DeployTestnet} from "../script/DeployTestnet.s.sol";

/// @dev Faucet stand-in for the local size test. Etched onto the USDC address so
/// {_deploy} can pull a seed without a fork. Not part of the broadcast.
contract SeedFaucet {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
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

abstract contract TestnetChecks is Test, TestnetDeployer {
    function _assertSizes(TestnetDeployment memory d) internal view {
        _fit("timelock48", d.timelock48, _timelockInit(d.ownerSafe, d.deployer));
        _fit("timelock72", d.timelock72, _timelockInit(d.ownerSafe, d.deployer));
        _fit("vault", d.vault, _vaultInit(d.deployer));
        _fit("guardianModule", d.guardianModule, _guardianInit(d));
        _fit("sequencerBypass", d.sequencerBypass, type(TestnetSequencerBypass).creationCode);
        _fit("hook", d.hook, _hookInit(d));
        _fit("strategy", d.strategy, _strategyInit(d));
        _fit("reporter", d.reporter, bytes.concat(type(Reporter).creationCode, abi.encode(d.vault)));
        _fit("allocatorGuard", d.allocatorGuard, _guardInit(d));
        _fit("roleManager", d.roleManager, _roleManagerInit(d));
    }

    function _fit(string memory name, address live, bytes memory initcode) internal view {
        assertGt(live.code.length, 0, name);
        assertLe(live.code.length, 24_576, name);
        assertLe(initcode.length, 49_152, name);
    }

    function _timelockInit(address owner, address admin) internal pure returns (bytes memory) {
        address[] memory proposers = new address[](1);
        proposers[0] = owner;
        address[] memory executors = new address[](1);
        executors[0] = owner;
        return bytes.concat(
            type(VeriYieldTimelock).creationCode,
            abi.encode(TestnetConstants.DELAY, proposers, executors, admin, TestnetConstants.DELAY)
        );
    }

    function _vaultInit(address actor) internal pure returns (bytes memory) {
        return bytes.concat(type(TestnetVault).creationCode, abi.encode(TestnetConstants.USDC, actor, FACTORY_MARKER));
    }

    function _guardianInit(TestnetDeployment memory d) internal pure returns (bytes memory) {
        return bytes.concat(
            type(GuardianModule).creationCode,
            abi.encode(d.ownerSafe, d.guardian, d.vault, d.timelock48, d.timelock72, d.deployer, true, false)
        );
    }

    function _hookInit(TestnetDeployment memory d) internal pure returns (bytes memory) {
        return bytes.concat(
            type(OracleDepositHook).creationCode,
            abi.encode(
                d.vault,
                d.guardianModule,
                d.timelock48,
                d.priceFeed,
                d.sequencerBypass,
                TestnetConstants.DEPOSIT_CAP,
                true,
                true
            )
        );
    }

    function _strategyInit(TestnetDeployment memory d) internal pure returns (bytes memory) {
        return bytes.concat(
            type(TestnetDirectAaveStrategy).creationCode,
            abi.encode(
                d.vault, TestnetConstants.USDC, TestnetConstants.AAVE_POOL, TestnetConstants.AUSDC, d.guardianModule
            )
        );
    }

    function _guardInit(TestnetDeployment memory d) internal pure returns (bytes memory) {
        return bytes.concat(
            type(AllocatorGuard).creationCode,
            abi.encode(d.vault, d.guardianModule, d.timelock72, d.allocator, d.strategy)
        );
    }

    function _roleManagerInit(TestnetDeployment memory d) internal pure returns (bytes memory) {
        return bytes.concat(
            type(VeriYieldRoleManager).creationCode,
            abi.encode(
                d.timelock72,
                d.timelock48,
                d.deployer,
                d.guardianModule,
                d.allocatorGuard,
                d.reporter,
                TestnetConstants.USDC,
                FACTORY_MARKER
            )
        );
    }

    function _assertWired(TestnetDeployment memory d, uint256 seed) internal view {
        TestnetVault vault = TestnetVault(d.vault);
        assertEq(vault.role_manager(), d.roleManager);
        assertEq(vault.factory(), FACTORY_MARKER);
        assertEq(vault.asset(), TestnetConstants.USDC);
        assertEq(vault.deposit_hook(), d.hook);
        assertEq(vault.strategy(), d.strategy);
        assertEq(vault.balanceOf(BaseConstants.BURN), seed);
        assertEq(vault.totalIdle(), seed);
        assertEq(vault.roles(d.deployer), 0);
        assertEq(vault.roles(d.timelock72), VaultRoles.TL72_ROLES);
        assertEq(vault.roles(d.timelock48), VaultRoles.TL48_ROLES);
        assertEq(vault.roles(d.allocatorGuard), VaultRoles.ALLOCATOR_ROLES);
        assertEq(vault.roles(d.reporter), VaultRoles.REPORTER_ROLES);
        assertEq(vault.roles(d.guardianModule), VaultRoles.GUARDIAN_ROLES);
        assertEq(vault.strategies(d.strategy).max_debt, BaseConstants.AAVE_CAP_ABS);

        OracleDepositHook hook = OracleDepositHook(d.hook);
        assertTrue(hook.TESTNET_PROFILE());
        assertEq(address(hook.priceFeed()), TestnetConstants.USDC_USD_FEED);
        assertEq(address(hook.sequencerFeed()), d.sequencerBypass);
        assertEq(hook.cap(), TestnetConstants.DEPOSIT_CAP);
        assertTrue(hook.launchUnpaused());

        GuardianModule gm = GuardianModule(d.guardianModule);
        assertEq(gm.OWNER_SAFE(), d.ownerSafe);
        assertEq(gm.guardian(), d.guardian);
        assertEq(gm.DEPLOYER(), d.deployer);
        assertEq(gm.hook(), d.hook);
        assertTrue(gm.closed());
        assertTrue(gm.testnetMode());
        assertFalse(gm.enforceSafeThreshold());
        assertFalse(gm.requiresLooseningConfirm());

        VeriYieldRoleManager rm = VeriYieldRoleManager(d.roleManager);
        assertTrue(rm.closed());
        assertTrue(rm.accepted());
        assertTrue(rm.launchRolesSet());
        assertEq(rm.OWNER(), d.timelock72);
        assertEq(rm.DEPLOYER(), d.deployer);
        assertEq(rm.vault(), d.vault);

        assertTrue(AllocatorGuard(d.allocatorGuard).allocators(d.allocator));
        assertEq(Reporter(d.reporter).VAULT(), d.vault);
        assertEq(TestnetDirectAaveStrategy(d.strategy).vault(), d.vault);
        assertEq(address(TestnetDirectAaveStrategy(d.strategy).pool()), TestnetConstants.AAVE_POOL);
        assertEq(address(TestnetDirectAaveStrategy(d.strategy).aToken()), TestnetConstants.AUSDC);
        assertEq(TestnetDirectAaveStrategy(d.strategy).emergencyAdmin(), d.guardianModule);
        assertFalse(TestnetDirectAaveStrategy(d.strategy).isShutdown());

        _assertTimelock(d.timelock48, d);
        _assertTimelock(d.timelock72, d);
    }

    function _assertTimelock(address timelock, TestnetDeployment memory d) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        assertEq(tl.getMinDelay(), TestnetConstants.DELAY);
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), d.deployer));
        assertTrue(tl.hasRole(tl.CANCELLER_ROLE(), d.guardianModule));
        assertTrue(tl.hasRole(tl.PROPOSER_ROLE(), d.ownerSafe));
        assertTrue(tl.hasRole(tl.EXECUTOR_ROLE(), d.ownerSafe));
        assertFalse(tl.hasRole(tl.EXECUTOR_ROLE(), address(0)));
    }
}

/// @notice Local checks. No RPC. Foundry does not enforce EIP-170 or EIP-3860,
/// so the size asserts are what fail the build when a creation is too big.
contract TestnetDeployTest is TestnetChecks {
    function test_deployFitsEip170AndEip3860() public {
        address owner = makeAddr("owner");
        address guardian = makeAddr("guardian");
        address allocator = makeAddr("allocator");
        uint256 seed = TestnetConstants.SEED;
        _etchFaucet(address(this), seed);

        TestnetDeployment memory system = _deploy(address(this), owner, guardian, allocator, seed);
        _assertSizes(system);
        _assertWired(system, seed);
        assertEq(system.deployer, address(this));
        assertTrue(owner != guardian && guardian != allocator && owner != allocator);
    }

    function test_rejectsActorsThatAreNotDistinct() public {
        vm.expectRevert(BadActors.selector);
        this.deployFor(address(this), address(1), address(1), address(2), 1);
        vm.expectRevert(BadActors.selector);
        this.deployFor(address(this), address(1), address(2), address(1), 1);
        vm.expectRevert(BadActors.selector);
        this.deployFor(address(this), address(2), address(1), address(1), 1);
        vm.expectRevert(BadActors.selector);
        this.deployFor(address(this), address(0), address(1), address(2), 1);
        vm.expectRevert(SeedMissing.selector);
        this.deployFor(address(this), address(1), address(2), address(3), 0);
    }

    function test_profileRevertsOnBaseMainnet() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(MainnetBlocked.selector);
        this.deployFor(address(this), address(1), address(2), address(3), 1);
        vm.expectRevert(abi.encodeWithSelector(TestnetSequencerBypass.MainnetBlocked.selector, BaseConstants.CHAIN_ID));
        new TestnetSequencerBypass();
        vm.expectRevert(TestnetVault.Closed.selector);
        new TestnetVault(TestnetConstants.USDC, address(this), FACTORY_MARKER);
        vm.expectRevert(TestnetDirectAaveStrategy.WrongAsset.selector);
        new TestnetDirectAaveStrategy(
            address(this), TestnetConstants.USDC, TestnetConstants.AAVE_POOL, TestnetConstants.AUSDC, address(1)
        );
        vm.expectRevert(OracleDepositHook.TestnetOnMainnet.selector);
        new OracleDepositHook(address(1), address(2), address(3), address(4), address(5), 1, true, true);
    }

    function test_secondProposerIsGrantedOnBothTimelocks() public {
        address owner = makeAddr("owner");
        address guardian = makeAddr("guardian");
        address allocator = makeAddr("allocator");
        address proposer2 = makeAddr("proposer2");
        uint256 seed = TestnetConstants.SEED;
        _etchFaucet(address(this), seed);

        TestnetDeployment memory system = _deploy(address(this), owner, guardian, allocator, seed, proposer2);
        _assertSecondProposer(system.timelock48, owner, proposer2, address(this));
        _assertSecondProposer(system.timelock72, owner, proposer2, address(this));

        vm.expectRevert(BadActors.selector);
        this.deployFor(address(this), owner, guardian, allocator, seed, owner);
        vm.expectRevert(BadActors.selector);
        this.deployFor(address(this), owner, guardian, allocator, seed, address(this));
    }

    function _assertSecondProposer(address timelock, address owner, address proposer2, address deployer) internal view {
        TimelockController tl = TimelockController(payable(timelock));
        assertTrue(tl.hasRole(tl.PROPOSER_ROLE(), owner));
        assertTrue(tl.hasRole(tl.PROPOSER_ROLE(), proposer2));
        assertTrue(tl.hasRole(tl.EXECUTOR_ROLE(), proposer2));
        assertTrue(tl.hasRole(tl.CANCELLER_ROLE(), proposer2));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), proposer2));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), deployer));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), owner));
    }

    function _etchFaucet(address to, uint256 amount) internal {
        SeedFaucet impl = new SeedFaucet();
        vm.etch(TestnetConstants.USDC, address(impl).code);
        SeedFaucet(TestnetConstants.USDC).mint(to, amount);
    }
}

/// @notice The script entrypoint refuses chain 8453 even when the allow flag is set.
/// `forge script` is not in a broadcast context here; {DeployTestnet.run} reverts
/// on 8453 before it reads the flag or opens a fork.
contract DeployTestnetGuardTest is Test {
    function test_scriptRefusesMainnet() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        DeployTestnet script = new DeployTestnet();
        vm.expectRevert(TestnetDeployer.MainnetBlocked.selector);
        script.run();
    }

    function test_scriptRefusesMainnetWhenAllowFlagSet() public {
        vm.chainId(BaseConstants.CHAIN_ID);
        vm.setEnv("VERIYIELD_ALLOW_MAINNET", "true");
        DeployTestnet script = new DeployTestnet();
        vm.expectRevert(TestnetDeployer.MainnetBlocked.selector);
        script.run();
    }

    function test_broadcastRequiresActorEnvAndDryRunFallsBack() public {
        DeployTestnet script = new DeployTestnet();
        bool unset = !vm.envExists("VERIYIELD_OWNER") && !vm.envExists("VERIYIELD_GUARDIAN")
            && !vm.envExists("VERIYIELD_ALLOCATOR");
        if (unset) {
            vm.expectRevert(DeployTestnet.ActorsRequired.selector);
            script.actorsFor(true);
            (address dryOwner, address dryGuardian, address dryAllocator) = script.actorsFor(false);
            assertEq(dryOwner, makeAddr("owner"));
            assertEq(dryGuardian, makeAddr("guardian"));
            assertEq(dryAllocator, makeAddr("allocator"));

            vm.setEnv("VERIYIELD_OWNER", "0x0000000000000000000000000000000000000001");
            vm.expectRevert(DeployTestnet.ActorsRequired.selector);
            script.actorsFor(true);
        }

        vm.setEnv("VERIYIELD_OWNER", "0x0000000000000000000000000000000000000001");
        vm.setEnv("VERIYIELD_GUARDIAN", "0x0000000000000000000000000000000000000002");
        vm.setEnv("VERIYIELD_ALLOCATOR", "0x0000000000000000000000000000000000000003");
        (address ownerSafe, address guardian_, address allocator_) = script.actorsFor(true);
        assertEq(ownerSafe, address(1));
        assertEq(guardian_, address(2));
        assertEq(allocator_, address(3));
        (ownerSafe, guardian_, allocator_) = script.actorsFor(false);
        assertEq(ownerSafe, address(1));
        assertEq(guardian_, address(2));
        assertEq(allocator_, address(3));

        vm.setEnv("VERIYIELD_OWNER", "0x0000000000000000000000000000000000000000");
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.actorsFor(true);

        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkBroadcastActors(address(1), address(1), address(2), address(3));
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkBroadcastActors(address(2), address(1), address(2), address(3));
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkBroadcastActors(address(3), address(1), address(2), address(3));
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkBroadcastActors(address(4), address(0), address(2), address(3));
        script.checkBroadcastActors(address(4), address(1), address(2), address(3));
    }

    function test_broadcastRequiresASecondProposerDistinctFromTheDeployer() public {
        DeployTestnet script = new DeployTestnet();
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.proposerFor(true);

        vm.setEnv("VERIYIELD_PROPOSER2", "0x0000000000000000000000000000000000000004");
        assertEq(script.proposerFor(true), address(4));
        assertEq(script.proposerFor(false), address(4));

        vm.setEnv("VERIYIELD_PROPOSER2", "0x0000000000000000000000000000000000000000");
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.proposerFor(true);

        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkSecondProposer(address(9), address(1), address(2), address(3), address(0));
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkSecondProposer(address(9), address(1), address(2), address(3), address(9));
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkSecondProposer(address(9), address(1), address(2), address(3), address(1));
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkSecondProposer(address(9), address(1), address(2), address(3), address(2));
        vm.expectRevert(DeployTestnet.ActorsRequired.selector);
        script.checkSecondProposer(address(9), address(1), address(2), address(3), address(3));
        script.checkSecondProposer(address(9), address(1), address(2), address(3), address(4));
    }
}

/// @notice Deploys the testnet profile on a Base Sepolia fork and runs the
/// deposit, allocate, report, withdraw, pause, and shutdown path against the
/// real Aave pool and the real USDC/USD proxy. No broadcast.
contract SepoliaForkTest is TestnetChecks {
    /// @dev A block https://sepolia.base.org still served. Latest-head runs move
    /// the Aave index and the 1-wei redeem dust below is not stable.
    uint256 internal constant SEPOLIA_FORK_BLOCK = 66_683_931;

    function test_sepoliaProfileDepositsIntoAave() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        try vm.createSelectFork(rpc, SEPOLIA_FORK_BLOCK) {}
        catch {
            vm.createSelectFork(rpc);
        }
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);

        (bool descOk, bytes memory descData) =
            TestnetConstants.USDC_USD_FEED.staticcall(abi.encodeWithSignature("description()"));
        assertTrue(descOk);
        assertEq(abi.decode(descData, (string)), "USDC / USD");
        (bool decOk, bytes memory decData) =
            TestnetConstants.USDC_USD_FEED.staticcall(abi.encodeWithSignature("decimals()"));
        assertTrue(decOk);
        assertEq(abi.decode(decData, (uint8)), 8);
        assertEq(address(TestnetConstants.USDC).code.length > 0, true);
        assertEq(BaseConstants.SEQUENCER_FEED.code.length, 0);

        address owner = makeAddr("sep-owner");
        address guardian = makeAddr("sep-guardian");
        address allocator = makeAddr("sep-allocator");
        address payer = makeAddr("sep-payer");
        uint256 seed = TestnetConstants.SEED;
        _mint(address(this), seed);
        _mint(payer, 2_000e6);

        TestnetDeployment memory system = _deploy(address(this), owner, guardian, allocator, seed);
        _assertSizes(system);
        _assertWired(system, seed);
        assertGt(OracleDepositHook(system.hook).available_deposit_limit(payer), 0);

        _useVault(system, payer);

        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(abi.encodeWithSelector(TestnetSequencerBypass.MainnetBlocked.selector, BaseConstants.CHAIN_ID));
        new TestnetSequencerBypass();
        vm.expectRevert(MainnetBlocked.selector);
        this.deployFor(address(this), owner, guardian, allocator, seed);
    }

    function _useVault(TestnetDeployment memory system, address payer) internal {
        TestnetVault vault = TestnetVault(system.vault);
        uint256 amount = 1_000e6;
        vm.startPrank(payer);
        IERC20(TestnetConstants.USDC).approve(address(vault), amount);
        vault.deposit(amount, payer);
        vm.stopPrank();
        assertEq(vault.balanceOf(payer), amount);
        assertGt(vault.maxDeposit(payer), 0);
        assertEq(vault.maxRedeem(payer), vault.balanceOf(payer));

        vm.startPrank(payer);
        IERC20(TestnetConstants.USDC).approve(address(vault), 100e6);
        uint256 mintedAssets = vault.mint(100e6, payer);
        vm.stopPrank();
        assertEq(mintedAssets, 100e6);
        assertEq(vault.balanceOf(payer), amount + 100e6);

        vm.prank(system.allocator);
        AllocatorGuard(system.allocatorGuard).setTargetDebt(system.strategy, 200e6, BaseConstants.MAX_LOSS_BPS);
        // Aave can credit one unit under the amount supplied. Booked debt tracks
        // what the strategy can recover, and never the raw request.
        assertLe(vault.totalDebt(), 200e6);
        assertEq(vault.totalDebt(), TestnetDirectAaveStrategy(system.strategy).estimatedAssets());
        assertGt(IERC20(TestnetConstants.AUSDC).balanceOf(system.strategy), 0);
        assertEq(IERC20(TestnetConstants.USDC).allowance(system.strategy, TestnetConstants.AAVE_POOL), 0);

        vm.prank(payer);
        Reporter(system.reporter).reportStrategy(system.strategy);

        // Idle covers this, so the 0 bps exit pays the full amount. Aave's 1 wei
        // is booked on report and shows up on the redeem below, not as a loss
        // this withdraw swallows. 0 bps stays strict on a real shortfall.
        uint256 beforeWithdraw = IERC20(TestnetConstants.USDC).balanceOf(payer);
        vm.prank(payer);
        vault.withdraw(100e6, payer, payer, 0);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(payer), beforeWithdraw + 100e6);
        vm.prank(payer);
        vault.redeem(50e6, payer, payer, 10_000);
        // Supply of 200 USDC has been observed 1 or 2 wei under on aUSDC. The
        // redeem then pays at most 2 wei under 50 USDC. The 0 bps withdraw above
        // still pays the full amount from idle, so the strategy exit stays strict.
        assertApproxEqAbs(
            IERC20(TestnetConstants.USDC).balanceOf(payer), 2_000e6 - amount - 100e6 + 100e6 + 50e6, 2
        );

        vm.prank(system.guardian);
        GuardianModule(system.guardianModule).pauseDeposits();
        assertEq(OracleDepositHook(system.hook).available_deposit_limit(payer), 0);

        vm.prank(system.guardian);
        GuardianModule(system.guardianModule).shutdownVault();
        assertTrue(vault.shutdown());
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        require(ok, "faucet mint");
    }
}
