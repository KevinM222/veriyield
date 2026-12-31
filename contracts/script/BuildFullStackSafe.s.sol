// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @notice Writes Safe Transaction Builder JSON and raw calldata for the
/// owner-signed full-stack phases. Does not broadcast and does not sign.
contract BuildFullStackSafe is Script {
    using stdJson for string;

    bytes32 public constant KEEPER_SALT = keccak256("veriyield.fullstack.keeper");

    function run() external {
        string memory phase = vm.envOr("VERIYIELD_FULL_STACK_PHASE", string("schedule"));
        string memory candidate = vm.envOr("VERIYIELD_MANIFEST", string("./deployments/base-sepolia.candidate.json"));
        _write(phase, candidate);
    }

    function _write(string memory phase, string memory candidate) internal {
        string memory json = vm.readFile(candidate);
        address timelock72 = json.readAddress(".timelock72");
        string memory out = string.concat("./deployments/fullstack-", phase, ".safe.candidate.json");
        if (keccak256(bytes(phase)) == keccak256("schedule")) {
            vm.writeFile(out, _scheduleBundle(json, timelock72));
        } else if (keccak256(bytes(phase)) == keccak256("post-delay")) {
            vm.writeFile(out, _postDelayBundle(json, timelock72));
        } else {
            revert("phase");
        }
        console2.log("owner", json.readAddress(".owner"));
        console2.log("wrote", out);
    }

    function _scheduleBundle(string memory json, address timelock72) internal view returns (string memory) {
        address guard = json.readAddress(".guard");
        address vault = json.readAddress(".vault");
        address keeper = json.readAddress(".keeper");
        address fee = json.readAddress(".fee");
        return _bundle(
            timelock72,
            _schedule(timelock72, guard, abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper)), KEEPER_SALT),
            _schedule(
                timelock72, vault, abi.encodeCall(TestnetVault.add_strategy, (fee, false)), keccak256("veriyield.fullstack.fee")
            ),
            _schedule(
                timelock72,
                vault,
                abi.encodeCall(TestnetVault.update_max_debt_for_strategy, (fee, BaseConstants.AAVE_CAP_ABS)),
                keccak256("veriyield.fullstack.fee-debt")
            )
        );
    }

    function _postDelayBundle(string memory json, address timelock72) internal view returns (string memory) {
        address guard = json.readAddress(".guard");
        address vault = json.readAddress(".vault");
        address keeper = json.readAddress(".keeper");
        address fee = json.readAddress(".fee");
        return _bundle4(
            timelock72,
            _execute(timelock72, guard, abi.encodeCall(AllocatorGuard.proposeAllocator, (keeper)), KEEPER_SALT),
            _execute(
                timelock72, vault, abi.encodeCall(TestnetVault.add_strategy, (fee, false)), keccak256("veriyield.fullstack.fee")
            ),
            _execute(
                timelock72,
                vault,
                abi.encodeCall(TestnetVault.update_max_debt_for_strategy, (fee, BaseConstants.AAVE_CAP_ABS)),
                keccak256("veriyield.fullstack.fee-debt")
            ),
            json.readAddress(".guardianModule"),
            enableTwoKeyCalldata()
        );
    }

    /// @notice Calldata the post-delay Safe bundle sends to `enableTwoKeyShutdown`.
    function enableTwoKeyCalldata() public pure returns (bytes memory) {
        return abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ());
    }

    function scheduleCalldata(address timelock, address target, bytes memory data, bytes32 salt)
        external
        view
        returns (bytes memory)
    {
        return _schedule(timelock, target, data, salt);
    }

    function executeCalldata(address timelock, address target, bytes memory data, bytes32 salt)
        external
        view
        returns (bytes memory)
    {
        return _execute(timelock, target, data, salt);
    }

    function _schedule(address timelock, address target, bytes memory data, bytes32 salt)
        internal
        view
        returns (bytes memory)
    {
        uint256 delay = TimelockController(payable(timelock)).getMinDelay();
        return abi.encodeCall(TimelockController.schedule, (target, 0, data, bytes32(0), salt, delay));
    }

    function _execute(address, address target, bytes memory data, bytes32 salt)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeCall(TimelockController.execute, (target, 0, data, bytes32(0), salt));
    }

    function _bundle(address timelock, bytes memory a, bytes memory b, bytes memory c)
        internal
        view
        returns (string memory)
    {
        return string.concat(
            '{"version":"1.0","chainId":"',
            vm.toString(block.chainid),
            '","transactions":[',
            _tx(timelock, a),
            ",",
            _tx(timelock, b),
            ",",
            _tx(timelock, c),
            "]}"
        );
    }

    function _bundle4(
        address timelock,
        bytes memory a,
        bytes memory b,
        bytes memory c,
        address module,
        bytes memory twoKey
    ) internal view returns (string memory) {
        return string.concat(
            '{"version":"1.0","chainId":"',
            vm.toString(block.chainid),
            '","transactions":[',
            _tx(timelock, a),
            ",",
            _tx(timelock, b),
            ",",
            _tx(timelock, c),
            ",",
            _tx(module, twoKey),
            "]}"
        );
    }

    function _tx(address to, bytes memory data) internal pure returns (string memory) {
        return string.concat('{"to":"', vm.toString(to), '","value":"0","data":"', vm.toString(data), '"}');
    }
}
