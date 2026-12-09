// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {SepoliaManifest} from "./SepoliaManifest.sol";

/// @notice Renders and diffs a Base Sepolia manifest. Each piece is its own
/// external call so the JSON assembly does not overflow the stack.
contract SepoliaManifestJson {
    using Strings for uint256;
    using Strings for address;
    using stdJson for string;

    function render(uint256 chainId, bool live, SepoliaManifest.System memory system) external view returns (string memory) {
        return string.concat(this.assets(chainId, live, system), this.roles(live, system));
    }

    /// @notice Same JSON as {render}, with the broadcast flag and the note chosen separately.
    /// A reviewed candidate can be `broadcast: true` without the live-file note.
    function renderNoted(uint256 chainId, bool broadcast, string memory note, SepoliaManifest.System memory system)
        external
        view
        returns (string memory)
    {
        return string.concat(this.assets(chainId, broadcast, system), this.rolesNoted(system, note));
    }

    function assets(uint256 chainId, bool live, SepoliaManifest.System memory system) external pure returns (string memory) {
        return string.concat(
            '{"kind":"base-sepolia-testnet","chainId":',
            chainId.toString(),
            live ? ',"broadcast":true' : ',"broadcast":false',
            ',"usdc":"',
            system.usdc.toHexString(),
            '","aavePool":"',
            system.aavePool.toHexString(),
            '","aUsdc":"',
            system.aUsdc.toHexString(),
            '","usdcUsdFeed":"',
            system.usdcUsdFeed.toHexString(),
            '","vault":"',
            system.vault.toHexString(),
            '","strategy":"',
            system.strategy.toHexString(),
            '","hook":"',
            system.hook.toHexString()
        );
    }

    function roles(bool live, SepoliaManifest.System memory system) external view returns (string memory) {
        string memory note = live
            ? "live Base Sepolia broadcast"
            : "candidate Base Sepolia manifest; not live until VERIYIELD_WRITE_MANIFEST replaces deployments/base-sepolia.json";
        return this.rolesNoted(system, note);
    }

    function rolesNoted(SepoliaManifest.System memory system, string memory note) external view returns (string memory) {
        return string.concat(this.roleActors(system), this.roleLocks(system), this.roleExtra(system), this.roleTail(system, note));
    }

    function roleActors(SepoliaManifest.System memory system) external pure returns (string memory) {
        return string.concat(
            '","sequencerBypass":"',
            system.sequencerBypass.toHexString(),
            '","guardian":"',
            system.guardian.toHexString(),
            '","guardianModule":"',
            system.guardianModule.toHexString(),
            '","allocator":"',
            system.allocator.toHexString(),
            '","allocatorGuard":"',
            system.allocatorGuard.toHexString()
        );
    }

    function roleLocks(SepoliaManifest.System memory system) external pure returns (string memory) {
        return string.concat(
            '","reporter":"',
            system.reporter.toHexString(),
            '","roleManager":"',
            system.roleManager.toHexString(),
            '","timelock48":"',
            system.timelock48.toHexString(),
            '","timelock72":"',
            system.timelock72.toHexString(),
            _optional("proposer2", system.proposer2),
            _optional("keeper", system.keeper)
        );
    }

    function roleExtra(SepoliaManifest.System memory system) external pure returns (string memory) {
        return string.concat(
            _optional("migrator", system.migrator), _optional("v1Vault", system.v1Vault), _optional("v1Keeper", system.v1Keeper)
        );
    }

    function roleTail(SepoliaManifest.System memory system, string memory note) external pure returns (string memory) {
        return string.concat(
            '","deployer":"',
            system.deployer.toHexString(),
            '","owner":"',
            system.owner.toHexString(),
            '","note":"',
            note,
            '"}'
        );
    }

    function diff(string memory before, string memory next) external view returns (string memory) {
        return string.concat(
            this.diffAssets(before, next), this.diffRoles(before, next), this.diffExtra(before, next), this.diffFlag(before, next)
        );
    }

    function diffAssets(string memory before, string memory next) external view returns (string memory) {
        return string.concat(
            this.line(before, next, "vault"),
            this.line(before, next, "strategy"),
            this.line(before, next, "hook"),
            this.line(before, next, "sequencerBypass"),
            this.line(before, next, "guardian"),
            this.line(before, next, "guardianModule")
        );
    }

    function diffRoles(string memory before, string memory next) external view returns (string memory) {
        string memory first = string.concat(
            this.line(before, next, "allocator"),
            this.line(before, next, "allocatorGuard"),
            this.line(before, next, "reporter"),
            this.line(before, next, "roleManager"),
            this.line(before, next, "timelock48")
        );
        string memory second = string.concat(
            this.line(before, next, "timelock72"),
            this.line(before, next, "proposer2"),
            this.line(before, next, "keeper"),
            this.line(before, next, "deployer"),
            this.line(before, next, "owner")
        );
        return string.concat(first, second);
    }

    function diffExtra(string memory before, string memory next) external view returns (string memory) {
        return string.concat(
            this.line(before, next, "migrator"), this.line(before, next, "v1Vault"), this.line(before, next, "v1Keeper")
        );
    }

    function diffFlag(string memory before, string memory next) external view returns (string memory) {
        bool left = before.readBoolOr(".broadcast", false);
        bool right = next.readBoolOr(".broadcast", false);
        if (left == right) return string.concat("broadcast unchanged ", left ? "true" : "false", "\n");
        return string.concat("broadcast ", left ? "true" : "false", " -> ", right ? "true" : "false", "\n");
    }

    function line(string memory before, string memory next, string memory key) external view returns (string memory) {
        string memory path = string.concat(".", key);
        address left = before.readAddressOr(path, address(0));
        address right = next.readAddressOr(path, address(0));
        if (left == right) return string.concat(key, " unchanged ", left.toHexString(), "\n");
        return string.concat(key, " ", left.toHexString(), " -> ", right.toHexString(), "\n");
    }

    function _optional(string memory key, address who) internal pure returns (string memory) {
        if (who == address(0)) return "";
        return string.concat('","', key, '":"', who.toHexString());
    }
}
