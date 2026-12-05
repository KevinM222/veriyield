// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";

import {TestnetMigrator} from "../src/testnet/TestnetMigrator.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {MockUSDC} from "../test/mocks/YearnMocks.sol";

/// @title RehearseMigratorLocal
/// @notice Deploys {MockUSDC}, two {TestnetVault}s, and {TestnetMigrator} on a
/// local chain and migrates three Anvil accounts. This is not a testnet or
/// mainnet deploy. `run` reverts unless the chain id is 31337.
///
/// The keys below are the published Anvil development keys. They are not a live
/// secret. This script does not read `VERIYIELD_TESTNET_PRIVATE_KEY` or `PRIVATE_KEY`.
contract RehearseMigratorLocal is Script {
    /// @dev Anvil account 0. Address 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266.
    uint256 internal constant DEPLOYER_KEY = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    /// @dev Anvil account 1. Address 0x70997970C51812dc3A010C7d01b50e0d17dc79C8.
    uint256 internal constant ALICE_KEY = 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d;
    /// @dev Anvil account 2. Address 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC.
    uint256 internal constant BOB_KEY = 0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a;
    /// @dev Anvil account 3. Address 0x90F79bf6EB2c4f870365E785982E1f101E93b906.
    uint256 internal constant CAROL_KEY = 0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6;

    address internal constant BURN = 0x000000000000000000000000000000000000dEaD;
    uint256 internal constant SEED = 10e6;

    error WrongChain(uint256 chainId);
    error MigratorNotEmpty(uint256 usdc, uint256 v1Shares, uint256 v2Shares);
    error UnexpectedBalance(address who, uint256 usdc, uint256 v1Shares, uint256 v2Shares);

    function run() external {
        if (block.chainid != 31337) revert WrongChain(block.chainid);

        address deployer = vm.addr(DEPLOYER_KEY);
        address alice = vm.addr(ALICE_KEY);
        address bob = vm.addr(BOB_KEY);
        address carol = vm.addr(CAROL_KEY);

        vm.startBroadcast(DEPLOYER_KEY);
        MockUSDC usdc = new MockUSDC();
        address factory = address(uint160(uint256(keccak256("veriyield.rehearsal.factory"))));
        TestnetVault v1 = new TestnetVault(address(usdc), deployer, factory);
        TestnetVault v2 = new TestnetVault(address(usdc), deployer, factory);
        TestnetMigrator migrator = new TestnetMigrator(address(v1), address(v2));

        usdc.mint(deployer, SEED * 2);
        usdc.approve(address(v1), SEED);
        v1.deposit(SEED, BURN);
        usdc.approve(address(v2), SEED);
        v2.deposit(SEED, BURN);

        usdc.mint(alice, 1_000e6);
        usdc.mint(bob, 250e6);
        usdc.mint(carol, 1);
        vm.stopBroadcast();

        _deposit(usdc, v1, ALICE_KEY, 1_000e6);
        _deposit(usdc, v1, BOB_KEY, 250e6);
        _deposit(usdc, v1, CAROL_KEY, 1);
        // Alice, then Bob, then Carol's 1 wei, then Alice's remainder.
        _migrate(v1, migrator, ALICE_KEY, 400e6, 100, 400e6);
        _migrate(v1, migrator, BOB_KEY, type(uint256).max, 0, 250e6);
        _migrate(v1, migrator, CAROL_KEY, type(uint256).max, 100, 1);
        _migrate(v1, migrator, ALICE_KEY, type(uint256).max, 0, 600e6);

        console2.log("chain", block.chainid);
        console2.log("mockUSDC", address(usdc));
        console2.log("v1", address(v1));
        console2.log("v2", address(v2));
        console2.log("migrator", address(migrator));
        _log("alice", usdc, v1, v2, alice);
        _log("bob", usdc, v1, v2, bob);
        _log("carol", usdc, v1, v2, carol);
        _log("migrator", usdc, v1, v2, address(migrator));

        _expect(usdc, v1, v2, alice, 0, 0, 1_000e6);
        _expect(usdc, v1, v2, bob, 0, 0, 250e6);
        _expect(usdc, v1, v2, carol, 0, 0, 1);
        uint256 leftUsdc = usdc.balanceOf(address(migrator));
        uint256 leftV1 = v1.balanceOf(address(migrator));
        uint256 leftV2 = v2.balanceOf(address(migrator));
        if (leftUsdc != 0 || leftV1 != 0 || leftV2 != 0) revert MigratorNotEmpty(leftUsdc, leftV1, leftV2);
        if (usdc.allowance(address(migrator), address(v2)) != 0) revert MigratorNotEmpty(1, 0, 0);
        console2.log("rehearsal ok");
    }

    function _deposit(MockUSDC usdc, TestnetVault v1, uint256 key, uint256 amount) internal {
        address user = vm.addr(key);
        vm.startBroadcast(key);
        usdc.approve(address(v1), amount);
        v1.deposit(amount, user);
        vm.stopBroadcast();
    }

    function _migrate(
        TestnetVault v1,
        TestnetMigrator migrator,
        uint256 key,
        uint256 shares,
        uint256 maxLoss,
        uint256 minSharesOut
    ) internal {
        address user = vm.addr(key);
        vm.startBroadcast(key);
        uint256 moving = shares == type(uint256).max ? v1.balanceOf(user) : shares;
        v1.approve(address(migrator), moving);
        migrator.migrate(shares, maxLoss, minSharesOut);
        vm.stopBroadcast();
    }

    function _log(string memory label, MockUSDC usdc, TestnetVault v1, TestnetVault v2, address who) internal view {
        console2.log(label);
        console2.log("  usdc", usdc.balanceOf(who));
        console2.log("  v1", v1.balanceOf(who));
        console2.log("  v2", v2.balanceOf(who));
    }

    function _expect(
        MockUSDC usdc,
        TestnetVault v1,
        TestnetVault v2,
        address who,
        uint256 usdcBal,
        uint256 v1Shares,
        uint256 v2Shares
    ) internal view {
        uint256 u = usdc.balanceOf(who);
        uint256 a = v1.balanceOf(who);
        uint256 b = v2.balanceOf(who);
        if (u != usdcBal || a != v1Shares || b != v2Shares) revert UnexpectedBalance(who, u, a, b);
    }
}
