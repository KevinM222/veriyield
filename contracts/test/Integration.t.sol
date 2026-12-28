// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {console2} from "forge-std/console2.sol";
import {Vm} from "forge-std/Vm.sol";

import {SystemTest} from "./System.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {IYearnVault, IYearnVaultFactory} from "../src/interfaces/IYearnVault.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";
import {IAaveV3Pool} from "../src/interfaces/IAaveV3Pool.sol";
import {Reporter} from "../src/Reporter.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {VeriYieldAaveV3Lender} from "../src/VeriYieldAaveV3Lender.sol";
import {GuardianModule} from "../src/GuardianModule.sol";

contract IntegrationTest is SystemTest {
    uint256 internal constant DEPOSIT = 40_000e6 - BaseConstants.SEED;

    function test_depositWithdrawRedeemExplicitMaxLoss() public {
        unpause();
        uint256 shares = deposit(alice, DEPOSIT);
        assertGt(shares, 0);
        assertApproxEqAbs(vault().convertToAssets(shares), DEPOSIT, 2);

        uint256 gas0 = gasleft();
        vm.prank(alice);
        uint256 burned = vault().withdraw(1_000e6, alice, alice, 5);
        uint256 withdrawGas = gas0 - gasleft();
        assertGt(burned, 0);

        uint256 remaining = vault().balanceOf(alice);
        gas0 = gasleft();
        vm.prank(alice);
        uint256 assetsOut = vault().redeem(remaining, alice, alice, 5);
        uint256 redeemGas = gas0 - gasleft();
        assertLe(assetsOut, DEPOSIT - 1_000e6);
        assertApproxEqAbs(assetsOut, DEPOSIT - 1_000e6, 5);
        assertEq(vault().balanceOf(alice), 0);
        console2.log("withdraw gas", withdrawGas);
        console2.log("redeem gas", redeemGas);
    }

    function test_strategyRejectsNonVaultDeposits() public {
        VeriYieldAaveV3Lender lender = VeriYieldAaveV3Lender(strategyAddr);
        assertEq(lender.availableDepositLimit(alice), 0);
        assertGt(lender.availableDepositLimit(vaultAddr), 0);
        mintUsdc(alice, 1_000e6);
        vm.startPrank(alice);
        IERC20(BaseConstants.USDC).approve(strategyAddr, 1_000e6);
        vm.expectRevert(VeriYieldAaveV3Lender.OnlyVault.selector);
        lender.deposit(1_000e6, vaultAddr);
        vm.expectRevert(VeriYieldAaveV3Lender.OnlyVault.selector);
        lender.deposit(1_000e6, alice);
        vm.stopPrank();
    }

    function test_allocateToAaveAndReportProfit() public {
        unpause();
        uint256 gas0 = gasleft();
        deposit(alice, DEPOSIT);
        uint256 depositGas = gas0 - gasleft();

        uint256 idleBefore = vault().totalIdle();
        gas0 = gasleft();
        uint256 debt = allocate(10_000e6);
        uint256 allocateGas = gas0 - gasleft();
        assertEq(debt, 10_000e6);
        assertEq(vault().totalIdle(), idleBefore - 10_000e6);
        assertGe(vault().totalIdle(), BaseConstants.MIN_IDLE);
        assertTrue(vault().use_default_queue());
        assertGt(IERC20(BaseConstants.AUSDC).balanceOf(strategyAddr), 0);

        uint256 ppsBefore = vault().pricePerShare();
        vm.warp(block.timestamp + 30 days);
        gas0 = gasleft();
        vm.prank(makeAddr("anyone"));
        Reporter(reporterAddr).reportStrategy(strategyAddr);
        uint256 reportGas = gas0 - gasleft();
        uint256 ppsAfter = vault().pricePerShare();
        // Profit is locked for five days, so the spot price barely moves.
        assertApproxEqAbs(ppsAfter, ppsBefore, ppsBefore / 10_000 + 2);
        vm.warp(block.timestamp + 5 days);
        assertGt(vault().pricePerShare(), ppsBefore);
        console2.log("deposit gas", depositGas);
        console2.log("allocate gas", allocateGas);
        console2.log("report gas", reportGas);
    }

    function test_reporterIsRateLimitedAndPermissionless() public {
        unpause();
        deposit(alice, DEPOSIT);
        allocate(1_000e6);
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        Reporter(reporterAddr).reportStrategy(strategyAddr);
        vm.prank(stranger);
        vm.expectRevert();
        Reporter(reporterAddr).reportStrategy(strategyAddr);
        vm.warp(block.timestamp + 12 hours);
        vm.prank(alice);
        Reporter(reporterAddr).reportStrategy(strategyAddr);

        vm.prank(stranger);
        Reporter(reporterAddr).tend(strategyAddr);
    }

    function test_aTokenHaircutIsRealizedOnReport() public {
        unpause();
        deposit(alice, DEPOSIT);
        allocate(10_000e6);
        uint256 ppsBefore = vault().pricePerShare();

        uint256 aBal = IERC20(BaseConstants.AUSDC).balanceOf(strategyAddr);
        vm.prank(strategyAddr);
        IERC20(BaseConstants.AUSDC).transfer(makeAddr("haircut"), aBal / 2);

        // Live aToken losses stay inside the strategy until a report. The
        // vault's price does not move, and a withdraw larger than idle is
        // rejected instead of silently booking the hole.
        assertEq(vault().pricePerShare(), ppsBefore);
        vm.prank(alice);
        vm.expectRevert(bytes("insufficient assets in vault"));
        vault().withdraw(35_000e6, alice, alice, 5);

        vm.prank(alice);
        Reporter(reporterAddr).reportStrategy(strategyAddr);
        assertLt(vault().pricePerShare(), ppsBefore);
    }

    function test_explicitMaxLossRejectsStrategyShortfall() public {
        unpause();
        deposit(alice, DEPOSIT);

        LossyStrategy lossy = new LossyStrategy(IERC20(BaseConstants.USDC));
        pretendSafeOwner();
        vm.prank(owner);
        GuardianModule(gmAddr).enableTwoKeyShutdown();
        AllocatorGuard.Params memory loosened = AllocatorGuard.Params({
            strategy: address(lossy),
            approved: true,
            capAbs: 8_000e6,
            capBps: 8_000,
            epochMoveBps: BaseConstants.EPOCH_MOVE_BPS,
            cooldown: BaseConstants.COOLDOWN,
            minIdleBps: BaseConstants.MIN_IDLE_BPS
        });
        // Approving a new strategy is a loosening, so the guardian confirms that hash.
        vm.prank(guardian);
        GuardianModule(gmAddr)
            .confirmOperation(
                keccak256(
                    abi.encode(
                        loosened.strategy,
                        loosened.approved,
                        loosened.capAbs,
                        loosened.capBps,
                        loosened.epochMoveBps,
                        loosened.cooldown,
                        loosened.minIdleBps
                    )
                )
            );
        vm.prank(tl72);
        AllocatorGuard(guardAddr).setParams(loosened);
        vm.prank(tl72);
        vault().add_strategy(address(lossy), true);
        vm.prank(tl72);
        vault().update_max_debt_for_strategy(address(lossy), 8_000e6);
        vm.prank(allocator);
        AllocatorGuard(guardAddr).setTargetDebt(address(lossy), 8_000e6, BaseConstants.MAX_LOSS_BPS);

        // Idle cannot cover this. The lossy strategy returns 99%, about 16 bps
        // on the whole withdrawal, above the 5 bps limit and under the 100%
        // default on the 3-argument redeem.
        vm.prank(alice);
        vm.expectRevert(bytes("too much loss"));
        vault().withdraw(38_000e6, alice, alice, 5);

        uint256 shares = vault().balanceOf(alice) * 9 / 10;
        uint256 quoted = vault().convertToAssets(shares);
        vm.prank(alice);
        uint256 got = vault().redeem(shares, alice, alice);
        assertGt(got, 0);
        assertLt(got, quoted);
    }

    function test_liquidityCrunchServesIdleOnly() public {
        unpause();
        deposit(alice, DEPOSIT);
        allocate(10_000e6);
        uint256 idle = vault().totalIdle();

        vm.mockCall(
            BaseConstants.AAVE_POOL,
            abi.encodeWithSelector(IAaveV3Pool.getVirtualUnderlyingBalance.selector, BaseConstants.USDC),
            abi.encode(uint128(0))
        );
        vm.mockCall(
            BaseConstants.USDC,
            abi.encodeWithSelector(IERC20.balanceOf.selector, BaseConstants.AUSDC),
            abi.encode(uint256(0))
        );

        uint256 maxOut = vault().maxWithdraw(alice);
        assertGt(maxOut, 0);
        assertLe(maxOut, idle);
        assertLt(maxOut, DEPOSIT);

        vm.prank(alice);
        vault().withdraw(maxOut, alice, alice, 5);
        vm.prank(alice);
        vm.expectRevert();
        vault().withdraw(1_000e6, alice, alice, 5);
    }

    function test_donationDoesNotInflateImmediately() public {
        unpause();
        uint256 pps = vault().pricePerShare();
        mintUsdc(address(vault()), 20_000e6);
        assertEq(vault().pricePerShare(), pps);
        uint256 shares = deposit(alice, 1_000e6);
        assertApproxEqAbs(vault().convertToAssets(shares), 1_000e6, 2);

        vm.prank(alice);
        Reporter(reporterAddr).reportVaultIdle();
        assertApproxEqAbs(vault().pricePerShare(), pps, pps / 1_000 + 2);
        vm.warp(block.timestamp + 5 days);
        assertGt(vault().pricePerShare(), pps);
    }

    function test_factoryFeeSplitsTheLaunchPerformanceFee() public {
        IYearnVaultFactory factory = IYearnVaultFactory(BaseConstants.VAULT_FACTORY);
        address yearnRecipient = makeAddr("yearnFeeRecipient");
        vm.startPrank(BaseConstants.FACTORY_GOVERNANCE);
        factory.set_protocol_fee_recipient(yearnRecipient);
        factory.set_protocol_fee_bps(5_000);
        vm.stopPrank();

        unpause();
        deposit(alice, DEPOSIT);
        allocate(10_000e6);
        vm.warp(block.timestamp + 20 days);

        uint256 ownerBefore = IERC20(strategyAddr).balanceOf(owner);
        uint256 yearnBefore = IERC20(strategyAddr).balanceOf(yearnRecipient);

        vm.recordLogs();
        vm.prank(alice);
        Reporter(reporterAddr).reportStrategy(strategyAddr);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 reported = keccak256("Reported(uint256,uint256,uint256,uint256)");
        bool saw;
        uint256 protocolFees;
        uint256 performanceFees;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].topics[0] != reported) continue;
            (,, protocolFees, performanceFees) = abi.decode(logs[i].data, (uint256, uint256, uint256, uint256));
            saw = true;
        }
        assertTrue(saw, "strategy Reported event missing");
        assertEq(IStrategyControl(strategyAddr).performanceFee(), BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        assertEq(vault().accountant(), address(0));
        if (performanceFees > 0) {
            assertGt(protocolFees, 0);
            // Reported.performanceFees is the recipient share, after the protocol cut.
            assertApproxEqAbs(protocolFees, performanceFees, 2);
            assertGt(IERC20(strategyAddr).balanceOf(owner), ownerBefore);
            assertGt(IERC20(strategyAddr).balanceOf(yearnRecipient), yearnBefore);
        }
    }

    function test_revokeStrategyRemovesItFromTheQueue() public {
        unpause();
        deposit(alice, DEPOSIT);
        allocate(5_000e6);
        vm.warp(block.timestamp + 1 days);

        vm.prank(allocator);
        AllocatorGuard(guardAddr).setTargetDebt(strategyAddr, 0, BaseConstants.MAX_LOSS_BPS);
        assertEq(vault().strategies(strategyAddr).current_debt, 0);

        address[] memory before = vault().get_default_queue();
        assertEq(before.length, 1);
        assertEq(before[0], strategyAddr);

        vm.prank(tl72);
        vault().revoke_strategy(strategyAddr);

        address[] memory afterQueue = vault().get_default_queue();
        assertEq(afterQueue.length, 0);
        assertEq(vault().strategies(strategyAddr).activation, 0);
        assertTrue(vault().use_default_queue());

        uint256 maxOut = vault().maxWithdraw(alice);
        vm.prank(alice);
        vault().withdraw(maxOut, alice, alice, 5);
    }

    function test_forceRevokeWritesOffDebt() public {
        unpause();
        deposit(alice, DEPOSIT);
        allocate(5_000e6);
        uint256 pps = vault().pricePerShare();
        uint256 idle = vault().totalIdle();

        vm.prank(tl72);
        vault().force_revoke_strategy(strategyAddr);

        assertEq(vault().strategies(strategyAddr).current_debt, 0);
        assertEq(vault().get_default_queue().length, 0);
        assertLt(vault().pricePerShare(), pps);
        assertEq(vault().totalIdle(), idle);
        uint256 maxOut = vault().maxWithdraw(alice);
        vm.prank(alice);
        vault().withdraw(maxOut, alice, alice, 5);
    }
}

/// @dev Test double that reports a full value and then pays out 99%.
contract LossyStrategy {
    IERC20 public immutable asset;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;

    constructor(IERC20 asset_) {
        asset = asset_;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function deposit(uint256 assets, address receiver) external returns (uint256) {
        asset.transferFrom(msg.sender, address(this), assets);
        totalSupply += assets;
        balanceOf[receiver] += assets;
        return assets;
    }

    function previewWithdraw(uint256 assets) external pure returns (uint256) {
        return assets;
    }

    function convertToAssets(uint256 shares) external pure returns (uint256) {
        return shares;
    }

    function maxRedeem(address owner) external view returns (uint256) {
        return balanceOf[owner];
    }

    function redeem(uint256 shares, address receiver, address owner) external returns (uint256) {
        require(msg.sender == owner, "not owner");
        balanceOf[owner] -= shares;
        totalSupply -= shares;
        uint256 out = shares * 99 / 100;
        asset.transfer(receiver, out);
        return out;
    }
}
