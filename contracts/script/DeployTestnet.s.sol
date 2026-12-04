// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {MainnetGuard} from "../src/launch/MainnetGuard.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {SepoliaManifest} from "../src/testnet/SepoliaManifest.sol";
import {SepoliaManifestJson} from "../src/testnet/SepoliaManifestJson.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";

/// @notice Base Sepolia deploy. Dry-run by default (`forge script` with no `--broadcast`).
///
/// Each contract is created by the broadcasting EOA in its own transaction, then wired
/// with follow-up calls. A single factory cannot be used: its runtime embeds every
/// child creation code and is rejected on chain (EIP-170 24,576 / EIP-3860 49,152).
/// Foundry's own simulation does not enforce those limits.
///
/// Broadcast is refused on every chain except 84532, and refused on 8453 even when
/// VERIYIELD_ALLOW_MAINNET is set. A broadcast also reverts unless
/// VERIYIELD_OWNER, VERIYIELD_GUARDIAN, VERIYIELD_ALLOCATOR, and
/// VERIYIELD_PROPOSER2 are set, non-zero, and different from each other and from
/// the broadcasting deployer. The second address is a proposer and executor on
/// both timelocks. It is not an admin. Dry-runs and tests still fall
/// back to labeled addresses. The private key is read from
/// VERIYIELD_TESTNET_PRIVATE_KEY only while broadcasting, and is never logged.
/// `PRIVATE_KEY` is not read. The live manifest is written only on a real
/// broadcast when VERIYIELD_WRITE_MANIFEST=true. A broadcast without that flag
/// leaves deployments/base-sepolia.json unchanged.
contract DeployTestnet is Script, TestnetDeployer {
    error ActorsRequired();
    error TestnetKeyRequired();

    function run() external returns (TestnetDeployment memory system) {
        bool broadcasting =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        // Hard stop before any fork switch. The allow-mainnet flag does not apply here.
        if (block.chainid == MainnetGuard.BASE_MAINNET) revert MainnetBlocked();
        if (!broadcasting && block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        bool allowMainnet = vm.envOr("VERIYIELD_ALLOW_MAINNET", false);
        MainnetGuard.assertBroadcastAllowed(block.chainid, broadcasting, allowMainnet);
        if (block.chainid == MainnetGuard.BASE_MAINNET) revert MainnetBlocked();
        if (broadcasting && block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        if (!broadcasting && block.chainid != TestnetConstants.CHAIN_ID && block.chainid != 31337) {
            revert WrongChain(block.chainid);
        }

        (address ownerSafe, address guardian_, address allocator_) = _actors(broadcasting);
        address proposer2 = _proposer(broadcasting);
        uint256 seed = vm.envOr("VERIYIELD_SEED", TestnetConstants.SEED);

        address payer;
        if (broadcasting) {
            uint256 key = _broadcastKey();
            payer = vm.addr(key);
            _checkBroadcastActors(payer, ownerSafe, guardian_, allocator_);
            _checkSecondProposer(payer, ownerSafe, guardian_, allocator_, proposer2);
            if (IERC20(TestnetConstants.USDC).balanceOf(payer) < seed) revert SeedMissing();
            // One transaction per `new` and per wiring call. The signer is `payer`.
            vm.startBroadcast(key);
            system = _deploy(payer, ownerSafe, guardian_, allocator_, seed, proposer2);
            vm.stopBroadcast();
        } else {
            // Dry-run does not call startBroadcast. Forge would replay those
            // transactions on a fresh fork, which cannot see the cheatcode mint,
            // and the seed deposit would fail. Nothing is sent.
            payer = makeAddr("sepolia-deployer");
            _mint(payer, seed);
            vm.startPrank(payer);
            system = _deploy(payer, ownerSafe, guardian_, allocator_, seed, proposer2);
            vm.stopPrank();
        }

        console2.log("deployer", payer);
        console2.log("vault", system.vault);
        console2.log("strategy", system.strategy);
        console2.log("hook", system.hook);
        console2.log("priceFeed", system.priceFeed);
        console2.log("sequencerBypass", system.sequencerBypass);
        console2.log("roleManager", system.roleManager);
        console2.log("guardianModule", system.guardianModule);
        console2.log("timelock48", system.timelock48);
        console2.log("timelock72", system.timelock72);
        console2.log("proposer2", system.proposer2);
        console2.log("chain", block.chainid);

        if (broadcasting && writesLiveManifest()) {
            _writeLiveManifest(block.chainid, system);
        } else if (broadcasting) {
            console2.log("manifest left unchanged");
        }
    }

    /// @notice Live manifest JSON for one deployment. Separate from {run} so the
    /// deployment struct does not overflow the stack there.
    function manifestFor(uint256 chainId, TestnetDeployment memory system) public returns (string memory) {
        return new SepoliaManifestJson().render(chainId, true, SepoliaManifest.fromDeployment(system, address(0)));
    }

    /// @dev Direct call. `this.manifestFor` would execute `address(this)` and
    /// forge 1.8 rejects that inside a script.
    function _writeLiveManifest(uint256 chainId, TestnetDeployment memory system) internal {
        vm.writeFile(SepoliaManifest.livePath(), manifestFor(chainId, system));
    }

    /// @notice Reverts unless `VERIYIELD_TESTNET_PRIVATE_KEY` is set. Does not
    /// return or log the key. `PRIVATE_KEY` is ignored.
    function requireBroadcastKey() external view {
        _broadcastKey();
    }

    /// @notice True only when a broadcast is allowed to replace the live manifest.
    function writesLiveManifest() public view returns (bool) {
        return vm.envOr("VERIYIELD_WRITE_MANIFEST", false);
    }

    /// @notice Dry-run deploy with explicit actors. Does not read env and does not write a manifest.
    /// The fork rehearsal uses this so a parallel test cannot change the actors mid-deploy.
    function dryRunFor(address ownerSafe, address guardian_, address allocator_, address proposer2)
        external
        returns (TestnetDeployment memory system)
    {
        if (block.chainid == MainnetGuard.BASE_MAINNET) revert MainnetBlocked();
        uint256 seed = TestnetConstants.SEED;
        address payer = makeAddr("sepolia-deployer");
        _mint(payer, seed);
        vm.startPrank(payer);
        system = _deploy(payer, ownerSafe, guardian_, allocator_, seed, proposer2);
        vm.stopPrank();
    }

    /// @notice Actor resolution for tests. Broadcast requires the three env vars.
    /// A dry-run uses them when set and otherwise falls back to labeled addresses.
    function actorsFor(bool broadcasting_) external returns (address ownerSafe, address guardian_, address allocator_) {
        return _actors(broadcasting_);
    }

    /// @dev A real broadcast must not invent owner, guardian, or allocator.
    function _actors(bool broadcasting_)
        internal
        returns (address ownerSafe, address guardian_, address allocator_)
    {
        if (broadcasting_) {
            ownerSafe = _requiredActor("VERIYIELD_OWNER");
            guardian_ = _requiredActor("VERIYIELD_GUARDIAN");
            allocator_ = _requiredActor("VERIYIELD_ALLOCATOR");
        } else {
            ownerSafe = vm.envOr("VERIYIELD_OWNER", makeAddr("owner"));
            guardian_ = vm.envOr("VERIYIELD_GUARDIAN", makeAddr("guardian"));
            allocator_ = vm.envOr("VERIYIELD_ALLOCATOR", makeAddr("allocator"));
        }
    }

    /// @notice Second timelock proposer. Broadcast requires the env var.
    /// A dry-run uses it when set and otherwise falls back to a labeled address.
    function proposerFor(bool broadcasting_) external returns (address) {
        return _proposer(broadcasting_);
    }

    function _proposer(bool broadcasting_) internal returns (address proposer2) {
        if (broadcasting_) return _requiredActor("VERIYIELD_PROPOSER2");
        return vm.envOr("VERIYIELD_PROPOSER2", makeAddr("proposer2"));
    }

    function _requiredActor(string memory key) internal view returns (address who) {
        if (!vm.envExists(key)) revert ActorsRequired();
        try vm.envAddress(key) returns (address parsed) {
            who = parsed;
        } catch {
            revert ActorsRequired();
        }
        if (who == address(0)) revert ActorsRequired();
    }

    /// @notice Broadcast actors must be non-zero and distinct from the deployer.
    function checkBroadcastActors(address payer, address ownerSafe, address guardian_, address allocator_)
        external
        pure
    {
        _checkBroadcastActors(payer, ownerSafe, guardian_, allocator_);
    }

    function _checkBroadcastActors(address payer, address ownerSafe, address guardian_, address allocator_)
        internal
        pure
    {
        if (
            ownerSafe == address(0) || guardian_ == address(0) || allocator_ == address(0) || ownerSafe == payer
                || guardian_ == payer || allocator_ == payer
        ) revert ActorsRequired();
    }

    /// @notice The second proposer is distinct from the deployer and the other actors.
    function checkSecondProposer(
        address payer,
        address ownerSafe,
        address guardian_,
        address allocator_,
        address proposer2
    ) external pure {
        _checkSecondProposer(payer, ownerSafe, guardian_, allocator_, proposer2);
    }

    function _checkSecondProposer(
        address payer,
        address ownerSafe,
        address guardian_,
        address allocator_,
        address proposer2
    ) internal pure {
        if (
            proposer2 == address(0) || proposer2 == payer || proposer2 == ownerSafe || proposer2 == guardian_
                || proposer2 == allocator_
        ) revert ActorsRequired();
    }

    /// @dev Only `VERIYIELD_TESTNET_PRIVATE_KEY`. A generic `PRIVATE_KEY` is not a fallback.
    function _broadcastKey() internal view returns (uint256 key) {
        if (!vm.envExists("VERIYIELD_TESTNET_PRIVATE_KEY")) revert TestnetKeyRequired();
        try vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY") returns (uint256 named) {
            if (named == 0) revert TestnetKeyRequired();
            return named;
        } catch {
            revert TestnetKeyRequired();
        }
    }

    function _mint(address to, uint256 amount) internal {
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (ok) return;
        vm.prank(TestnetConstants.USDC_OWNER);
        (ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (!ok) revert SeedMissing();
    }
}
