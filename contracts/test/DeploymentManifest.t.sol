// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";

/// @notice Every index row and every per-chain manifest carries a coverage object.
contract DeploymentManifestTest is Test {
    using stdJson for string;

    string[] internal _manifests;

    function setUp() public {
        _manifests.push("./deployments/ethereum.json");
        _manifests.push("./deployments/base.json");
        _manifests.push("./deployments/arbitrum.json");
        _manifests.push("./deployments/optimism.json");
        _manifests.push("./deployments/polygon.json");
        _manifests.push("./deployments/avalanche.json");
        _manifests.push("./deployments/base-sepolia.json");
        _manifests.push("./deployments/base-sepolia.v1.json");
        _manifests.push("./deployments/base-sepolia.v2.json");
        _manifests.push("./deployments/base-sepolia.next.json");
        _manifests.push("./deployments/arbitrum-sepolia.json");
        _manifests.push("./deployments/optimism-sepolia.json");
        _manifests.push("./deployments/ethereum-sepolia.json");
        _manifests.push("./deployments/avalanche-fuji.json");
        _manifests.push("./deployments/polygon-amoy.json");
    }

    function test_everyManifestHasCoverage() public view {
        for (uint256 i; i < _manifests.length; ++i) {
            _assertCoverage(vm.readFile(_manifests[i]), _manifests[i]);
        }
    }

    function test_everyIndexEntryHasCoverage() public view {
        string memory index = vm.readFile("./deployments/index.json");
        for (uint256 i; i < 14; ++i) {
            string memory prefix = string.concat(".chains[", vm.toString(i), "]");
            _assertCoverageAt(index, prefix, string.concat("index[", vm.toString(i), "]"));
            string memory manifestPath = index.readString(string.concat(prefix, ".manifestPath"));
            if (bytes(manifestPath).length == 0) continue;
            string memory manifest = vm.readFile(string.concat("./", manifestPath));
            assertEq(
                index.readString(string.concat(prefix, ".coverage.mode")),
                manifest.readString(".coverage.mode"),
                manifestPath
            );
            assertEq(index.readBool(string.concat(prefix, ".coverage.aave")), manifest.readBool(".coverage.aave"));
            assertEq(index.readBool(string.concat(prefix, ".coverage.uniswap")), manifest.readBool(".coverage.uniswap"));
            assertEq(index.readBool(string.concat(prefix, ".coverage.feeds")), manifest.readBool(".coverage.feeds"));
            assertEq(index.readBool(string.concat(prefix, ".coverage.yearn")), manifest.readBool(".coverage.yearn"));
        }
    }

    function test_requiredCoverageValues() public view {
        _assertNamed("./deployments/ethereum-sepolia.json", "partial", true, true, true, false);
        _assertNamed("./deployments/avalanche-fuji.json", "partial", true, false, true, false);
        _assertNamed("./deployments/polygon-amoy.json", "fork-only", false, false, true, false);
        _assertNamed("./deployments/optimism.json", "partial", true, true, true, false);
        _assertNamed("./deployments/polygon.json", "partial", true, true, true, false);

        string memory op = vm.readFile("./deployments/optimism.json");
        string memory poly = vm.readFile("./deployments/polygon.json");
        assertTrue(_contains(op.readString(".coverage.notes"), "pending Kevin"));
        assertTrue(_contains(poly.readString(".coverage.notes"), "pending Kevin"));
        assertTrue(_contains(vm.readFile("./deployments/ethereum-sepolia.json").readString(".coverage.notes"), "supply cap"));
        assertTrue(_contains(vm.readFile("./deployments/avalanche-fuji.json").readString(".coverage.notes"), "Uniswap"));
        assertTrue(_contains(vm.readFile("./deployments/polygon-amoy.json").readString(".coverage.notes"), "Aave"));
    }

    function _assertNamed(
        string memory path,
        string memory mode,
        bool aave,
        bool uniswap,
        bool feeds,
        bool yearn
    ) internal view {
        string memory json = vm.readFile(path);
        assertEq(json.readString(".coverage.mode"), mode, path);
        assertEq(json.readBool(".coverage.aave"), aave, path);
        assertEq(json.readBool(".coverage.uniswap"), uniswap, path);
        assertEq(json.readBool(".coverage.feeds"), feeds, path);
        assertEq(json.readBool(".coverage.yearn"), yearn, path);
    }

    function _assertCoverage(string memory json, string memory label) internal pure {
        _assertCoverageAt(json, "", label);
    }

    function _assertCoverageAt(string memory json, string memory prefix, string memory label) internal pure {
        string memory mode = json.readString(string.concat(prefix, ".coverage.mode"));
        assertTrue(
            _eq(mode, "live") || _eq(mode, "partial") || _eq(mode, "fork-only"),
            string.concat(label, " mode")
        );
        json.readBool(string.concat(prefix, ".coverage.aave"));
        json.readBool(string.concat(prefix, ".coverage.uniswap"));
        json.readBool(string.concat(prefix, ".coverage.feeds"));
        json.readBool(string.concat(prefix, ".coverage.yearn"));
        assertGt(bytes(json.readString(string.concat(prefix, ".coverage.notes"))).length, 0, label);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function _contains(string memory hay, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(hay);
        bytes memory n = bytes(needle);
        if (n.length == 0 || n.length > h.length) return false;
        for (uint256 i; i <= h.length - n.length; ++i) {
            bool matched = true;
            for (uint256 j; j < n.length; ++j) {
                if (h[i + j] != n[j]) {
                    matched = false;
                    break;
                }
            }
            if (matched) return true;
        }
        return false;
    }
}
