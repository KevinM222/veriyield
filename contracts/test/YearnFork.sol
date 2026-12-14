// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {MockAggregator, MockUSDC} from "./mocks/YearnMocks.sol";
import {YearnHarness} from "./YearnHarness.sol";

/// @notice Base fork plus the real Yearn factory, with mock feeds etched onto
/// the addresses the production hook already uses.
abstract contract YearnFork is BaseMainnetFork {
    uint256 internal constant FORK_BLOCK = 63_924_848;

    YearnHarness internal harness;
    address internal alice;
    address internal bob;
    address internal stranger;

    function _fork() internal {
        if (!_selectBaseMainnet(FORK_BLOCK)) {
            vm.skip(true);
            return;
        }
        if (block.chainid != BaseConstants.CHAIN_ID) {
            vm.skip(true);
            return;
        }
        require(BaseConstants.VAULT_FACTORY.code.length > 0, "factory");
        require(BaseConstants.TOKENIZED_STRATEGY.code.length > 0, "tokenized strategy");

        vm.etch(BaseConstants.USDC, address(new MockUSDC()).code);
        _etchFeeds();
        address owner_ = makeAddr("yearn-owner");
        address guardian_ = makeAddr("yearn-guardian");
        address allocator_ = makeAddr("yearn-allocator");
        vm.mockCall(owner_, abi.encodeWithSignature("getThreshold()"), abi.encode(uint256(2)));
        harness = new YearnHarness(owner_, guardian_, allocator_);
        address tl48 = harness.timelock48();
        address hook_ = harness.hook();
        vm.prank(tl48);
        OracleDepositHook(hook_).unpauseDeposits();
        _freshFeeds();

        alice = makeAddr("yearn-alice");
        bob = makeAddr("yearn-bob");
        stranger = makeAddr("yearn-stranger");
    }

    function _etchFeeds() internal {
        bytes memory code = address(new MockAggregator()).code;
        vm.etch(BaseConstants.USDC_USD_FEED, code);
        vm.etch(BaseConstants.SEQUENCER_FEED, code);
        _freshFeeds();
    }

    function _freshFeeds() internal {
        uint256 nowTs = block.timestamp;
        MockAggregator(BaseConstants.USDC_USD_FEED).setRound(1, int256(100_000_000), nowTs, nowTs, 1);
        MockAggregator(BaseConstants.SEQUENCER_FEED).setRound(1, 0, nowTs - 2 hours, nowTs, 1);
    }

    function _stalePrice() internal {
        uint256 nowTs = block.timestamp;
        uint256 old = nowTs - BaseConstants.STALENESS - 1;
        MockAggregator(BaseConstants.USDC_USD_FEED).setRound(1, int256(100_000_000), old, old, 1);
    }
}
