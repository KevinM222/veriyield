// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {CreSimGuard} from "../src/libraries/CreSimGuard.sol";
import {CreSimThrowaway} from "../src/CreSimThrowaway.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

contract TwoKeyVault {
    function totalAssets() external pure returns (uint256) {
        return 0;
    }
}

contract GuardianModuleStub {
    address public guardian;

    constructor(address guardian_) {
        guardian = guardian_;
    }

    function twoKeyShutdown() external pure returns (bool) {
        return false;
    }
}

contract ShortGuardianStub {
    function guardian() external pure {
        assembly {
            return(0, 16)
        }
    }
}

contract AllocatorTwoKeyTest is Test {
    TwoKeyVault internal vault;
    GuardianModuleStub internal module;
    AllocatorGuard internal guard;
    address internal allocator = makeAddr("allocator");
    address internal strategy = makeAddr("strategy");
    address internal timelock = makeAddr("timelock");
    address internal guardian = makeAddr("guardian");
    address internal stranger = makeAddr("stranger");

    event AllocatorSet(address indexed who, bool ok);
    event AllocatorAddProposed(address indexed who, address indexed by, uint256 expiresAt);
    event AllocatorAddConfirmed(address indexed who, address indexed by);
    event AllocatorAddCancelled(address indexed who, address indexed by);

    function setUp() public {
        vm.warp(1_700_000_000);
        vault = new TwoKeyVault();
        module = new GuardianModuleStub(guardian);
        guard = new AllocatorGuard(address(vault), address(module), timelock, allocator, strategy);
        guard.sealBootstrap();
    }

    function test_constructorAllocatorIsApproved() public view {
        assertTrue(guard.allocators(allocator));
        assertTrue(guard.allocatorAddApproved(allocator));
    }

    function test_addWithoutConfirmRevertsAndDoesNotWrite() public {
        address who = makeAddr("new-allocator");
        vm.prank(timelock);
        guard.proposeAllocator(who);
        assertFalse(guard.allocators(who));
        (uint64 expiry, bool tlOk, bool gOk,) = guard.pendingAllocatorAdds(who);
        assertGt(expiry, 0);
        assertTrue(tlOk);
        assertFalse(gOk);

        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.TwoKeyRequired.selector);
        guard.setAllocator(who, true);
        assertFalse(guard.allocators(who));
    }

    function test_addWithWrongConfirmerReverts() public {
        address who = makeAddr("new-allocator");
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(stranger);
        vm.expectRevert(AllocatorGuard.NotGuardian.selector);
        guard.confirmAllocator(who);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.NotGuardian.selector);
        guard.confirmAllocator(who);
        assertFalse(guard.allocators(who));
    }

    function test_proposeThenConfirmAdds() public {
        address who = makeAddr("new-allocator");
        uint256 expiry = block.timestamp + BaseConstants.ALLOCATOR_ADD_TTL;
        vm.prank(timelock);
        vm.expectEmit(true, true, false, true);
        emit AllocatorAddProposed(who, timelock, expiry);
        guard.proposeAllocator(who);

        vm.prank(guardian);
        vm.expectEmit(true, true, false, true);
        emit AllocatorAddConfirmed(who, guardian);
        vm.expectEmit(true, false, false, true);
        emit AllocatorSet(who, true);
        guard.confirmAllocator(who);

        assertTrue(guard.allocators(who));
        assertTrue(guard.allocatorAddApproved(who));
        (uint64 pendingExpiry,,,) = guard.pendingAllocatorAdds(who);
        assertEq(pendingExpiry, 0);
    }

    function test_confirmThenProposeAdds() public {
        address who = makeAddr("guardian-first");
        vm.prank(address(module));
        guard.confirmAllocator(who);
        assertFalse(guard.allocators(who));
        vm.prank(timelock);
        guard.proposeAllocator(who);
        assertTrue(guard.allocators(who));
        assertTrue(guard.allocatorAddApproved(who));
    }

    function test_expiredPendingAddReverts() public {
        address who = makeAddr("expired");
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.warp(block.timestamp + BaseConstants.ALLOCATOR_ADD_TTL + 1);
        vm.prank(guardian);
        vm.expectRevert(AllocatorGuard.NoProposal.selector);
        guard.confirmAllocator(who);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.NoProposal.selector);
        guard.proposeAllocator(who);
        assertFalse(guard.allocators(who));
    }

    function test_confirmAtExactExpiryStillAdds() public {
        address who = makeAddr("boundary");
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.warp(block.timestamp + BaseConstants.ALLOCATOR_ADD_TTL);
        vm.prank(guardian);
        guard.confirmAllocator(who);
        assertTrue(guard.allocators(who));
    }

    function test_cancelledPendingAddReverts() public {
        address who = makeAddr("cancelled");
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(guardian);
        vm.expectEmit(true, true, false, true);
        emit AllocatorAddCancelled(who, guardian);
        guard.cancelAllocatorAdd(who);

        vm.prank(guardian);
        vm.expectRevert(AllocatorGuard.NoProposal.selector);
        guard.cancelAllocatorAdd(who);
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(timelock);
        guard.cancelAllocatorAdd(who);
        vm.prank(guardian);
        guard.confirmAllocator(who);
        assertFalse(guard.allocators(who));
        vm.prank(timelock);
        guard.proposeAllocator(who);
        assertTrue(guard.allocators(who));
    }

    function test_cancelledRoundCannotBeCompletedByTheOldConfirm() public {
        address who = makeAddr("old-confirm");
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(timelock);
        guard.cancelAllocatorAdd(who);
        vm.prank(guardian);
        guard.confirmAllocator(who);
        assertFalse(guard.allocators(who));
        vm.prank(guardian);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.confirmAllocator(who);
        assertFalse(guard.allocators(who));
    }

    function test_replayAfterAddOrCancelRevertsUntilANewRound() public {
        address who = makeAddr("replay");
        _add(who);
        vm.prank(timelock);
        guard.setAllocator(who, false);
        vm.prank(guardian);
        guard.confirmAllocator(who);
        // After remove the address is free, so confirm starts a new round.
        assertFalse(guard.allocators(who));
        (uint64 expiry,, bool gOk,) = guard.pendingAllocatorAdds(who);
        assertGt(expiry, 0);
        assertTrue(gOk);
        vm.prank(guardian);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.confirmAllocator(who);
    }

    function test_oneKeyRemoveByTimelockAndGuardian() public {
        address a = makeAddr("cut-a");
        address b = makeAddr("cut-b");
        _add(a);
        _add(b);

        vm.prank(timelock);
        vm.expectEmit(true, false, false, true);
        emit AllocatorSet(a, false);
        guard.setAllocator(a, false);
        assertFalse(guard.allocators(a));
        assertFalse(guard.allocatorAddApproved(a));

        vm.prank(guardian);
        guard.setAllocator(b, false);
        assertFalse(guard.allocators(b));

        _add(a);
        vm.prank(address(module));
        guard.setAllocator(a, false);
        assertFalse(guard.allocators(a));
    }

    function test_unauthorizedRemoveReverts() public {
        vm.prank(stranger);
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.setAllocator(allocator, false);
        assertTrue(guard.allocators(allocator));
    }

    function test_zeroDuplicateAndMissingRemove() public {
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.proposeAllocator(address(0));
        vm.prank(guardian);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.confirmAllocator(address(0));
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.cancelAllocatorAdd(address(0));
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setAllocator(address(0), false);

        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.proposeAllocator(allocator);
        vm.prank(guardian);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.confirmAllocator(allocator);

        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.setAllocator(makeAddr("nobody"), false);
    }

    function test_sameKeyCannotApproveTwice() public {
        address who = makeAddr("twice");
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(timelock);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.proposeAllocator(who);
        vm.prank(guardian);
        guard.confirmAllocator(who);
        vm.prank(guardian);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        guard.confirmAllocator(who);
    }

    function test_strangerCannotProposeOrCancel() public {
        address who = makeAddr("auth");
        vm.prank(stranger);
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.proposeAllocator(who);
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(stranger);
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.cancelAllocatorAdd(who);
    }

    function test_staleProposeDoesNotSurviveBootstrapAndGuardianRemove() public {
        TwoKeyVault v = new TwoKeyVault();
        AllocatorGuard g = new AllocatorGuard(address(v), address(module), timelock, allocator, strategy);
        address who = makeAddr("stale-propose");
        vm.prank(timelock);
        g.proposeAllocator(who);
        g.bootstrapAllocator(who);
        g.sealBootstrap();
        vm.prank(guardian);
        g.setAllocator(who, false);
        vm.prank(guardian);
        g.confirmAllocator(who);
        assertFalse(g.allocators(who));
        vm.prank(timelock);
        g.proposeAllocator(who);
        assertTrue(g.allocators(who));
    }

    function test_staleConfirmDoesNotSurviveTimelockRemove() public {
        TwoKeyVault v = new TwoKeyVault();
        AllocatorGuard g = new AllocatorGuard(address(v), address(module), timelock, allocator, strategy);
        address who = makeAddr("stale-confirm");
        vm.prank(guardian);
        g.confirmAllocator(who);
        uint256 beforeBootstrap = g.allocatorAddGeneration(who);
        g.bootstrapAllocator(who);
        // Bootstrap must drop the early guardian approval. Otherwise a later
        // removal that also skipped its clear would let TL72 finish the add.
        (uint64 pendingExpiry,, bool guardianApproved,) = g.pendingAllocatorAdds(who);
        assertEq(pendingExpiry, 0);
        assertFalse(guardianApproved);
        assertEq(g.allocatorAddGeneration(who), beforeBootstrap + 1);
        g.sealBootstrap();
        uint256 beforeRemove = g.allocatorAddGeneration(who);
        vm.prank(timelock);
        g.setAllocator(who, false);
        assertEq(g.allocatorAddGeneration(who), beforeRemove + 1);
        (uint64 removedExpiry, bool timelockApproved, bool guardianApprovedAfter,) = g.pendingAllocatorAdds(who);
        assertEq(removedExpiry, 0);
        assertFalse(timelockApproved);
        assertFalse(guardianApprovedAfter);
        vm.prank(timelock);
        g.proposeAllocator(who);
        assertFalse(g.allocators(who));
    }

    function test_generationBumpsOnCancelAndComplete() public {
        address who = makeAddr("generation");
        uint256 start = guard.allocatorAddGeneration(who);
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(guardian);
        guard.cancelAllocatorAdd(who);
        assertEq(guard.allocatorAddGeneration(who), start + 1);

        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(guardian);
        guard.confirmAllocator(who);
        assertEq(guard.allocatorAddGeneration(who), start + 2);
        assertTrue(guard.allocators(who));
    }

    function test_bootstrapAllocatorBeforeSeal() public {
        TwoKeyVault v = new TwoKeyVault();
        AllocatorGuard g = new AllocatorGuard(address(v), address(module), timelock, allocator, strategy);
        address extra = makeAddr("boot");
        vm.prank(stranger);
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        g.bootstrapAllocator(extra);
        g.bootstrapAllocator(extra);
        assertTrue(g.allocators(extra));
        assertTrue(g.allocatorAddApproved(extra));
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        g.bootstrapAllocator(extra);
        vm.expectRevert(AllocatorGuard.BadParams.selector);
        g.bootstrapAllocator(address(0));
        g.sealBootstrap();
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        g.bootstrapAllocator(makeAddr("late"));
    }

    function test_simForwarderRejectedOnProposeAndConfirm() public {
        CreSimThrowaway sim = new CreSimThrowaway(TestnetConstants.CRE_SIM_FORWARDER);
        vm.prank(timelock);
        vm.expectRevert(CreSimGuard.SimForwarder.selector);
        guard.proposeAllocator(address(sim));
        vm.prank(guardian);
        vm.expectRevert(CreSimGuard.SimForwarder.selector);
        guard.confirmAllocator(address(sim));
    }

    function test_shortGuardianReturnIsNotAGuardian() public {
        ShortGuardianStub stub = new ShortGuardianStub();
        AllocatorGuard g = new AllocatorGuard(address(vault), address(stub), timelock, allocator, strategy);
        vm.prank(guardian);
        vm.expectRevert(AllocatorGuard.NotGuardian.selector);
        g.confirmAllocator(makeAddr("x"));
        vm.prank(address(stub));
        g.confirmAllocator(makeAddr("x"));
    }

    function test_expiredCancelThenNewRound() public {
        address who = makeAddr("expire-cancel");
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.warp(block.timestamp + BaseConstants.ALLOCATOR_ADD_TTL + 1);
        vm.prank(timelock);
        guard.cancelAllocatorAdd(who);
        _add(who);
        assertTrue(guard.allocators(who));
    }

    function test_removeDoesNotNeedAPendingAdd() public {
        address who = makeAddr("pending-remove");
        _add(who);
        vm.prank(timelock);
        guard.setAllocator(who, false);
        assertFalse(guard.allocators(who));
        (uint64 expiry,,,) = guard.pendingAllocatorAdds(who);
        assertEq(expiry, 0);
    }

    function testFuzz_addRequiresBothKeys(address who, bool guardianFirst) public {
        vm.assume(who != address(0) && who != allocator);
        vm.assume(who.code.length == 0);
        if (guardianFirst) {
            vm.prank(guardian);
            guard.confirmAllocator(who);
            assertFalse(guard.allocators(who));
            vm.prank(timelock);
            guard.proposeAllocator(who);
        } else {
            vm.prank(timelock);
            guard.proposeAllocator(who);
            assertFalse(guard.allocators(who));
            vm.prank(guardian);
            guard.confirmAllocator(who);
        }
        assertTrue(guard.allocators(who));
        assertTrue(guard.allocatorAddApproved(who));
    }

    function testFuzz_expiredOrCancelledCannotAdd(address who, uint32 delay, bool cancelFirst) public {
        vm.assume(who != address(0) && who != allocator);
        vm.assume(who.code.length == 0);
        vm.prank(timelock);
        guard.proposeAllocator(who);
        if (cancelFirst) {
            vm.prank(guardian);
            guard.cancelAllocatorAdd(who);
            vm.prank(guardian);
            guard.confirmAllocator(who);
            assertFalse(guard.allocators(who));
        } else {
            uint256 wait = bound(delay, 1, 30 days);
            vm.warp(block.timestamp + BaseConstants.ALLOCATOR_ADD_TTL + wait);
            vm.prank(guardian);
            vm.expectRevert(AllocatorGuard.NoProposal.selector);
            guard.confirmAllocator(who);
            assertFalse(guard.allocators(who));
        }
    }

    function testFuzz_oneKeyRemove(address who, bool byGuardian) public {
        vm.assume(who != address(0) && who != allocator);
        vm.assume(who.code.length == 0);
        _add(who);
        if (byGuardian) vm.prank(guardian);
        else vm.prank(timelock);
        guard.setAllocator(who, false);
        assertFalse(guard.allocators(who));
        assertFalse(guard.allocatorAddApproved(who));
    }

    function testFuzz_unauthorizedCannotAddOrRemove(address caller) public {
        vm.assume(caller != timelock && caller != guardian && caller != address(module));
        address who = makeAddr("fuzz-target");
        vm.prank(caller);
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.proposeAllocator(who);
        vm.prank(caller);
        vm.expectRevert(AllocatorGuard.NotGuardian.selector);
        guard.confirmAllocator(who);
        vm.prank(caller);
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.setAllocator(allocator, false);
        vm.prank(caller);
        vm.expectRevert(AllocatorGuard.NotTimelock.selector);
        guard.cancelAllocatorAdd(who);
    }

    function _add(address who) internal {
        vm.prank(timelock);
        guard.proposeAllocator(who);
        vm.prank(guardian);
        guard.confirmAllocator(who);
    }
}

