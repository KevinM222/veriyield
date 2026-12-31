// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @notice Safe Transaction Builder JSON and calldata for the mainnet launch
/// owner-signed steps: schedule and execute `unpauseDeposits`, then
/// `enableTwoKeyShutdown`. Does not sign and does not broadcast.
contract BuildMainnetLaunchSafe is Script {
    using stdJson for string;

    bytes32 public constant UNPAUSE_SALT = keccak256("veriyield.launch.unpause");

    function run() external {
        string memory phase = vm.envOr("VERIYIELD_LAUNCH_PHASE", string("schedule"));
        string memory candidate = vm.envOr("VERIYIELD_MANIFEST", string("./deployments/mainnet-launch.candidate.json"));
        _write(phase, candidate);
    }

    function _write(string memory phase, string memory candidate) internal {
        string memory json = vm.readFile(candidate);
        address timelock48 = json.readAddress(".timelock48");
        address hook = json.readAddress(".hook");
        address module = json.readAddress(".guardianModule");
        string memory out = string.concat("./deployments/launch-", phase, ".safe.candidate.json");
        if (keccak256(bytes(phase)) == keccak256("schedule")) {
            vm.writeFile(out, _one(timelock48, _scheduleUnpause(timelock48, hook)));
        } else if (keccak256(bytes(phase)) == keccak256("post-delay")) {
            vm.writeFile(
                out,
                _two(
                    timelock48,
                    _executeUnpause(timelock48, hook),
                    module,
                    abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ())
                )
            );
        } else {
            revert("phase");
        }
        console2.log("wrote", out);
    }

    function scheduleUnpauseCalldata(address timelock, address hook) external view returns (bytes memory) {
        return _scheduleUnpause(timelock, hook);
    }

    function executeUnpauseCalldata(address timelock, address hook) external pure returns (bytes memory) {
        return _executeUnpause(timelock, hook);
    }

    function enableTwoKeyCalldata() external pure returns (bytes memory) {
        return abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ());
    }

    function _scheduleUnpause(address timelock, address hook) internal view returns (bytes memory) {
        uint256 delay = TimelockController(payable(timelock)).getMinDelay();
        return abi.encodeCall(
            TimelockController.schedule,
            (hook, 0, abi.encodeCall(OracleDepositHook.unpauseDeposits, ()), bytes32(0), UNPAUSE_SALT, delay)
        );
    }

    function _executeUnpause(address, address hook) internal pure returns (bytes memory) {
        return abi.encodeCall(
            TimelockController.execute,
            (hook, 0, abi.encodeCall(OracleDepositHook.unpauseDeposits, ()), bytes32(0), UNPAUSE_SALT)
        );
    }

    function _one(address to, bytes memory data) internal view returns (string memory) {
        return string.concat(
            '{"version":"1.0","chainId":"',
            vm.toString(block.chainid),
            '","transactions":[',
            _tx(to, data),
            "]}"
        );
    }

    function _two(address timelock, bytes memory executeData, address module, bytes memory twoKey)
        internal
        view
        returns (string memory)
    {
        return string.concat(
            '{"version":"1.0","chainId":"',
            vm.toString(block.chainid),
            '","transactions":[',
            _tx(timelock, executeData),
            ",",
            _tx(module, twoKey),
            "]}"
        );
    }

    function _tx(address to, bytes memory data) internal pure returns (string memory) {
        return string.concat('{"to":"', vm.toString(to), '","value":"0","data":"', vm.toString(data), '"}');
    }
}
