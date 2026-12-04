// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {TestnetConstants} from "./TestnetConstants.sol";
import {TestnetDeployment} from "./TestnetDeployer.sol";

/// @notice JSON for `deployments/base-sepolia.json`. Rendering does not write.
/// The live file is replaced only when a caller passes the overwrite flag.
library SepoliaManifest {
    using Strings for uint256;
    using Strings for address;

    struct System {
        address usdc;
        address aavePool;
        address aUsdc;
        address usdcUsdFeed;
        address vault;
        address strategy;
        address hook;
        address sequencerBypass;
        address guardian;
        address guardianModule;
        address allocator;
        address allocatorGuard;
        address reporter;
        address roleManager;
        address timelock48;
        address timelock72;
        address proposer2;
        address keeper;
        address deployer;
        address owner;
    }

    function livePath() internal pure returns (string memory) {
        return "./deployments/base-sepolia.json";
    }

    function candidatePath() internal pure returns (string memory) {
        return "./deployments/base-sepolia.next.json";
    }

    /// @dev Overwrite is explicit. The default path is the candidate file.
    function outputPath(bool overwrite) internal pure returns (string memory) {
        return overwrite ? livePath() : candidatePath();
    }

    function fromDeployment(TestnetDeployment memory d, address keeper) internal pure returns (System memory system) {
        system.usdc = TestnetConstants.USDC;
        system.aavePool = TestnetConstants.AAVE_POOL;
        system.aUsdc = TestnetConstants.AUSDC;
        system.usdcUsdFeed = TestnetConstants.USDC_USD_FEED;
        system.vault = d.vault;
        system.strategy = d.strategy;
        system.hook = d.hook;
        system.sequencerBypass = d.sequencerBypass;
        system.guardian = d.guardian;
        system.guardianModule = d.guardianModule;
        system.allocator = d.allocator;
        system.allocatorGuard = d.allocatorGuard;
        system.reporter = d.reporter;
        system.roleManager = d.roleManager;
        system.timelock48 = d.timelock48;
        system.timelock72 = d.timelock72;
        system.proposer2 = d.proposer2;
        system.keeper = keeper;
        system.deployer = d.deployer;
        system.owner = d.ownerSafe;
    }

    /// @param live True writes `"broadcast": true` and the live note.
    /// A candidate file stays `"broadcast": false` so it cannot be mistaken for the deployment the dashboard reads.
    function render(uint256 chainId, bool live, System memory system) internal pure returns (string memory) {
        return string.concat(_assets(chainId, live, system), _roles(live, system));
    }

    function _assets(uint256 chainId, bool live, System memory system) private pure returns (string memory) {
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

    function _roles(bool live, System memory system) private pure returns (string memory) {
        string memory note = live
            ? "live Base Sepolia broadcast"
            : "candidate Base Sepolia manifest; not live until VERIYIELD_WRITE_MANIFEST replaces deployments/base-sepolia.json";
        string memory actors = string.concat(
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
        string memory locks = string.concat(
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
        return string.concat(
            actors,
            locks,
            '","deployer":"',
            system.deployer.toHexString(),
            '","owner":"',
            system.owner.toHexString(),
            '","note":"',
            note,
            '"}'
        );
    }

    function _optional(string memory key, address who) private pure returns (string memory) {
        if (who == address(0)) return "";
        return string.concat('","', key, '":"', who.toHexString());
    }
}
