// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";

contract ZeroSetVault {
    address public immutable FACTORY;
    address public immutable asset;
    address public role_manager;
    address public future_role_manager;
    mapping(address => uint256) public roles;

    constructor(address factory_, address asset_, address manager_) {
        FACTORY = factory_;
        asset = asset_;
        role_manager = manager_;
    }

    function setFuture(address next) external {
        future_role_manager = next;
    }

    function accept_role_manager() external {
        role_manager = msg.sender;
        future_role_manager = address(0);
    }

    function set_role(address account, uint256 bits) external {
        roles[account] = bits;
    }
}

/// @dev `_set` is internal. The harness exposes it so the zero-address return can be tested.
contract RoleManagerSetHarness is VeriYieldRoleManager {
    constructor(
        address owner_,
        address timelock48_,
        address deployer_,
        address guardianModule_,
        address allocatorGuard_,
        address reporter_,
        address expectedAsset_,
        address expectedFactory_
    )
        VeriYieldRoleManager(
            owner_, timelock48_, deployer_, guardianModule_, allocatorGuard_, reporter_, expectedAsset_, expectedFactory_
        )
    {}

    function exposedSet(address account, uint256 bits) external {
        _set(account, bits);
    }
}

contract RoleManagerZeroSetTest is Test {
    address internal owner = makeAddr("tl72");
    address internal tl48 = makeAddr("tl48");
    address internal module = makeAddr("module");
    address internal alloc = makeAddr("alloc");
    address internal reporter = makeAddr("reporter");
    address internal factory = makeAddr("factory");
    address internal asset = makeAddr("asset");
    RoleManagerSetHarness internal rm;
    ZeroSetVault internal vault;

    function setUp() public {
        rm = new RoleManagerSetHarness(owner, tl48, address(this), module, alloc, reporter, asset, factory);
        vault = new ZeroSetVault(factory, asset, address(this));
        vault.setFuture(address(rm));
        rm.commitVault(address(vault));
        rm.acceptVaultRoleManager();
        assertEq(vault.role_manager(), address(rm));
    }

    function test_setZeroAddressLeavesVaultRolesUnchanged() public {
        vault.set_role(owner, VaultRoles.TL72_ROLES);
        assertEq(vault.roles(owner), VaultRoles.TL72_ROLES);
        assertEq(vault.roles(address(0)), 0);

        rm.exposedSet(address(0), VaultRoles.TL72_ROLES);

        assertEq(vault.roles(address(0)), 0);
        assertEq(vault.roles(owner), VaultRoles.TL72_ROLES);
        assertEq(rm.vault(), address(vault));
        assertTrue(rm.accepted());
    }

    function test_setNonZeroAddressWritesTheVaultRole() public {
        assertEq(vault.roles(owner), 0);
        rm.exposedSet(owner, VaultRoles.TL72_ROLES);
        assertEq(vault.roles(owner), VaultRoles.TL72_ROLES);
        assertEq(vault.roles(address(0)), 0);
    }
}
