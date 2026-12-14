// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {console2} from "forge-std/console2.sol";

import {VeriYieldCreReceiver} from "../src/VeriYieldCreReceiver.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {CreForwarderFixture, IFwd} from "./CreForwarderE2E.t.sol";

contract Burner {
    uint256 public trades;
    uint256[40] internal slots;

    function executeTrade(bytes32, address, address, uint256, uint256, uint24, uint256) external returns (uint256) {
        for (uint256 i; i < 14; ++i) {
            slots[i] = block.timestamp + i + 1;
        }
        trades++;
        return 1;
    }

    function flattenToUSDC(bytes32, address, uint256, uint24, uint256) external pure returns (uint256) {
        return 0;
    }
}

/// @notice The 382k-400k `report` stipend used to return success and drop the
/// trade. The receiver now reverts, so the forwarder can retry.
contract CreGasGrief is CreForwarderFixture {
    function test_gas_window_is_retryable() public {
        Burner b = new Burner();
        address[] memory fw = new address[](1);
        fw[0] = PROD;
        VeriYieldCreReceiver r = new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(b),
                guard: address(guard),
                guardianModule: address(module),
                timelock: makeAddr("tl2"),
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WF_ID,
                workflowName: "veriyield",
                workflowOwner: WF_OWNER
            }),
            fw
        );
        bytes memory ctx = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), bytes32(0));
        uint256 lost;
        uint256 reverted;
        uint256 ok;
        for (uint256 g = 360_000; g <= 420_000; g += 10_000) {
            uint256 snap = vm.snapshotState();
            bytes32 ex = keccak256(abi.encode("ex", g));
            bytes memory raw = _raw(ex, WF_ID, _name("veriyield"), WF_OWNER, 0x0001, _body(address(r), 1, 1, _trade(bytes32("a"))));
            try IFwd(PROD).report{gas: g}(address(r), raw, ctx, _sigs(raw, ctx)) {
                IFwd.TI memory ti = IFwd(PROD).getTransmissionInfo(address(r), ex, 0x0001);
                if (ti.success && r.lastNonce() == 0) lost++;
                else if (ti.success && b.trades() > 0) ok++;
                else reverted++;
            } catch {
                reverted++;
            }
            vm.revertToState(snap);
        }
        console2.log("ok", ok);
        console2.log("silent loss", lost);
        console2.log("failed/retriable", reverted);
        assertEq(lost, 0, "short stipend must not be marked success with nothing executed");
        assertGt(reverted, 0, "the grief window reverts");

        bytes32 exOk = keccak256("full");
        bytes memory rawOk =
            _raw(exOk, WF_ID, _name("veriyield"), WF_OWNER, 0x0002, _body(address(r), 1, 1, _trade(bytes32("a"))));
        IFwd(PROD).report(address(r), rawOk, ctx, _sigs(rawOk, ctx));
        assertEq(r.lastNonce(), 1);
        assertEq(b.trades(), 1);
        assertTrue(IFwd(PROD).getTransmissionInfo(address(r), exOk, 0x0002).success);
    }
}
