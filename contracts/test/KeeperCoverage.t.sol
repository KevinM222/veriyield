// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {Reporter} from "../src/Reporter.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {VeriYieldCreKeeperAdapter} from "../src/VeriYieldCreKeeperAdapter.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {CreGuardianStub, ConfirmingGuardian} from "./CreReceiver.t.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

contract KeepToken {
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

contract KeepStrategy {
    KeepToken public immutable asset;
    address public immutable vault;
    uint256 public held;

    constructor(address asset_, address vault_) {
        asset = KeepToken(asset_);
        vault = vault_;
    }

    function deposit(uint256 assets, address) external returns (uint256) {
        require(msg.sender == vault, "vault");
        asset.transferFrom(msg.sender, address(this), assets);
        held += assets;
        return assets;
    }

    function withdraw(uint256 assets, address receiver, address) external returns (uint256) {
        require(msg.sender == vault, "vault");
        uint256 pay = assets > held ? held : assets;
        held -= pay;
        if (pay > 0) asset.transfer(receiver, pay);
        return pay;
    }

    function estimatedAssets() external view returns (uint256) {
        return held;
    }

    function emergencyAdmin() external view returns (address) {
        return address(0);
    }
}

contract ShortConfigGuard {
    mapping(address => bool) public allocators;
    uint256 public minIdleBps = 2_000;
    uint256 public epochMoveBps = 2_500;
    uint256 public cooldown = 1 hours;
    uint256 public movedThisEpoch;
    uint256 public epochStart;
    mapping(address => uint256) public lastMove;
    bool public shortConfig;
    bool public failConfig;
    bool public threeWord;

    constructor() {
        epochStart = block.timestamp;
    }

    function setAllocator(address who, bool ok) external {
        allocators[who] = ok;
    }

    function setShort(bool value) external {
        shortConfig = value;
    }

    function setFail(bool value) external {
        failConfig = value;
    }

    function setThree(bool value) external {
        threeWord = value;
    }

    fallback() external {
        if (failConfig) revert("cfg");
        if (shortConfig) {
            assembly {
                return(0, 32)
            }
        }
        if (threeWord) {
            bytes memory three = abi.encode(true, uint256(40_000e6), uint256(8_000));
            assembly {
                return(add(three, 32), mload(three))
            }
        }
        bytes memory data = abi.encode(true, uint256(40_000e6), uint256(8_000), uint256(10));
        assembly {
            return(add(data, 32), mload(data))
        }
    }

    function setTargetDebt(address, uint256, uint256) external returns (uint256) {
        return 0;
    }
}

/// @dev Keeper talks to typed Testnet contracts. These tests etch mocks onto
/// those addresses after construction so preview branches can be forced.
contract KeeperCoverageTest is Test {
    KeepToken internal token;
    TestnetVault internal vault;
    TestnetDirectAaveStrategy internal strategy;
    Reporter internal reporter;
    AllocatorGuard internal guard;
    TestnetKeeper internal keeper;
    address internal allocator = address(this);

    function setUp() public {
        vm.warp(1_700_000_000);
        token = new KeepToken();
        vault = new TestnetVault(address(token), address(this), address(uint160(uint256(keccak256("keep")))));
        strategy = new TestnetDirectAaveStrategy(
            address(vault), address(token), address(uint160(11)), address(uint160(12)), address(this)
        );
        reporter = new Reporter(address(vault));
        guard = new AllocatorGuard(address(vault), address(this), address(this), allocator, address(strategy));
        keeper = new TestnetKeeper(address(vault), address(strategy), address(reporter), address(guard));
        vault.add_strategy(address(strategy), true);
        vault.update_max_debt_for_strategy(address(strategy), type(uint256).max);
        vault.add_role(address(reporter), 32);
        vault.add_role(address(guard), 64);
        token.mint(address(this), 100_000e6);
        token.approve(address(vault), type(uint256).max);
        vm.mockCall(address(strategy), abi.encodeWithSignature("estimatedAssets()"), abi.encode(uint256(0)));
    }

    function test_constructorBadParamsAndInactivePreview() public {
        vm.expectRevert(TestnetKeeper.BadParams.selector);
        new TestnetKeeper(address(0), address(strategy), address(reporter), address(guard));
        vm.expectRevert(TestnetKeeper.BadParams.selector);
        new TestnetKeeper(address(vault), address(0), address(reporter), address(guard));
        vm.expectRevert(TestnetKeeper.BadParams.selector);
        new TestnetKeeper(address(vault), address(strategy), address(0), address(guard));
        vm.expectRevert(TestnetKeeper.BadParams.selector);
        new TestnetKeeper(address(vault), address(strategy), address(reporter), address(0));

        TestnetVault empty =
            new TestnetVault(address(token), address(this), address(uint160(uint256(keccak256("empty")))));
        TestnetDirectAaveStrategy idle = new TestnetDirectAaveStrategy(
            address(empty), address(token), address(uint160(11)), address(uint160(12)), address(this)
        );
        Reporter r = new Reporter(address(empty));
        AllocatorGuard g = new AllocatorGuard(address(empty), address(this), address(this), allocator, address(idle));
        TestnetKeeper k = new TestnetKeeper(address(empty), address(idle), address(r), address(g));
        g.proposeAllocator(address(k));
        g.confirmAllocator(address(k));
        TestnetKeeper.Preview memory plan = k.preview();
        assertFalse(plan.canReport);
        assertEq(plan.reportSkip, k.SKIP_INACTIVE());
        assertFalse(k.report());

        vm.chainId(BaseConstants.CHAIN_ID);
        vm.expectRevert(TestnetKeeper.MainnetBlocked.selector);
        keeper.allocate();
        vm.expectRevert(TestnetKeeper.MainnetBlocked.selector);
        keeper.preview();
        vm.chainId(31337);
        assertFalse(keeper.isForwarder(address(1)));
    }

    function test_zeroAssetsAndUnapprovedAndNotAllocatorPreview() public {
        TestnetKeeper.Preview memory plan = keeper.preview();
        assertEq(plan.allocateSkip, keeper.SKIP_NOT_ALLOCATOR());

        guard.proposeAllocator(address(keeper));
        guard.confirmAllocator(address(keeper));
        plan = keeper.preview();
        assertEq(plan.allocateSkip, keeper.SKIP_IDLE_FLOOR());

        vault.deposit(10_000e6, address(this));
        plan = keeper.preview();
        // 20% idle floor on 10_000 USDC leaves 8_000 above the floor. The 25%
        // epoch budget is 2_500, and debt starts at 0, so the push target is 2_500.
        assertTrue(plan.canAllocate);
        assertEq(plan.currentDebt, 0);
        assertEq(plan.targetDebt, 2_500e6);
        assertEq(plan.allocateSkip, bytes32(0));
        assertGt(plan.targetDebt, plan.currentDebt);
    }

    function test_threeWordConfigAndFailedConfig() public {
        ShortConfigGuard short = new ShortConfigGuard();
        TestnetKeeper k = new TestnetKeeper(address(vault), address(strategy), address(reporter), address(short));
        short.setAllocator(address(k), true);
        vault.deposit(10_000e6, address(this));

        short.setFail(true);
        TestnetKeeper.Preview memory failed = k.preview();
        assertFalse(failed.canAllocate);
        assertEq(failed.currentDebt, 0);
        assertEq(failed.targetDebt, 0);
        assertEq(failed.allocateSkip, k.SKIP_NO_ROOM());

        short.setFail(false);
        short.setShort(true);
        TestnetKeeper.Preview memory shortRet = k.preview();
        assertFalse(shortRet.canAllocate);
        assertEq(shortRet.currentDebt, 0);
        assertEq(shortRet.targetDebt, 0);
        assertEq(shortRet.allocateSkip, k.SKIP_NO_ROOM());

        short.setShort(false);
        short.setThree(true);
        TestnetKeeper.Preview memory three = k.preview();
        assertTrue(three.canAllocate);
        assertEq(three.currentDebt, 0);
        assertEq(three.targetDebt, 2_500e6);
        assertEq(three.allocateSkip, bytes32(0));
    }

    function test_previewPullAndPushBranches() public {
        guard.proposeAllocator(address(keeper));
        guard.confirmAllocator(address(keeper));
        vm.mockCall(address(strategy), abi.encodeWithSignature("estimatedAssets()"), abi.encode(uint256(50e6)));

        // Cap is 100% of 100 assets. Debt 110 is 10 above the cap. Idle is 0 and
        // the floor is 0, so the keeper still pulls the 10 back to the cap.
        vm.mockCall(address(vault), abi.encodeWithSignature("totalAssets()"), abi.encode(uint256(100e6)));
        vm.mockCall(address(vault), abi.encodeWithSignature("totalIdle()"), abi.encode(uint256(0)));
        vm.mockCall(
            address(vault),
            abi.encodeWithSignature("strategies(address)", address(strategy)),
            abi.encode(uint256(1), block.timestamp, uint256(110e6), type(uint256).max)
        );
        TestnetKeeper.Preview memory overCap = keeper.preview();
        assertTrue(overCap.canAllocate);
        assertEq(overCap.currentDebt, 110e6);
        assertEq(overCap.targetDebt, 100e6);
        assertEq(overCap.allocateSkip, bytes32(0));

        // Raise the floor so a pull still has a shortfall to cover.
        guard.bootstrapMinIdleBps(2_000);

        // A pull that fits: idle 10, floor 20, debt 30, shortfall 10, target 20.
        vm.mockCall(address(vault), abi.encodeWithSignature("totalIdle()"), abi.encode(uint256(10e6)));
        vm.mockCall(
            address(vault),
            abi.encodeWithSignature("strategies(address)", address(strategy)),
            abi.encode(uint256(1), block.timestamp, uint256(30e6), type(uint256).max)
        );
        TestnetKeeper.Preview memory pull = keeper.preview();
        assertTrue(pull.canAllocate);
        assertEq(pull.currentDebt, 30e6);
        assertEq(pull.targetDebt, 20e6);
        assertLt(pull.targetDebt, pull.currentDebt);
        assertEq(pull.allocateSkip, bytes32(0));

        // Debt 110, idle 1, floor 20. The pull is limited by the 25 epoch room,
        // and 110 - 25 = 85 is inside the 100 cap, so the preview allocates.
        vm.mockCall(
            address(vault),
            abi.encodeWithSignature("strategies(address)", address(strategy)),
            abi.encode(uint256(1), block.timestamp, uint256(110e6), type(uint256).max)
        );
        vm.mockCall(address(vault), abi.encodeWithSignature("totalIdle()"), abi.encode(uint256(1e6)));
        TestnetKeeper.Preview memory stillOver = keeper.preview();
        assertTrue(stillOver.canAllocate);
        assertEq(stillOver.currentDebt, 110e6);
        assertEq(stillOver.targetDebt, 91e6);

        // Absolute cap 10 is below the bps cap. 95 - 25 is above 10, so the preview skips.
        vm.mockCall(
            address(vault),
            abi.encodeWithSignature("strategies(address)", address(strategy)),
            abi.encode(uint256(1), block.timestamp, uint256(95e6), type(uint256).max)
        );
        vm.mockCall(
            address(guard),
            abi.encodeWithSignature("configs(address)", address(strategy)),
            abi.encode(true, uint256(10e6), uint256(8_000), uint256(10))
        );
        TestnetKeeper.Preview memory tightCap = keeper.preview();
        assertFalse(tightCap.canAllocate);
        assertEq(tightCap.currentDebt, 95e6);
        assertEq(tightCap.allocateSkip, keeper.SKIP_EPOCH());
        vm.clearMockedCalls();
        vm.mockCall(address(strategy), abi.encodeWithSignature("estimatedAssets()"), abi.encode(uint256(0)));

        // Push: 20_000 idle, floor 4_000, epoch room 5_000, target debt 5_000.
        vault.deposit(20_000e6, address(this));
        TestnetKeeper.Preview memory push = keeper.preview();
        assertTrue(push.canAllocate);
        assertEq(push.currentDebt, 0);
        assertEq(push.targetDebt, 5_000e6);
        assertGt(push.targetDebt, push.currentDebt);
        assertEq(push.allocateSkip, bytes32(0));

        vm.mockCall(
            address(guard),
            abi.encodeWithSignature("configs(address)", address(strategy)),
            abi.encode(true, uint256(0), uint256(8_000), uint256(10))
        );
        TestnetKeeper.Preview memory noRoom = keeper.preview();
        assertFalse(noRoom.canAllocate);
        assertEq(noRoom.currentDebt, 0);
        assertEq(noRoom.allocateSkip, keeper.SKIP_NO_ROOM());
        vm.clearMockedCalls();
        vm.mockCall(address(strategy), abi.encodeWithSignature("estimatedAssets()"), abi.encode(uint256(0)));

        // Shortfall 20 is larger than debt 5, so the pull target is 0.
        vm.mockCall(address(strategy), abi.encodeWithSignature("estimatedAssets()"), abi.encode(uint256(5e6)));
        vm.mockCall(address(vault), abi.encodeWithSignature("totalAssets()"), abi.encode(uint256(100e6)));
        vm.mockCall(address(vault), abi.encodeWithSignature("totalIdle()"), abi.encode(uint256(0)));
        vm.mockCall(
            address(vault),
            abi.encodeWithSignature("strategies(address)", address(strategy)),
            abi.encode(uint256(1), block.timestamp, uint256(5e6), type(uint256).max)
        );
        TestnetKeeper.Preview memory fullPull = keeper.preview();
        assertTrue(fullPull.canAllocate);
        assertEq(fullPull.currentDebt, 5e6);
        assertEq(fullPull.targetDebt, 0);
        assertLt(fullPull.targetDebt, fullPull.currentDebt);

        // Epoch room is 5. Shortfall is 20. Debt 30 minus 5 stays inside the cap, target 25.
        vm.mockCall(address(guard), abi.encodeWithSignature("movedThisEpoch()"), abi.encode(uint256(20e6)));
        vm.mockCall(address(guard), abi.encodeWithSignature("epochStart()"), abi.encode(block.timestamp));
        vm.mockCall(address(guard), abi.encodeWithSignature("epochMoveBps()"), abi.encode(uint256(2_500)));
        vm.mockCall(
            address(vault),
            abi.encodeWithSignature("strategies(address)", address(strategy)),
            abi.encode(uint256(1), block.timestamp, uint256(30e6), type(uint256).max)
        );
        vm.mockCall(address(vault), abi.encodeWithSignature("totalIdle()"), abi.encode(uint256(0)));
        TestnetKeeper.Preview memory partialPull = keeper.preview();
        assertTrue(partialPull.canAllocate);
        assertEq(partialPull.currentDebt, 30e6);
        assertEq(partialPull.targetDebt, 25e6);
        assertLt(partialPull.targetDebt, partialPull.currentDebt);

        // No debt and idle under the floor: nothing to pull.
        vm.mockCall(
            address(vault),
            abi.encodeWithSignature("strategies(address)", address(strategy)),
            abi.encode(uint256(1), block.timestamp, uint256(0), type(uint256).max)
        );
        TestnetKeeper.Preview memory empty = keeper.preview();
        assertFalse(empty.canAllocate);
        assertEq(empty.currentDebt, 0);
        assertEq(empty.targetDebt, 0);
        assertEq(empty.allocateSkip, keeper.SKIP_IDLE_FLOOR());
        vm.clearMockedCalls();
        vm.mockCall(address(strategy), abi.encodeWithSignature("estimatedAssets()"), abi.encode(uint256(0)));

        vm.mockCall(
            address(guard),
            abi.encodeWithSignature("configs(address)", address(strategy)),
            abi.encode(false, uint256(40_000e6), uint256(8_000), uint256(10))
        );
        TestnetKeeper.Preview memory plan = keeper.preview();
        assertFalse(plan.canAllocate);
        assertEq(plan.allocateSkip, keeper.SKIP_NO_ROOM());
        assertEq(plan.currentDebt, vault.strategies(address(strategy)).current_debt);
    }
}

contract AdapterCoverageTest is Test {
    bytes32 internal constant WORKFLOW_ID = keccak256("veriyield.cre.keeper.cov");
    address internal forwarder = makeAddr("forwarder");
    address internal owner = makeAddr("workflow-owner");
    address internal guardian = makeAddr("guardian");
    address internal timelock = makeAddr("timelock");
    CovPoke internal keeper;
    CreGuardianStub internal module;
    VeriYieldCreKeeperAdapter internal adapter;

    function setUp() public {
        vm.warp(1_700_000_000);
        vm.etch(timelock, hex"fe");
        keeper = new CovPoke();
        module = new CreGuardianStub(guardian);
        adapter = _new(address(keeper), address(module), forwarder);
    }

    function test_adminRejectsAndConfirmGuards() public {
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        address[] memory zeroFw = new address[](1);
        zeroFw[0] = address(0);
        new VeriYieldCreKeeperAdapter(_init(address(keeper), address(module)), zeroFw);

        vm.chainId(BaseConstants.CHAIN_ID);
        vm.prank(forwarder);
        vm.expectRevert(VeriYieldCreKeeperAdapter.MainnetBlocked.selector);
        adapter.onReport("", "");
        vm.chainId(31337);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotGuardian.selector);
        adapter.pause();
        vm.prank(address(module));
        adapter.pause();
        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotGuardian.selector);
        adapter.unpause();
        vm.prank(timelock);
        adapter.unpause();
        vm.prank(guardian);
        adapter.unpause();

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotGovernor.selector);
        adapter.setForwarder(forwarder, false);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.setForwarder(address(0), true);
        vm.prank(timelock);
        adapter.setForwarder(forwarder, false);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotGovernor.selector);
        adapter.setWorkflow(WORKFLOW_ID, "veriyield-keeper", owner, false, 0);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.setWorkflow(bytes32(0), "veriyield-keeper", owner, true, 0);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.setWorkflow(WORKFLOW_ID, "", owner, true, 0);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.setWorkflow(WORKFLOW_ID, "veriyield-keeper", address(0), true, 0);
        vm.prank(timelock);
        adapter.setWorkflow(WORKFLOW_ID, "veriyield-keeper", owner, false, 99);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotGovernor.selector);
        adapter.setMaxNonceGap(10);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.setMaxNonceGap(0);
        uint64 tooBig = adapter.MAX_NONCE_GAP() + 1;
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.setMaxNonceGap(tooBig);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotGovernor.selector);
        adapter.resetNonce(1);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.ResetNotForward.selector);
        adapter.resetNonce(0);

        vm.prank(makeAddr("nope"));
        vm.expectRevert(VeriYieldCreKeeperAdapter.NotGovernor.selector);
        adapter.setMinGas(500_000);
        uint256 gasTooBig = adapter.MAX_MIN_GAS() + 1;
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.setMinGas(gasTooBig);

        vm.prank(guardian);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.confirmForwarder(address(0));
        vm.prank(guardian);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.confirmForwarder(TestnetConstants.CRE_SIM_FORWARDER);
        vm.prank(guardian);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.confirmMaxNonceGap(0);
        vm.prank(guardian);
        vm.expectRevert(VeriYieldCreKeeperAdapter.BadParams.selector);
        adapter.confirmMinGas(1);
        vm.prank(guardian);
        adapter.confirmForwarder(makeAddr("fw2"));
        vm.prank(guardian);
        adapter.confirmMaxNonceGap(2_000);
        vm.prank(guardian);
        adapter.confirmMinGas(600_000);
        vm.prank(guardian);
        adapter.confirmWorkflowAdd(keccak256("n"), "veriyield-keeper", owner, 0);
        vm.prank(guardian);
        adapter.confirmWorkflowExpiry(WORKFLOW_ID, "veriyield-keeper", owner, 0);

        assertFalse(adapter.supportsInterface(0xffffffff));
        assertFalse(adapter.supportsInterface(bytes4(0x12345678)));
    }

    function test_looseningWithoutConfirmFlagAndResetAnchor() public {
        module.setTwoKey(true);
        address next = makeAddr("fw-next");
        vm.prank(timelock);
        adapter.setForwarder(next, true);
        vm.prank(timelock);
        adapter.resetNonce(5);
        assertEq(adapter.lastNonce(), 5);
        assertEq(adapter.highestSeenNonce(), 5);

        ConfirmingGuardian gate = new ConfirmingGuardian(guardian);
        gate.setTwoKey(true);
        VeriYieldCreKeeperAdapter gated = _new(address(keeper), address(gate), forwarder);
        vm.prank(timelock);
        vm.expectRevert(VeriYieldCreKeeperAdapter.TwoKeyRequired.selector);
        gated.setForwarder(next, true);
    }

    function _new(address keeper_, address module_, address forwarder_)
        internal
        returns (VeriYieldCreKeeperAdapter)
    {
        address[] memory fw = new address[](1);
        fw[0] = forwarder_;
        return new VeriYieldCreKeeperAdapter(_init(keeper_, module_), fw);
    }

    function _init(address keeper_, address module_) internal view returns (VeriYieldCreKeeperAdapter.Init memory) {
        return VeriYieldCreKeeperAdapter.Init({
            keeper: keeper_,
            guardianModule: module_,
            timelock: timelock,
            chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
            workflowId: WORKFLOW_ID,
            workflowName: "veriyield-keeper",
            workflowOwner: owner
        });
    }
}

contract CovPoke {
    function poke() external pure returns (bool, bool) {
        return (false, false);
    }
}
