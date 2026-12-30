// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ChainConfig} from "../libraries/ChainConfig.sol";

/// @notice Broadcast onto any of the six EVM mainnets requires the caller to
/// pass `allowMainnet`. Scripts read that from `VERIYIELD_ALLOW_MAINNET` and
/// this repository's deploy scripts never set it. A fork dry-run is not a
/// broadcast: `broadcast == false` is allowed on a mainnet chain id.
library MainnetGuard {
    error MainnetBlocked();

    uint256 internal constant BASE_MAINNET = 8453;

    function assertBroadcastAllowed(uint256 chainId, bool broadcast, bool allowMainnet) internal pure {
        if (broadcast && ChainConfig.isMainnet(chainId) && !allowMainnet) revert MainnetBlocked();
    }
}
