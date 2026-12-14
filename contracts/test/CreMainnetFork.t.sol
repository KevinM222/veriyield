// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";
import {VeriYieldBoundedTradingStrategy} from "../src/VeriYieldBoundedTradingStrategy.sol";
import {VeriYieldCreReceiver} from "../src/VeriYieldCreReceiver.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

/// @notice Forwarder to receiver to a real Base mainnet USDC/WETH swap, then flatten.
/// The Sepolia forwarder address is allow-listed and pranked. It has no code on mainnet.
contract CreMainnetForkTest is BaseMainnetFork {
    bytes32 internal constant WORKFLOW_ID = keccak256("veriyield.cre.mainnet-fork");

    function test_forwarderReportTradesAndFlattensOnMainnet() public {
        if (!_selectBaseMainnet(BASE_MAINNET_PIN)) {
            vm.skip(true);
            return;
        }
        assertEq(block.chainid, BaseConstants.CHAIN_ID);

        address forwarder = TestnetConstants.CRE_FORWARDER;
        address owner = makeAddr("cre-owner");
        uint256 nonce = vm.getNonce(address(this));
        address predicted = vm.computeCreateAddress(address(this), nonce + 1);
        VeriYieldBoundedTradingStrategy book = new VeriYieldBoundedTradingStrategy(_init(predicted), _limits());
        address[] memory forwarders = new address[](1);
        forwarders[0] = forwarder;
        VeriYieldCreReceiver receiver = new VeriYieldCreReceiver(
            VeriYieldCreReceiver.Init({
                strategy: address(book),
                guard: address(this),
                guardianModule: address(this),
                timelock: address(this),
                chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                workflowId: WORKFLOW_ID,
                workflowName: "veriyield",
                workflowOwner: owner,
                wired: true
            }),
            forwarders
        );
        assertEq(address(receiver), predicted);
        assertTrue(book.isTrader(address(receiver)));

        uint256 depositAmount = 1_000e6;
        deal(BaseConstants.USDC, address(this), depositAmount);
        IERC20(BaseConstants.USDC).approve(address(book), depositAmount);
        book.deposit(depositAmount, address(this));

        bytes memory meta = abi.encodePacked(
            WORKFLOW_ID, receiver.encodeWorkflowName("veriyield"), owner, bytes2(uint16(1))
        );
        assertEq(meta.length, 64);
        vm.prank(forwarder);
        receiver.onReport(meta, _report(receiver, 1, 1, _trade()));
        assertGt(IERC20(BaseConstants.WETH).balanceOf(address(book)), 0);
        assertEq(IERC20(BaseConstants.USDC).allowance(address(book), BaseConstants.SWAP_ROUTER_02), 0);
        assertEq(address(receiver).balance, 0);
        assertEq(receiver.lastNonce(), 1);

        vm.prank(forwarder);
        receiver.onReport(meta, _report(receiver, 2, 2, _flatten()));
        assertEq(IERC20(BaseConstants.WETH).balanceOf(address(book)), 0);
        assertGt(IERC20(BaseConstants.USDC).balanceOf(address(book)), 900e6);
        assertEq(receiver.lastNonce(), 2);
    }

    function test_baseSepoliaForwardersHaveCode() public {
        if (!_selectBaseSepolia()) {
            vm.skip(true);
            return;
        }
        assertEq(block.chainid, TestnetConstants.CHAIN_ID);
        assertGt(TestnetConstants.CRE_FORWARDER.code.length, 0);
        assertGt(TestnetConstants.CRE_SIM_FORWARDER.code.length, 0);
    }

    function _report(VeriYieldCreReceiver receiver, uint8 action, uint64 nonce_, bytes memory payload)
        internal
        view
        returns (bytes memory)
    {
        return abi.encode(
            action,
            nonce_,
            uint64(block.timestamp + 1 hours),
            TestnetConstants.CRE_CHAIN_SELECTOR,
            address(receiver),
            payload
        );
    }

    function _trade() internal view returns (bytes memory) {
        return abi.encode(
            keccak256("cre-trade"),
            BaseConstants.USDC,
            BaseConstants.WETH,
            uint256(100e6),
            uint256(0),
            uint24(500),
            block.timestamp + 1 hours
        );
    }

    function _flatten() internal view returns (bytes memory) {
        return abi.encode(
            keccak256("cre-flat"), BaseConstants.WETH, uint256(0), uint24(500), block.timestamp + 1 hours
        );
    }

    function _init(address trader) internal view returns (VeriYieldBoundedTradingStrategy.Init memory init) {
        init.vault = address(this);
        init.usdc = BaseConstants.USDC;
        init.weth = BaseConstants.WETH;
        init.router = BaseConstants.SWAP_ROUTER_02;
        init.ethUsdFeed = BaseConstants.ETH_USD_FEED;
        init.usdcUsdFeed = BaseConstants.USDC_USD_FEED;
        init.guardianModule = address(this);
        init.timelock = address(this);
        init.trader = trader;
    }

    function _limits() internal pure returns (VeriYieldBoundedTradingStrategy.Limits memory limits) {
        limits.maxTradeAbs = 1_000e6;
        limits.turnoverAbs = 5_000e6;
        limits.maxExposureBps = 8_000;
        limits.maxSlippageBps = 100;
        limits.maxDrawdownBps = 5_000;
        limits.ethStaleAfter = 1 days;
        limits.usdcStaleAfter = 2 days;
    }

    function twoKeyShutdown() external pure returns (bool) {
        return true;
    }

    function requiresLooseningConfirm() external pure returns (bool) {
        return false;
    }

    function guardian() external view returns (address) {
        return address(this);
    }
}
