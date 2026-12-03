// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IFiatToken} from "../src/interfaces/IFiatToken.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";
import {MainnetGuard} from "../src/launch/MainnetGuard.sol";

/// @notice Fork-only deployment. `forge script --broadcast` reverts.
/// The constructor runs the post-deploy assertions and reverts if any fail.
contract DeployFork is Script {
    error BroadcastDisabled();

    function run() external returns (VeriYieldLaunch launch) {
        bool broadcast =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        // Named opt-in. This script never sets VERIYIELD_ALLOW_MAINNET, and it
        // still refuses every broadcast below, including when the flag is present.
        MainnetGuard.assertBroadcastAllowed(block.chainid, broadcast, vm.envOr("VERIYIELD_ALLOW_MAINNET", false));
        if (broadcast) revert BroadcastDisabled();
        string memory rpc = vm.envOr("BASE_RPC_URL", string("https://mainnet.base.org"));
        uint256 blockNumber = vm.envOr("FORK_BLOCK", uint256(0));
        if (blockNumber == 0) vm.createSelectFork(rpc);
        else vm.createSelectFork(rpc, blockNumber);
        vm.activeFork();
        if (block.chainid != BaseConstants.CHAIN_ID) revert BroadcastDisabled();

        address ownerSafe = vm.envOr("OWNER_SAFE", makeAddr("owner"));
        address guardian_ = vm.envOr("GUARDIAN", makeAddr("guardian"));
        address allocator_ = vm.envOr("ALLOCATOR", makeAddr("allocator"));

        // Script contracts are ephemeral, so the launch is created by a real
        // factory whose nonce we can predict. The seed USDC is minted to that
        // address before the constructor runs. Nothing is broadcast.
        LaunchFactory factory = new LaunchFactory();
        address predicted = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        _mint(predicted, BaseConstants.SEED);
        launch = factory.deploy(ownerSafe, guardian_, allocator_);

        console2.log("vault", launch.vault());
        console2.log("strategy", launch.strategy());
        console2.log("hook", launch.hook());
        console2.log("roleManager", launch.roleManager());
        console2.log("guardianModule", launch.guardianModule());
        console2.log("allocatorGuard", launch.allocatorGuard());
        console2.log("reporter", launch.reporter());
        console2.log("timelock48", launch.timelock48());
        console2.log("timelock72", launch.timelock72());
        console2.log("strategyLock", launch.strategyLock());
        console2.log("block", block.number);
        IERC20(BaseConstants.USDC).balanceOf(launch.vault());
    }

    function _mint(address to, uint256 amount) internal {
        IFiatToken usdc = IFiatToken(BaseConstants.USDC);
        address minter = usdc.masterMinter();
        vm.startPrank(minter);
        usdc.configureMinter(minter, type(uint256).max);
        usdc.mint(to, amount);
        vm.stopPrank();
    }
}

/// @dev Thin creator so the deploy script can predict the launch address.
contract LaunchFactory {
    function deploy(address ownerSafe, address guardian, address allocator) external returns (VeriYieldLaunch) {
        return new VeriYieldLaunch(ownerSafe, guardian, allocator);
    }
}
