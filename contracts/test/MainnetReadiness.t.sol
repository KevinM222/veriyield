// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {MainnetReadiness} from "../src/launch/MainnetReadiness.sol";

contract MainnetReadinessHarness {
    function capStatus(uint256 chainId, uint256 cap) external pure returns (MainnetReadiness.Status) {
        return MainnetReadiness.capStatus(chainId, cap);
    }

    function delayStatus(uint256 chainId, uint256 actual, uint256 minimum)
        external
        pure
        returns (MainnetReadiness.Status)
    {
        return MainnetReadiness.delayStatus(chainId, actual, minimum);
    }

    function failsProcess(uint256 chainId, MainnetReadiness.Status status) external pure returns (bool) {
        return MainnetReadiness.failsProcess(chainId, status);
    }
}

contract MainnetReadinessTest is Test {
    uint256 internal constant MAINNET = 8453;
    uint256 internal constant SEPOLIA = 84532;

    function test_depositCapConstants() public pure {
        assertEq(BaseConstants.DEPOSIT_CAP, 50_000e6);
        assertEq(TestnetConstants.DEPOSIT_CAP, 1_000_000e6);
        assertEq(MainnetReadiness.LAUNCH_CAP, BaseConstants.DEPOSIT_CAP);
        assertEq(MainnetReadiness.LAUNCH_CAP, 50_000e6);
        assertEq(MainnetReadiness.DELAY_48, 48 hours);
        assertEq(MainnetReadiness.DELAY_72, 72 hours);
        assertEq(MainnetReadiness.DELAY_48, 172_800);
        assertEq(MainnetReadiness.DELAY_72, 259_200);
        assertEq(MainnetReadiness.DELAY_48, BaseConstants.TIMELOCK_48_MIN_DELAY);
        assertEq(MainnetReadiness.DELAY_72, BaseConstants.TIMELOCK_72_MIN_DELAY);
    }

    function test_capAboveLaunchCap() public pure {
        uint256 testnetCap = TestnetConstants.DEPOSIT_CAP;
        assertTrue(testnetCap > MainnetReadiness.LAUNCH_CAP);
        assertEq(_u(MainnetReadiness.capStatus(MAINNET, testnetCap)), _fail());
        assertEq(_u(MainnetReadiness.capStatus(SEPOLIA, testnetCap)), _info());
        assertEq(_u(MainnetReadiness.capStatus(MAINNET, MainnetReadiness.LAUNCH_CAP + 1)), _fail());
        assertEq(_u(MainnetReadiness.capStatus(SEPOLIA, MainnetReadiness.LAUNCH_CAP + 1)), _info());
    }

    function test_capAtAndBelowLaunchCap() public pure {
        assertEq(_u(MainnetReadiness.capStatus(MAINNET, MainnetReadiness.LAUNCH_CAP)), _pass());
        assertEq(_u(MainnetReadiness.capStatus(SEPOLIA, MainnetReadiness.LAUNCH_CAP)), _pass());
        assertEq(_u(MainnetReadiness.capStatus(MAINNET, 0)), _pass());
        assertEq(_u(MainnetReadiness.capStatus(SEPOLIA, 1)), _pass());
    }

    function test_delayFloors() public pure {
        assertEq(_u(MainnetReadiness.delayStatus(MAINNET, 48 hours, MainnetReadiness.DELAY_48)), _pass());
        assertEq(_u(MainnetReadiness.delayStatus(MAINNET, 72 hours, MainnetReadiness.DELAY_72)), _pass());
        assertEq(_u(MainnetReadiness.delayStatus(MAINNET, 72 hours, MainnetReadiness.DELAY_48)), _pass());
        assertEq(_u(MainnetReadiness.delayStatus(MAINNET, 48 hours - 1, MainnetReadiness.DELAY_48)), _fail());
        assertEq(_u(MainnetReadiness.delayStatus(MAINNET, 48 hours, MainnetReadiness.DELAY_72)), _fail());
        assertEq(_u(MainnetReadiness.delayStatus(MAINNET, 60, MainnetReadiness.DELAY_48)), _fail());
        assertEq(_u(MainnetReadiness.delayStatus(MAINNET, 60, MainnetReadiness.DELAY_72)), _fail());
        assertEq(_u(MainnetReadiness.delayStatus(SEPOLIA, 60, MainnetReadiness.DELAY_48)), _info());
        assertEq(_u(MainnetReadiness.delayStatus(SEPOLIA, 60, MainnetReadiness.DELAY_72)), _info());
        assertEq(_u(MainnetReadiness.delayStatus(SEPOLIA, 48 hours, MainnetReadiness.DELAY_48)), _pass());
        assertEq(_u(MainnetReadiness.delayStatus(SEPOLIA, 72 hours, MainnetReadiness.DELAY_72)), _pass());
    }

    function test_ownerSafeCodeSize() public pure {
        assertEq(_u(MainnetReadiness.ownerSafeStatus(0)), _fail());
        assertEq(_u(MainnetReadiness.ownerSafeStatus(1)), _pass());
    }

    function test_adminHolders() public pure {
        address timelock = address(0x48);
        address[] memory only = new address[](1);
        only[0] = timelock;
        assertEq(_u(MainnetReadiness.adminStatus(timelock, only)), _pass());

        address[] memory empty = new address[](0);
        assertEq(_u(MainnetReadiness.adminStatus(timelock, empty)), _fail());

        address[] memory other = new address[](1);
        other[0] = address(0xBEEF);
        assertEq(_u(MainnetReadiness.adminStatus(timelock, other)), _fail());

        address[] memory two = new address[](2);
        two[0] = timelock;
        two[1] = address(0xBEEF);
        assertEq(_u(MainnetReadiness.adminStatus(timelock, two)), _fail());

        address[] memory zeroTl = new address[](1);
        zeroTl[0] = address(0);
        assertEq(_u(MainnetReadiness.adminStatus(address(0), zeroTl)), _fail());
    }

    function test_deployerRoles() public pure {
        assertEq(_u(MainnetReadiness.deployerRoleStatus(false, false, false, false)), _pass());
        assertEq(_u(MainnetReadiness.deployerRoleStatus(true, false, false, false)), _fail());
        assertEq(_u(MainnetReadiness.deployerRoleStatus(false, true, false, false)), _fail());
        assertEq(_u(MainnetReadiness.deployerRoleStatus(false, false, true, false)), _fail());
        assertEq(_u(MainnetReadiness.deployerRoleStatus(false, false, false, true)), _fail());
    }

    function test_infoDoesNotFailTheProcess() public pure {
        assertFalse(MainnetReadiness.failsProcess(SEPOLIA, MainnetReadiness.Status.Info));
        assertFalse(MainnetReadiness.failsProcess(MAINNET, MainnetReadiness.Status.Info));
        assertFalse(MainnetReadiness.failsProcess(SEPOLIA, MainnetReadiness.Status.Pass));
        assertFalse(MainnetReadiness.failsProcess(MAINNET, MainnetReadiness.Status.Pass));
        assertTrue(MainnetReadiness.failsProcess(MAINNET, MainnetReadiness.Status.Fail));
        assertTrue(MainnetReadiness.failsProcess(SEPOLIA, MainnetReadiness.Status.Fail));
    }

    function test_unknownChainReverts() public {
        MainnetReadinessHarness harness = new MainnetReadinessHarness();

        vm.expectRevert(abi.encodeWithSelector(MainnetReadiness.UnknownChain.selector, uint256(8454)));
        harness.capStatus(8454, 0);

        vm.expectRevert(abi.encodeWithSelector(MainnetReadiness.UnknownChain.selector, uint256(999)));
        harness.delayStatus(999, 60, MainnetReadiness.DELAY_48);

        vm.expectRevert(abi.encodeWithSelector(MainnetReadiness.UnknownChain.selector, uint256(8454)));
        harness.failsProcess(8454, MainnetReadiness.Status.Fail);

        // Ethereum mainnet is a known chain. A cap above the launch cap fails there.
        assertEq(uint256(MainnetReadiness.capStatus(1, MainnetReadiness.LAUNCH_CAP + 1)), uint256(MainnetReadiness.Status.Fail));
        // Local Anvil is accepted so unit tests can classify delays.
        assertEq(uint256(MainnetReadiness.delayStatus(31337, 60, MainnetReadiness.DELAY_48)), uint256(MainnetReadiness.Status.Info));
    }

    function test_scriptCarriesTheSameThresholds() public view {
        string memory script = vm.readFile("script/check-mainnet-readiness.sh");
        assertTrue(_contains(script, "LAUNCH_CAP=50000000000"), "launch cap");
        assertTrue(_contains(script, "DELAY_48=172800"), "48h");
        assertTrue(_contains(script, "DELAY_72=259200"), "72h");
        assertTrue(_contains(script, "BASE_SEPOLIA=84532"), "sepolia");
        assertTrue(_contains(script, "BASE_MAINNET=8453"), "mainnet");
    }

    function _contains(string memory haystack, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(haystack);
        bytes memory n = bytes(needle);
        if (n.length == 0 || h.length < n.length) return false;
        for (uint256 i = 0; i <= h.length - n.length; i++) {
            bool same = true;
            for (uint256 j = 0; j < n.length; j++) {
                if (h[i + j] != n[j]) {
                    same = false;
                    break;
                }
            }
            if (same) return true;
        }
        return false;
    }

    function _u(MainnetReadiness.Status status) private pure returns (uint256) {
        return uint256(status);
    }

    function _pass() private pure returns (uint256) {
        return uint256(MainnetReadiness.Status.Pass);
    }

    function _fail() private pure returns (uint256) {
        return uint256(MainnetReadiness.Status.Fail);
    }

    function _info() private pure returns (uint256) {
        return uint256(MainnetReadiness.Status.Info);
    }
}
