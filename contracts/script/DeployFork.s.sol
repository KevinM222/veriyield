// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IFiatToken} from "../src/interfaces/IFiatToken.sol";
import {VeriYieldLaunch} from "../src/launch/VeriYieldLaunch.sol";
import {MainnetGuard} from "../src/launch/MainnetGuard.sol";
import {MainnetReadiness} from "../src/launch/MainnetReadiness.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {ThresholdSafe} from "../test/mocks/ThresholdSafe.sol";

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

        address ownerSafe = vm.envOr("OWNER_SAFE", address(0));
        if (ownerSafe == address(0)) {
            ownerSafe = address(new ThresholdSafe(2));
            console2.log("OWNER_SAFE unset; deployed ThresholdSafe", ownerSafe);
        }
        address guardian_ = vm.envOr("GUARDIAN", makeAddr("guardian"));
        address allocator_ = vm.envOr("ALLOCATOR", makeAddr("allocator"));

        // Script contracts are ephemeral, so the launch is created by a real
        // factory whose nonce we can predict. The seed USDC is minted to that
        // address before the constructor runs. Nothing is broadcast.
        LaunchFactory factory = new LaunchFactory();
        address predicted = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        _mint(predicted, BaseConstants.SEED);
        uint256 delay48 = vm.envOr("TIMELOCK_48_DELAY", BaseConstants.TIMELOCK_48_MIN_DELAY);
        uint256 delay72 = vm.envOr("TIMELOCK_72_DELAY", BaseConstants.TIMELOCK_72_MIN_DELAY);
        // Predeploy gate. Chain 8453 and the mainnet profile refuse a short delay.
        MainnetReadiness.requireProfileDelays(true, block.chainid, delay48, delay72);
        MainnetReadiness.requireYearnReady(ownerSafe);
        VeriYieldLaunch.Config memory config = VeriYieldLaunch.Config({
            ownerSafe: ownerSafe,
            guardian: guardian_,
            allocator: allocator_,
            performanceFeeBps: uint16(vm.envOr("PERFORMANCE_FEE_BPS", uint256(BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS))),
            minIdle: vm.envOr("MIN_IDLE", BaseConstants.MIN_IDLE),
            minIdleBps: vm.envOr("MIN_IDLE_BPS", BaseConstants.MIN_IDLE_BPS),
            timelock48Delay: delay48,
            timelock72Delay: delay72
        });
        launch = factory.deploy(config);
        if (TimelockController(payable(launch.timelock48())).getMinDelay() < BaseConstants.TIMELOCK_48_MIN_DELAY) {
            revert MainnetReadiness.ShortDelay(48, delay48, BaseConstants.TIMELOCK_48_MIN_DELAY);
        }
        if (TimelockController(payable(launch.timelock72())).getMinDelay() < BaseConstants.TIMELOCK_72_MIN_DELAY) {
            revert MainnetReadiness.ShortDelay(72, delay72, BaseConstants.TIMELOCK_72_MIN_DELAY);
        }
        console2.log("performanceFeeBps", launch.performanceFeeBps());
        console2.log("minIdle", launch.minIdle());
        console2.log("minIdleBps", launch.minIdleBps());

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
    function deploy(VeriYieldLaunch.Config memory config) external returns (VeriYieldLaunch) {
        return new VeriYieldLaunch(config);
    }
}
