// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {BaseConstants} from "../libraries/BaseConstants.sol";
import {TestnetConstants} from "../testnet/TestnetConstants.sol";
import {ChainConfig} from "../libraries/ChainConfig.sol";
import {YearnV311} from "./YearnV311.sol";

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
    uint256 internal constant DELAY_48 = BaseConstants.TIMELOCK_48_MIN_DELAY;
    uint256 internal constant DELAY_72 = BaseConstants.TIMELOCK_72_MIN_DELAY;

    error ShortDelay(uint256 timelockHours, uint256 actual, uint256 minimum);

    error UnknownChain(uint256 chainId);

    function requireKnownChain(uint256 chainId) internal pure {
        if (!ChainConfig.known(chainId) && chainId != ChainConfig.LOCAL_CHAIN_ID) revert UnknownChain(chainId);
    }

    /// @dev Above the launch cap fails mainnet. The same reading is info on testnet.
    function capStatus(uint256 chainId, uint256 cap) internal pure returns (Status) {
        requireKnownChain(chainId);
        if (cap <= LAUNCH_CAP) return Status.Pass;
        return ChainConfig.isMainnet(chainId) ? Status.Fail : Status.Info;
    }

    /// @dev `minimum` is 48 hours or 72 hours. Shorter fails mainnet and is info on testnet.
    function delayStatus(uint256 chainId, uint256 actual, uint256 minimum) internal pure returns (Status) {
        requireKnownChain(chainId);
        if (actual >= minimum) return Status.Pass;
        return ChainConfig.isMainnet(chainId) ? Status.Fail : Status.Info;
    }

    /// @notice Mainnet profile gate. Reverts when either delay is under its floor.
    /// The testnet profile does not call this. Chain 8453 also uses this gate, so a
    /// 60 second delay cannot pass as a mainnet launch.
    function requireMainnetDelays(uint256 delay48, uint256 delay72) internal pure {
        if (delay48 < DELAY_48) revert ShortDelay(48, delay48, DELAY_48);
        if (delay72 < DELAY_72) revert ShortDelay(72, delay72, DELAY_72);
    }

    /// @dev Profile-aware check. The mainnet profile and chain 8453 refuse a short
    /// delay. The testnet profile on any other chain may keep its short delay.
    function requireProfileDelays(bool mainnetProfile, uint256 chainId, uint256 delay48, uint256 delay72)
        internal
        pure
    {
        if (mainnetProfile || ChainConfig.isMainnet(chainId)) requireMainnetDelays(delay48, delay72);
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

    /// @notice Predeploy gate. On Optimism and Polygon the Yearn V3.1.1 runtime
    /// must match, governance must be `governanceSafe`, the protocol fee must
    /// be 0, and the fee recipient must be that Safe. Other chains return.
    function requireYearnReady(address governanceSafe) internal view {
        YearnV311.requireLaunchReady(governanceSafe);
    }
}
