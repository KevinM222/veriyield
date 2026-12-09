// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {TestnetConstants} from "./TestnetConstants.sol";
import {TestnetDeployment} from "./TestnetDeployer.sol";

/// @notice Addresses for `deployments/base-sepolia.json`. Rendering lives in {SepoliaManifestJson}.
library SepoliaManifest {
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
        address migrator;
        address v1Vault;
        address v1Keeper;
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
}
