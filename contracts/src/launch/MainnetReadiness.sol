// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {BaseConstants} from "../libraries/BaseConstants.sol";
import {TestnetConstants} from "../testnet/TestnetConstants.sol";

/// @notice Pure classification of the mainnet-readiness gates.
/// `script/check-mainnet-readiness.sh` applies the same rules with cast.
/// A cap above {LAUNCH_CAP}, or a timelock delay under 48h / 72h, is {Status.Fail}
/// on Base mainnet and {Status.Info} on Base Sepolia. {Status.Info} does not fail
/// the process. An EOA owner, an extra admin, or a deployer who still holds a
/// timelock role is {Status.Fail} on both chains.
library MainnetReadiness {
    enum Status {
        Pass,
        Fail,
        Info
    }

    uint256 internal constant LAUNCH_CAP = BaseConstants.DEPOSIT_CAP;
    uint256 internal constant DELAY_48 = 48 hours;
    uint256 internal constant DELAY_72 = 72 hours;

    error UnknownChain(uint256 chainId);

    function requireKnownChain(uint256 chainId) internal pure {
        if (chainId != BaseConstants.CHAIN_ID && chainId != TestnetConstants.CHAIN_ID) revert UnknownChain(chainId);
    }

    /// @dev Above the launch cap fails mainnet. The same reading is info on testnet.
    function capStatus(uint256 chainId, uint256 cap) internal pure returns (Status) {
        requireKnownChain(chainId);
        if (cap <= LAUNCH_CAP) return Status.Pass;
        return chainId == BaseConstants.CHAIN_ID ? Status.Fail : Status.Info;
    }

    /// @dev `minimum` is 48 hours or 72 hours. Shorter fails mainnet and is info on testnet.
    function delayStatus(uint256 chainId, uint256 actual, uint256 minimum) internal pure returns (Status) {
        requireKnownChain(chainId);
        if (actual >= minimum) return Status.Pass;
        return chainId == BaseConstants.CHAIN_ID ? Status.Fail : Status.Info;
    }

    /// @dev A Safe or any other contract has code. An EOA does not.
    function ownerSafeStatus(uint256 codeSize) internal pure returns (Status) {
        return codeSize > 0 ? Status.Pass : Status.Fail;
    }

    /// @dev The only DEFAULT_ADMIN_ROLE holder on a timelock is that timelock.
    function adminStatus(address timelock, address[] memory holders) internal pure returns (Status) {
        if (timelock == address(0) || holders.length != 1 || holders[0] != timelock) return Status.Fail;
        return Status.Pass;
    }

    /// @dev The deployer holds none of admin, proposer, executor, or canceller.
    function deployerRoleStatus(bool admin, bool proposer, bool executor, bool canceller)
        internal
        pure
        returns (Status)
    {
        if (admin || proposer || executor || canceller) return Status.Fail;
        return Status.Pass;
    }

    /// @dev Info never fails the process. A fail does, on mainnet and on testnet.
    function failsProcess(uint256 chainId, Status status) internal pure returns (bool) {
        requireKnownChain(chainId);
        return status == Status.Fail;
    }
}
