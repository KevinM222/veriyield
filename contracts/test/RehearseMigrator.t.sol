// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {RehearseMigratorLocal} from "../script/RehearseMigratorLocal.s.sol";

/// @notice The rehearsal entrypoint reverts before any deploy on a non-local chain.
contract RehearseMigratorTest is Test {
    function test_refusesNonLocalChains() public {
        RehearseMigratorLocal script = new RehearseMigratorLocal();
        uint256[3] memory bad = [uint256(1), 8453, 84532];
        for (uint256 i = 0; i < bad.length; i++) {
            vm.chainId(bad[i]);
            vm.expectRevert(abi.encodeWithSelector(RehearseMigratorLocal.WrongChain.selector, bad[i]));
            script.run();
        }
    }
}