contract AllocatorTwoKeyHandler is Test {
    AllocatorGuard public immutable guard;
    address public immutable timelock;
    address public immutable guardian;
    address public immutable module;
    address public immutable seed;
    address[4] public actors;
    bool public ghostApproved;

    constructor(AllocatorGuard guard_, address timelock_, address guardian_, address module_, address seed_) {
        guard = guard_;
        timelock = timelock_;
        guardian = guardian_;
        module = module_;
        seed = seed_;
        actors[0] = seed_;
        actors[1] = address(0xA11CE);
        actors[2] = address(0xB0B);
        actors[3] = address(0xCA11);
        ghostApproved = true;
    }

    function propose(uint8 idx) external {
        address who = actors[idx % 4];
        vm.prank(timelock);
        try guard.proposeAllocator(who) {} catch {}
        _sync();
    }

    function confirm(uint8 idx, bool asModule) external {
        address who = actors[idx % 4];
        vm.prank(asModule ? module : guardian);
        try guard.confirmAllocator(who) {} catch {}
        _sync();
    }

    function cancel(uint8 idx, bool asGuardian) external {
        address who = actors[idx % 4];
        vm.prank(asGuardian ? guardian : timelock);
        try guard.cancelAllocatorAdd(who) {} catch {}
        _sync();
    }

    function remove(uint8 idx, uint8 key) external {
        address who = actors[idx % 4];
        address caller = key % 3 == 0 ? timelock : key % 3 == 1 ? guardian : address(0xBAD);
        vm.prank(caller);
        try guard.setAllocator(who, false) {} catch {}
        _sync();
    }

    function addOneKey(uint8 idx) external {
        address who = actors[idx % 4];
        vm.prank(timelock);
        try guard.setAllocator(who, true) {} catch {}
        _sync();
    }

    function warp(uint32 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 8 days));
        _sync();
    }

    function strangerPropose(uint8 idx) external {
        vm.prank(address(0xBAD));
        try guard.proposeAllocator(actors[idx % 4]) {} catch {}
        _sync();
    }

    function _sync() internal {
        ghostApproved = true;
        for (uint256 i = 0; i < 4; ++i) {
            if (guard.allocators(actors[i]) && !guard.allocatorAddApproved(actors[i])) ghostApproved = false;
        }
    }
}

