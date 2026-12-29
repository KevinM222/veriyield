// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {SafeThreshold} from "../src/libraries/SafeThreshold.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";

contract GasGriefThreshold {
    function getThreshold() external view returns (uint256) {
        uint256 x;
        while (gasleft() > 0) {
            x += 1;
        }
        return x;
    }
}

contract HugeReturnThreshold {
    fallback() external {
        assembly {
            mstore(0, 2)
            return(0, 100000)
        }
    }
}

contract SafeThresholdHarness {
    function read(address account) external view returns (bool ok, uint256 threshold) {
        return SafeThreshold.read(account);
    }
}

contract SafeThresholdTest is Test {
    SafeThresholdHarness internal harness;
    StrategyManagerLock internal lock;

    function setUp() public {
        harness = new SafeThresholdHarness();
        lock = new StrategyManagerLock(address(0x72), address(this), address(0x6D));
    }

    function test_thresholdTwoPassesAndThresholdOneFails() public {
        ThresholdSafe ok = new ThresholdSafe(2);
        ThresholdSafe weak = new ThresholdSafe(1);
        assertTrue(lock.isSafeRecipient(address(ok)));
        assertFalse(lock.isSafeRecipient(address(weak)));
    }

    function test_gasGriefingRecipientIsRejectedWithinTheGasCap() public {
        GasGriefThreshold grief = new GasGriefThreshold();
        uint256 before = gasleft();
        bool safe = lock.isSafeRecipient(address(grief));
        uint256 used = before - gasleft();
        assertFalse(safe);
        // The staticcall is capped at 50,000 gas. The surrounding checks are small.
        assertLt(used, 120_000);
    }

    function test_hugeReturndataCopiesOnlyTheThresholdWord() public {
        HugeReturnThreshold huge = new HugeReturnThreshold();
        uint256 before = gasleft();
        (bool ok, uint256 threshold) = harness.read(address(huge));
        uint256 used = before - gasleft();
        assertTrue(ok);
        assertEq(threshold, 2);
        assertTrue(lock.isSafeRecipient(address(huge)));
        // Copying 100,000 bytes would cost far more than this bound.
        assertLt(used, 200_000);
    }
}
