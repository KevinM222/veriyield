// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @dev Base Sepolia block 72,539,000 (16 Dec 2026, 14:01 UTC). The v2 vault
/// `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` was still open here: `isShutdown`
/// was false and idle was 60 USDC. The shutdown landed later that morning
/// (first shut block 72,539,597, 14:03 UTC, 9:03 AM ET), with 45 USDC idle and
/// 15 USDC debt. Rehearsals that assume the pre-shutdown vault fork this block
/// instead of the live tip. Same pin style as `LIVE_FORK_BLOCK` in LiveSepolia.t.sol.
uint256 constant PRE_SHUTDOWN_FORK_BLOCK = 72_539_000;
