// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";

/// @notice Handler that tries every fee path. Invariants check the cap, the
/// Safe recipient, and that a random caller cannot raise the fee.
contract FeeHandler is Test {
    StrategyManagerLock public immutable lock;
    IStrategyControl public immutable strategy;
    address public immutable safe;
    address public immutable guardianAddr;
    address public immutable stranger;
    uint256 public raisesByStranger;

    constructor(
        StrategyManagerLock lock_,
        IStrategyControl strategy_,
        address safe_,
        address guardian_,
        address stranger_
    ) {
        lock = lock_;
        strategy = strategy_;
        safe = safe_;
        guardianAddr = guardian_;
        stranger = stranger_;
    }

    function lower(uint16 fee) external {
        uint16 current = strategy.performanceFee();
        if (current == 0) return;
        fee = uint16(bound(fee, 0, current - 1));
        vm.prank(lock.OWNER());
        try lock.setPerformanceFee(fee) {} catch {}
    }

    function raise(uint16 fee) external {
        uint16 current = strategy.performanceFee();
        if (current >= BaseConstants.MAX_PERFORMANCE_FEE_BPS) return;
        fee = uint16(bound(fee, current + 1, BaseConstants.MAX_PERFORMANCE_FEE_BPS));
        vm.prank(lock.OWNER());
        try lock.proposePerformanceFee(fee) {} catch {}
        vm.prank(guardianAddr);
        try lock.confirmPerformanceFee(fee) {} catch {}
    }

    function zero() external {
        vm.prank(guardianAddr);
        try lock.zeroPerformanceFee() {} catch {}
    }

    function strangerRaise(uint16 fee) external {
        uint16 before = strategy.performanceFee();
        vm.prank(stranger);
        try lock.proposePerformanceFee(fee) {
            raisesByStranger += 1;
        } catch {}
        vm.prank(stranger);
        try lock.setPerformanceFee(fee) {
            raisesByStranger += 1;
        } catch {}
        if (strategy.performanceFee() > before) raisesByStranger += 1;
    }

    function changeRecipient() external {
        ThresholdSafe next = new ThresholdSafe(2);
        vm.prank(lock.OWNER());
        try lock.proposeFeeRecipient(address(next)) {} catch {}
        vm.prank(guardianAddr);
        try lock.confirmFeeRecipient(address(next)) {} catch {}
    }
}

contract FeeInvariantTest is SystemTest {
    FeeHandler internal handler;

    function setUp() public override {
        super.setUp();
        if (address(launch) == address(0)) return;
        handler = new FeeHandler(
            StrategyManagerLock(lockAddr), IStrategyControl(strategyAddr), owner, guardian, alice
        );
        targetContract(address(handler));
    }

    function invariant_feeNeverAboveCap() public view {
        if (address(launch) == address(0)) return;
        assertLe(IStrategyControl(strategyAddr).performanceFee(), BaseConstants.MAX_PERFORMANCE_FEE_BPS);
    }

    function invariant_recipientAlwaysSafe() public view {
        if (address(launch) == address(0)) return;
        StrategyManagerLock lock = StrategyManagerLock(lockAddr);
        address recipient = IStrategyControl(strategyAddr).performanceFeeRecipient();
        assertTrue(lock.isSafeRecipient(recipient));
        assertGe(_threshold(recipient), 2);
        assertGt(recipient.code.length, 0);
    }

    function invariant_accountantStaysZero() public view {
        if (address(launch) == address(0)) return;
        assertEq(vault().accountant(), address(0));
    }

    function invariant_strangerCannotRaise() public view {
        if (address(handler) == address(0)) return;
        assertEq(handler.raisesByStranger(), 0);
    }

    function _threshold(address account) internal view returns (uint256) {
        (bool ok, bytes memory data) = account.staticcall(abi.encodeWithSignature("getThreshold()"));
        if (!ok || data.length < 32) return 0;
        return abi.decode(data, (uint256));
    }
}