contract AllocatorTwoKeyInvariantTest is StdInvariant, Test {
    TwoKeyVault internal vault;
    GuardianModuleStub internal module;
    AllocatorGuard internal guard;
    AllocatorTwoKeyHandler internal handler;
    address internal allocator = address(0xA11CE);
    address internal timelock = address(0x71);
    address internal guardian = address(0x6A);
    address internal strategy = address(0x57);

    function setUp() public {
        vm.warp(1_700_000_000);
        vault = new TwoKeyVault();
        module = new GuardianModuleStub(guardian);
        guard = new AllocatorGuard(address(vault), address(module), timelock, allocator, strategy);
        guard.sealBootstrap();
        handler = new AllocatorTwoKeyHandler(guard, timelock, guardian, address(module), allocator);
        targetContract(address(handler));
    }

    function invariant_noAllocatorWithoutBothKeys() public view {
        assertTrue(handler.ghostApproved());
        assertTrue(!guard.allocators(allocator) || guard.allocatorAddApproved(allocator));
        address[4] memory actors = [handler.actors(0), handler.actors(1), handler.actors(2), handler.actors(3)];
        for (uint256 i = 0; i < 4; ++i) {
            if (guard.allocators(actors[i])) {
                assertTrue(guard.allocatorAddApproved(actors[i]));
            }
        }
    }
}
