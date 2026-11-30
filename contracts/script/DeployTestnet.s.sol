// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {MainnetGuard} from "../src/launch/MainnetGuard.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetFactory, TestnetSystem} from "../src/testnet/TestnetSystem.sol";

/// @notice Base Sepolia deploy. Dry-run by default (`forge script` with no `--broadcast`).
/// A broadcast is refused on every chain except 84532, and refused on 8453 even if
/// VERIYIELD_ALLOW_MAINNET is set: the testnet profile cannot exist on mainnet.
/// The private key is read from PRIVATE_KEY only inside a broadcast and is never logged.
contract DeployTestnet is Script {
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error SeedMissing();

    function run() external returns (TestnetSystem system) {
        bool broadcast =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        if (!broadcast && block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        bool allowMainnet = vm.envOr("VERIYIELD_ALLOW_MAINNET", false);
        MainnetGuard.assertBroadcastAllowed(block.chainid, broadcast, allowMainnet);
        if (block.chainid == MainnetGuard.BASE_MAINNET) revert MainnetBlocked();
        if (broadcast && block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        if (!broadcast && block.chainid != TestnetConstants.CHAIN_ID && block.chainid != 31337) {
            revert WrongChain(block.chainid);
        }

        address ownerSafe = vm.envOr("VERIYIELD_OWNER", makeAddr("owner"));
        address guardian_ = vm.envOr("VERIYIELD_GUARDIAN", makeAddr("guardian"));
        address allocator_ = vm.envOr("VERIYIELD_ALLOCATOR", makeAddr("allocator"));
        uint256 seed = vm.envOr("VERIYIELD_SEED", TestnetConstants.SEED);

        address payer;
        if (broadcast) {
            payer = vm.addr(vm.envUint("PRIVATE_KEY"));
            if (IERC20(TestnetConstants.USDC).balanceOf(payer) < seed) revert SeedMissing();
            vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        } else {
            payer = makeAddr("sepolia-deployer");
            _mint(payer, seed);
            vm.startPrank(payer);
        }

        TestnetFactory factory = new TestnetFactory();
        IERC20(TestnetConstants.USDC).approve(address(factory), seed);
        system = factory.deploy(ownerSafe, guardian_, allocator_, seed);

        if (broadcast) vm.stopBroadcast();
        else vm.stopPrank();

        console2.log("vault", system.vault());
        console2.log("strategy", system.strategy());
        console2.log("hook", system.hook());
        console2.log("priceFeed", system.priceFeed());
        console2.log("sequencerBypass", system.sequencerBypass());
        console2.log("roleManager", system.roleManager());
        console2.log("guardianModule", system.guardianModule());
        console2.log("timelock48", system.timelock48());
        console2.log("timelock72", system.timelock72());
        console2.log("chain", block.chainid);
        vm.writeFile("./deployments/base-sepolia.json", new Manifest().write(block.chainid, broadcast, address(system)));
    }

    function _mint(address to, uint256 amount) internal {
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (ok) return;
        vm.prank(TestnetConstants.USDC_OWNER);
        (ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (!ok) revert SeedMissing();
    }
}

contract Manifest {
    using Strings for uint256;
    using Strings for address;

    function write(uint256 chainId, bool broadcast, address system_) external view returns (string memory) {
        return string.concat(_assets(chainId, broadcast, system_), _roles(system_));
    }

    function _assets(uint256 chainId, bool broadcast, address system_) internal view returns (string memory) {
        TestnetSystem system = TestnetSystem(system_);
        return string.concat(
            '{"kind":"base-sepolia-testnet","chainId":',
            chainId.toString(),
            ',"broadcast":',
            broadcast ? "true" : "false",
            ',"usdc":"',
            TestnetConstants.USDC.toHexString(),
            '","aavePool":"',
            TestnetConstants.AAVE_POOL.toHexString(),
            '","aUsdc":"',
            TestnetConstants.AUSDC.toHexString(),
            '","usdcUsdFeed":"',
            TestnetConstants.USDC_USD_FEED.toHexString(),
            '","vault":"',
            system.vault().toHexString(),
            '","strategy":"',
            system.strategy().toHexString(),
            '","hook":"',
            system.hook().toHexString()
        );
    }

    function _roles(address system_) internal view returns (string memory) {
        TestnetSystem system = TestnetSystem(system_);
        return string.concat(
            '","sequencerBypass":"',
            system.sequencerBypass().toHexString(),
            '","guardian":"',
            system.guardian().toHexString(),
            '","guardianModule":"',
            system.guardianModule().toHexString(),
            '","allocator":"',
            system.allocator().toHexString(),
            '","allocatorGuard":"',
            system.allocatorGuard().toHexString(),
            '","reporter":"',
            system.reporter().toHexString(),
            '","timelock48":"',
            system.timelock48().toHexString(),
            '","timelock72":"',
            system.timelock72().toHexString(),
            '","note":"simulation addresses, not a live broadcast"}'
        );
    }
}
