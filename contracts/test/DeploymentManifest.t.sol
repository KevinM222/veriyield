// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";

/// @notice Every index row and every listed manifestPath carries coverage.
/// A missing listed file fails the test. Gitignored snapshots are not read.
contract DeploymentManifestTest is Test {
    using stdJson for string;

    function test_everyIndexManifestPathExistsAndHasCoverage() public view {
        string memory index = vm.readFile("./deployments/index.json");
        for (uint256 i; i < 14; ++i) {
            string memory prefix = string.concat(".chains[", vm.toString(i), "]");
            _assertCoverageAt(index, prefix, string.concat("index[", vm.toString(i), "]"));
            if (keccak256(bytes(index.readString(string.concat(prefix, ".type")))) == keccak256("evm")) {
                assertGt(index.readStringArray(string.concat(prefix, ".rpcUrls")).length, 0);
            }
            string memory manifestPath = index.readString(string.concat(prefix, ".manifestPath"));
            if (bytes(manifestPath).length == 0) continue;
            assertTrue(
                keccak256(bytes(manifestPath)) != keccak256("deployments/base-sepolia.v1.json"),
                "index must not point at the gitignored v1 snapshot"
            );
            string memory path = string.concat("./", manifestPath);
            string memory manifest = vm.readFile(path);
            _assertCoverage(manifest, path);
            assertEq(index.readString(string.concat(prefix, ".coverage.mode")), manifest.readString(".coverage.mode"), path);
            assertEq(index.readBool(string.concat(prefix, ".coverage.aave")), manifest.readBool(".coverage.aave"), path);
            assertEq(index.readBool(string.concat(prefix, ".coverage.uniswap")), manifest.readBool(".coverage.uniswap"), path);
            assertEq(index.readBool(string.concat(prefix, ".coverage.feeds")), manifest.readBool(".coverage.feeds"), path);
            assertEq(index.readBool(string.concat(prefix, ".coverage.yearn")), manifest.readBool(".coverage.yearn"), path);
        }
    }

    function test_committedCandidateManifestHasCoverage() public view {
        string memory path = "./deployments/base-sepolia.next.json";
        _assertCoverage(vm.readFile(path), path);
    }

    function test_requiredCoverageValues() public view {
        _assertNamed("./deployments/ethereum-sepolia.json", "partial", true, true, true, false);
        _assertNamed("./deployments/avalanche-fuji.json", "partial", true, false, true, false);
        _assertNamed("./deployments/polygon-amoy.json", "fork-only", false, false, true, false);
        _assertNamed("./deployments/optimism.json", "partial", true, true, true, false);
        _assertNamed("./deployments/polygon.json", "partial", true, true, true, false);

        string memory op = vm.readFile("./deployments/optimism.json");
        string memory poly = vm.readFile("./deployments/polygon.json");
        assertTrue(_contains(op.readString(".coverage.notes"), "published bytecode"));
        assertTrue(_contains(poly.readString(".coverage.notes"), "published bytecode"));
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
        assertTrue(_eq(mode, "live") || _eq(mode, "partial") || _eq(mode, "fork-only"), string.concat(label, " mode"));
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
