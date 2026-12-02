// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {MainnetGuard} from "../src/launch/MainnetGuard.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";

/// @notice Base Sepolia deploy. Dry-run by default (`forge script` with no `--broadcast`).
///
/// Each contract is created by the broadcasting EOA in its own transaction, then wired
/// with follow-up calls. A single factory cannot be used: its runtime embeds every
/// child creation code and is rejected on chain (EIP-170 24,576 / EIP-3860 49,152).
/// Foundry's own simulation does not enforce those limits.
///
/// Broadcast is refused on every chain except 84532, and refused on 8453 even when
/// VERIYIELD_ALLOW_MAINNET is set. The private key is read from
/// VERIYIELD_TESTNET_PRIVATE_KEY, or PRIVATE_KEY if that is unset, and only while
/// broadcasting. It is never logged. The manifest is written only on a real broadcast.
contract DeployTestnet is Script, TestnetDeployer {
    using Strings for uint256;
    using Strings for address;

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

        address ownerSafe = vm.envOr("VERIYIELD_OWNER", makeAddr("owner"));
        address guardian_ = vm.envOr("VERIYIELD_GUARDIAN", makeAddr("guardian"));
        address allocator_ = vm.envOr("VERIYIELD_ALLOCATOR", makeAddr("allocator"));
        uint256 seed = vm.envOr("VERIYIELD_SEED", TestnetConstants.SEED);

        address payer;
        if (broadcasting) {
            uint256 key = _broadcastKey();
            payer = vm.addr(key);
            if (IERC20(TestnetConstants.USDC).balanceOf(payer) < seed) revert SeedMissing();
            // One transaction per `new` and per wiring call. The signer is `payer`.
            vm.startBroadcast(key);
            system = _deploy(payer, ownerSafe, guardian_, allocator_, seed);
            vm.stopBroadcast();
        } else {
            // Dry-run does not call startBroadcast. Forge would replay those
            // transactions on a fresh fork, which cannot see the cheatcode mint,
            // and the seed deposit would fail. Nothing is sent.
            payer = makeAddr("sepolia-deployer");
            _mint(payer, seed);
            vm.startPrank(payer);
            system = _deploy(payer, ownerSafe, guardian_, allocator_, seed);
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
        console2.log("chain", block.chainid);

        if (broadcasting) {
            vm.writeFile("./deployments/base-sepolia.json", _manifest(block.chainid, system));
        }
    }

    /// @dev Named key wins when both are set. Absent name falls through to PRIVATE_KEY.
    function _broadcastKey() internal view returns (uint256 key) {
        try vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY") returns (uint256 named) {
            return named;
        } catch {}
        return vm.envUint("PRIVATE_KEY");
    }

    function _mint(address to, uint256 amount) internal {
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (ok) return;
        vm.prank(TestnetConstants.USDC_OWNER);
        (ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (!ok) revert SeedMissing();
    }

    function _manifest(uint256 chainId, TestnetDeployment memory system) internal pure returns (string memory) {
        return string.concat(_manifestAssets(chainId, system), _manifestRoles(system));
    }

    function _manifestAssets(uint256 chainId, TestnetDeployment memory system) internal pure returns (string memory) {
        return string.concat(
            '{"kind":"base-sepolia-testnet","chainId":',
            chainId.toString(),
            ',"broadcast":true',
            ',"usdc":"',
            TestnetConstants.USDC.toHexString(),
            '","aavePool":"',
            TestnetConstants.AAVE_POOL.toHexString(),
            '","aUsdc":"',
            TestnetConstants.AUSDC.toHexString(),
            '","usdcUsdFeed":"',
            TestnetConstants.USDC_USD_FEED.toHexString(),
            '","vault":"',
            system.vault.toHexString(),
            '","strategy":"',
            system.strategy.toHexString(),
            '","hook":"',
            system.hook.toHexString()
        );
    }

    function _manifestRoles(TestnetDeployment memory system) internal pure returns (string memory) {
        return string.concat(
            '","sequencerBypass":"',
            system.sequencerBypass.toHexString(),
            '","guardian":"',
            system.guardian.toHexString(),
            '","guardianModule":"',
            system.guardianModule.toHexString(),
            '","allocator":"',
            system.allocator.toHexString(),
            '","allocatorGuard":"',
            system.allocatorGuard.toHexString(),
            '","reporter":"',
            system.reporter.toHexString(),
            '","roleManager":"',
            system.roleManager.toHexString(),
            '","timelock48":"',
            system.timelock48.toHexString(),
            '","timelock72":"',
            system.timelock72.toHexString(),
            '","note":"live Base Sepolia broadcast"}'
        );
    }
}
