// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @notice Yearn VaultV3 role bits (VaultV3.vy flag enum). Values are confirmed
/// against the v3.1.1 source and checked on a Base fork in the tests.
library VaultRoles {
    uint256 internal constant ADD_STRATEGY_MANAGER = 1;
    uint256 internal constant REVOKE_STRATEGY_MANAGER = 2;
    uint256 internal constant FORCE_REVOKE_MANAGER = 4;
    uint256 internal constant ACCOUNTANT_MANAGER = 8;
    uint256 internal constant QUEUE_MANAGER = 16;
    uint256 internal constant REPORTING_MANAGER = 32;
    uint256 internal constant DEBT_MANAGER = 64;
    uint256 internal constant MAX_DEBT_MANAGER = 128;
    uint256 internal constant DEPOSIT_LIMIT_MANAGER = 256;
    uint256 internal constant WITHDRAW_LIMIT_MANAGER = 512;
    uint256 internal constant MINIMUM_IDLE_MANAGER = 1024;
    uint256 internal constant PROFIT_UNLOCK_MANAGER = 2048;
    uint256 internal constant DEBT_PURCHASER = 4096;
    uint256 internal constant EMERGENCY_MANAGER = 8192;

    uint256 internal constant FORBIDDEN = ACCOUNTANT_MANAGER | QUEUE_MANAGER | WITHDRAW_LIMIT_MANAGER;

    /// @dev Spec section 3.2 names these TL72 roles. Their OR is 7303.
    /// The printed sum 7431 is that mask minus MAX_DEBT (128) plus DEPOSIT_LIMIT (256).
    /// DEBT_PURCHASER stays in the named OR so the spec can be checked, but it is
    /// not granted: Yearn `buy_debt` pays `min(debt, convertToAssets)` and cannot
    /// be patched here. The role manager also rejects the bit for every holder.
    uint256 internal constant SPEC_NAMED_TL72 = ADD_STRATEGY_MANAGER | REVOKE_STRATEGY_MANAGER | FORCE_REVOKE_MANAGER
        | MAX_DEBT_MANAGER | MINIMUM_IDLE_MANAGER | PROFIT_UNLOCK_MANAGER | DEBT_PURCHASER;

    /// @dev What TL72 actually receives. 3207 = 7303 without DEBT_PURCHASER (4096).
    uint256 internal constant TL72_ROLES = ADD_STRATEGY_MANAGER | REVOKE_STRATEGY_MANAGER | FORCE_REVOKE_MANAGER
        | MAX_DEBT_MANAGER | MINIMUM_IDLE_MANAGER | PROFIT_UNLOCK_MANAGER;

    uint256 internal constant TL48_ROLES = DEPOSIT_LIMIT_MANAGER;

    uint256 internal constant GUARDIAN_ROLES = EMERGENCY_MANAGER | MAX_DEBT_MANAGER | DEBT_MANAGER;

    uint256 internal constant ALLOCATOR_ROLES = DEBT_MANAGER;

    uint256 internal constant REPORTER_ROLES = REPORTING_MANAGER;
}
