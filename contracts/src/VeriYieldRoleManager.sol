// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IYearnVault} from "./interfaces/IYearnVault.sol";
import {BaseConstants} from "./libraries/BaseConstants.sol";
import {ChainConfig} from "./libraries/ChainConfig.sol";
import {VaultRoles} from "./libraries/VaultRoles.sol";

/// @title VeriYieldRoleManager
/// @notice The vault's role manager. Owner is the immutable TL72. Forbidden
/// roles can never be granted. Emergency, debt, and reporting roles are pinned
/// to the module addresses fixed at construction. There is no ownership transfer
/// and no `transfer_role_manager` call.
contract VeriYieldRoleManager is ReentrancyGuard {
    address public immutable OWNER;
    address public immutable TIMELOCK_48;
    address public immutable DEPLOYER;
    address public immutable GUARDIAN_MODULE;
    address public immutable ALLOCATOR_GUARD;
    address public immutable REPORTER;
    address public immutable EXPECTED_ASSET;
    address public immutable EXPECTED_FACTORY;

    address public vault;
    bool public accepted;
    bool public launchRolesSet;
    bool public closed;

    event RoleGranted(address indexed account, uint256 bits);
    event RoleRemoved(address indexed account, uint256 bits);
    event VaultAccepted(address indexed vault);
    event ConfigurationClosed();

    error ForbiddenRole(uint256 bits);
    error NotOwner();
    error NotDeployer();
    error AlreadyClosed();
    error BadVault();

    constructor(
        address owner_,
        address timelock48_,
        address deployer_,
        address guardianModule_,
        address allocatorGuard_,
        address reporter_,
        address expectedAsset_,
        address expectedFactory_
    ) {
        if (
            owner_ == address(0) || timelock48_ == address(0) || deployer_ == address(0)
                || guardianModule_ == address(0) || allocatorGuard_ == address(0) || reporter_ == address(0)
        ) revert NotOwner();
        OWNER = owner_;
        TIMELOCK_48 = timelock48_;
        DEPLOYER = deployer_;
        GUARDIAN_MODULE = guardianModule_;
        ALLOCATOR_GUARD = allocatorGuard_;
        REPORTER = reporter_;
        ChainConfig.Config memory chain = ChainConfig.current();
        EXPECTED_ASSET = expectedAsset_ == address(0) ? chain.usdc : expectedAsset_;
        EXPECTED_FACTORY = expectedFactory_ == address(0) ? chain.vaultFactory : expectedFactory_;
    }

    modifier onlyOwner() {
        if (msg.sender != OWNER) revert NotOwner();
        _;
    }

    function commitVault(address vault_) external nonReentrant {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (closed || vault != address(0)) revert AlreadyClosed();
        if (vault_ == address(0)) revert BadVault();
        if (IYearnVault(vault_).FACTORY() != EXPECTED_FACTORY) revert BadVault();
        if (IYearnVault(vault_).asset() != EXPECTED_ASSET) revert BadVault();
        address current = IYearnVault(vault_).role_manager();
        address future = IYearnVault(vault_).future_role_manager();
        if (future != address(this) && current != DEPLOYER) revert BadVault();
        vault = vault_;
    }

    /// @notice Accept the vault role-manager handoff and write the launch roles.
    function acceptVaultRoleManager() external nonReentrant {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (closed || accepted || vault == address(0)) revert AlreadyClosed();
        accepted = true;
        IYearnVault(vault).accept_role_manager();
        emit VaultAccepted(vault);
    }

    /// @notice Writes the launch role holders exactly once, then the deployer seals.
    function grantLaunchRoles(address timelock48) external nonReentrant {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (!accepted || closed || launchRolesSet) revert AlreadyClosed();
        if (timelock48 != TIMELOCK_48) revert BadVault();
        launchRolesSet = true;
        _set(DEPLOYER, 0);
        _set(OWNER, VaultRoles.TL72_ROLES);
        _set(timelock48, VaultRoles.TL48_ROLES);
        _set(ALLOCATOR_GUARD, VaultRoles.ALLOCATOR_ROLES);
        _set(REPORTER, VaultRoles.REPORTER_ROLES);
        _set(GUARDIAN_MODULE, VaultRoles.GUARDIAN_ROLES);
    }

    function close() external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (!accepted || !launchRolesSet) revert AlreadyClosed();
        closed = true;
        emit ConfigurationClosed();
    }

    function setRole(address account, uint256 bits) external nonReentrant onlyOwner {
        _checkGrant(account, bits);
        if (account == GUARDIAN_MODULE && bits & VaultRoles.EMERGENCY_MANAGER == 0) {
            revert ForbiddenRole(VaultRoles.EMERGENCY_MANAGER);
        }
        IYearnVault(vault).set_role(account, bits);
        emit RoleGranted(account, bits);
    }

    function addRole(address account, uint256 bits) external nonReentrant onlyOwner {
        _checkGrant(account, bits);
        IYearnVault(vault).add_role(account, bits);
        emit RoleGranted(account, bits);
    }

    function removeRole(address account, uint256 bits) external nonReentrant onlyOwner {
        if (account == GUARDIAN_MODULE && bits & VaultRoles.EMERGENCY_MANAGER != 0) {
            revert ForbiddenRole(VaultRoles.EMERGENCY_MANAGER);
        }
        IYearnVault(vault).remove_role(account, bits);
        emit RoleRemoved(account, bits);
    }

    function setVaultName(string calldata newName) external nonReentrant onlyOwner {
        IYearnVault(vault).setName(newName);
    }

    function setVaultSymbol(string calldata newSymbol) external nonReentrant onlyOwner {
        IYearnVault(vault).setSymbol(newSymbol);
    }

    function _set(address account, uint256 bits) internal {
        if (account == address(0)) return;
        _checkGrant(account, bits);
        IYearnVault(vault).set_role(account, bits);
        emit RoleGranted(account, bits);
    }

    function _checkGrant(address account, uint256 bits) internal view {
        uint256 forbidden = bits & VaultRoles.FORBIDDEN;
        if (forbidden != 0) revert ForbiddenRole(forbidden);
        if (bits & VaultRoles.EMERGENCY_MANAGER != 0 && account != GUARDIAN_MODULE) {
            revert ForbiddenRole(VaultRoles.EMERGENCY_MANAGER);
        }
        if (bits & VaultRoles.DEBT_MANAGER != 0 && account != ALLOCATOR_GUARD && account != GUARDIAN_MODULE) {
            revert ForbiddenRole(VaultRoles.DEBT_MANAGER);
        }
        if (bits & VaultRoles.REPORTING_MANAGER != 0 && account != REPORTER) {
            revert ForbiddenRole(VaultRoles.REPORTING_MANAGER);
        }
        // Yearn buy_debt cannot be constrained. Never grant the bit.
        if (bits & VaultRoles.DEBT_PURCHASER != 0) revert ForbiddenRole(VaultRoles.DEBT_PURCHASER);
        // Timelocked powers stay on the timelock that is supposed to hold them.
        // Copying them onto an EOA would let that address act immediately.
        uint256 tl72Only = VaultRoles.ADD_STRATEGY_MANAGER | VaultRoles.REVOKE_STRATEGY_MANAGER
            | VaultRoles.FORCE_REVOKE_MANAGER | VaultRoles.MINIMUM_IDLE_MANAGER | VaultRoles.PROFIT_UNLOCK_MANAGER;
        if (bits & tl72Only != 0 && account != OWNER) revert ForbiddenRole(bits & tl72Only);
        if (bits & VaultRoles.MAX_DEBT_MANAGER != 0 && account != OWNER && account != GUARDIAN_MODULE) {
            revert ForbiddenRole(VaultRoles.MAX_DEBT_MANAGER);
        }
        if (bits & VaultRoles.DEPOSIT_LIMIT_MANAGER != 0 && account != TIMELOCK_48) {
            revert ForbiddenRole(VaultRoles.DEPOSIT_LIMIT_MANAGER);
        }
    }
}
