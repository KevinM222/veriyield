// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ChainConfig} from "../src/libraries/ChainConfig.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";

interface IFeed {
    function description() external view returns (string memory);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

interface IToken {
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
}

interface IAToken {
    function UNDERLYING_ASSET_ADDRESS() external view returns (address);
}

interface ICCIPRouter {
    function isChainSupported(uint64 chainSelector) external view returns (bool);
}

/// @notice ChainConfig values match BaseConstants on Base, and every listed
/// address has code plus the expected view on a fork when the RPC is up.
contract ChainConfigTest is BaseMainnetFork {
    function test_baseMainnetMatchesBaseConstants() public pure {
        ChainConfig.Config memory cfg = ChainConfig.base();
        assertEq(cfg.chainId, BaseConstants.CHAIN_ID);
        assertEq(cfg.usdc, BaseConstants.USDC);
        assertEq(cfg.aavePool, BaseConstants.AAVE_POOL);
        assertEq(cfg.aUsdc, BaseConstants.AUSDC);
        assertEq(cfg.usdcUsdFeed, BaseConstants.USDC_USD_FEED);
        assertEq(cfg.ethUsdFeed, BaseConstants.ETH_USD_FEED);
        assertEq(cfg.sequencerFeed, BaseConstants.SEQUENCER_FEED);
        assertEq(cfg.swapRouter02, BaseConstants.SWAP_ROUTER_02);
        assertEq(cfg.weth, BaseConstants.WETH);
        assertEq(cfg.vaultFactory, BaseConstants.VAULT_FACTORY);
        assertEq(cfg.sequencerMode, ChainConfig.SEQUENCER_REAL);
        assertEq(cfg.timelock48Delay, 172_800);
        assertEq(cfg.timelock72Delay, 259_200);
    }

    function test_sequencerModes() public pure {
        assertEq(ChainConfig.base().sequencerMode, ChainConfig.SEQUENCER_REAL);
        assertEq(ChainConfig.arbitrum().sequencerMode, ChainConfig.SEQUENCER_REAL);
        assertEq(ChainConfig.optimism().sequencerMode, ChainConfig.SEQUENCER_REAL);
        assertEq(ChainConfig.ethereum().sequencerMode, ChainConfig.SEQUENCER_NONE);
        assertEq(ChainConfig.polygon().sequencerMode, ChainConfig.SEQUENCER_NONE);
        assertEq(ChainConfig.avalanche().sequencerMode, ChainConfig.SEQUENCER_NONE);
        assertEq(ChainConfig.amoy().sequencerMode, ChainConfig.SEQUENCER_NONE);
        assertEq(ChainConfig.fuji().sequencerMode, ChainConfig.SEQUENCER_NONE);
    }

    function test_amoyAndFujiAreForkOnly() public pure {
        assertTrue(ChainConfig.amoy().forkOnly);
        assertEq(ChainConfig.amoy().aavePool, address(0));
        assertEq(ChainConfig.amoy().swapRouter02, address(0));
        assertTrue(ChainConfig.fuji().forkOnly);
        assertTrue(ChainConfig.fuji().aavePool != address(0));
        assertEq(ChainConfig.fuji().swapRouter02, address(0));
        assertEq(ChainConfig.fuji().weth, address(0));
        assertEq(ChainConfig.amoy().weth, address(0));
    }

    function test_ccipSelectorsMatchOfficialDirectory() public pure {
        assertEq(ChainConfig.ethereum().ccipChainSelector, 5_009_297_550_715_157_269);
        assertEq(ChainConfig.base().ccipChainSelector, 15_971_525_489_660_198_786);
        assertEq(ChainConfig.arbitrum().ccipChainSelector, 4_949_039_107_694_359_620);
        assertEq(ChainConfig.optimism().ccipChainSelector, 3_734_403_246_176_062_136);
        assertEq(ChainConfig.polygon().ccipChainSelector, 4_051_577_828_743_386_545);
        assertEq(ChainConfig.avalanche().ccipChainSelector, 6_433_500_567_565_415_381);
        assertEq(ChainConfig.baseSepolia().ccipChainSelector, 10_344_971_235_874_465_080);
        assertEq(ChainConfig.arbitrumSepolia().ccipChainSelector, 3_478_487_238_524_512_106);
        assertEq(ChainConfig.optimismSepolia().ccipChainSelector, 5_224_473_277_236_331_295);
        assertEq(ChainConfig.ethereumSepolia().ccipChainSelector, 16_015_286_601_757_825_753);
        assertEq(ChainConfig.fuji().ccipChainSelector, 14_767_482_510_784_806_043);
        assertEq(ChainConfig.amoy().ccipChainSelector, 16_281_711_391_670_634_445);
    }

    function test_unknownChainReverts() public {
        vm.expectRevert(abi.encodeWithSelector(ChainConfig.UnknownChain.selector, uint256(8454)));
        this.externalForChain(8454);
    }

    function externalForChain(uint256 chainId) external pure returns (ChainConfig.Config memory) {
        return ChainConfig.forChain(chainId);
    }

    function test_baseMainnetAddressesHaveCodeAndViews() public {
        require(_selectBaseMainnet(0), "base fork");
        _assertLive(ChainConfig.base());
        _assertCcip(0x881e3A65B4d4a04dD529061dd0071cf975F58bCD, ChainConfig.ethereum().ccipChainSelector);
    }

    function test_ethereumMainnetAddressesHaveCodeAndViews() public {
        require(
            _selectChain(vm.envOr("ETH_RPC_URL", string("https://ethereum.publicnode.com")), "https://1rpc.io/eth", 1),
            "eth fork"
        );
        _assertLive(ChainConfig.ethereum());
        _assertCcip(0x80226fc0Ee2b096224EeAc085Bb9a8cba1146f7D, ChainConfig.base().ccipChainSelector);
    }

    function test_arbitrumMainnetAddressesHaveCodeAndViews() public {
        require(
            _selectChain(
                vm.envOr("ARBITRUM_RPC_URL", string("https://arb1.arbitrum.io/rpc")), "https://arbitrum.drpc.org", 42161
            ),
            "arb fork"
        );
        _assertLive(ChainConfig.arbitrum());
        _assertCcip(0x141fa059441E0ca23ce184B6A78bafD2A517DdE8, ChainConfig.ethereum().ccipChainSelector);
    }

    function test_optimismMainnetAddressesHaveCodeAndViews() public {
        require(
            _selectChain(
                vm.envOr("OPTIMISM_RPC_URL", string("https://mainnet.optimism.io")),
                "https://optimism.publicnode.com",
                10
            ),
            "op fork"
        );
        _assertLive(ChainConfig.optimism());
        _assertCcip(0x3206695CaE29952f4b0c22a169725a865bc8Ce0f, ChainConfig.ethereum().ccipChainSelector);
    }

    function test_polygonMainnetAddressesHaveCodeAndViews() public {
        require(
            _selectChain(
                vm.envOr("POLYGON_RPC_URL", string("https://polygon-bor.publicnode.com")), "https://polygon.drpc.org", 137
            ),
            "polygon fork"
        );
        _assertLive(ChainConfig.polygon());
        _assertCcip(0x849c5ED5a80F5B408Dd4969b78c2C8fdf0565Bfe, ChainConfig.ethereum().ccipChainSelector);
    }

    function test_avalancheMainnetAddressesHaveCodeAndViews() public {
        require(
            _selectChain(
                vm.envOr("AVALANCHE_RPC_URL", string("https://avalanche-c-chain-rpc.publicnode.com")),
                "https://avalanche.drpc.org",
                43114
            ),
            "avax fork"
        );
        _assertLive(ChainConfig.avalanche());
        _assertCcip(0xF4c7E640EdA248ef95972845a62bdC74237805dB, ChainConfig.ethereum().ccipChainSelector);
    }

    function _assertCcip(address router, uint64 peerSelector) internal view {
        assertGt(router.code.length, 0);
        assertTrue(ICCIPRouter(router).isChainSupported(peerSelector));
    }

    function _assertLive(ChainConfig.Config memory cfg) internal view {
        assertEq(block.chainid, cfg.chainId);
        assertGt(cfg.usdc.code.length, 0);
        assertEq(IToken(cfg.usdc).decimals(), 6);
        assertGt(cfg.aavePool.code.length, 0);
        assertGt(cfg.aUsdc.code.length, 0);
        assertEq(IAToken(cfg.aUsdc).UNDERLYING_ASSET_ADDRESS(), cfg.usdc);
        assertGt(cfg.usdcUsdFeed.code.length, 0);
        assertEq(IFeed(cfg.usdcUsdFeed).description(), "USDC / USD");
        assertGt(cfg.ethUsdFeed.code.length, 0);
        assertEq(IFeed(cfg.ethUsdFeed).description(), "ETH / USD");
        assertGt(cfg.swapRouter02.code.length, 0);
        assertGt(cfg.weth.code.length, 0);
        assertGt(cfg.creForwarder.code.length, 0);
        if (cfg.sequencerMode == ChainConfig.SEQUENCER_REAL) {
            assertGt(cfg.sequencerFeed.code.length, 0);
        } else {
            assertEq(cfg.sequencerFeed, address(0));
        }
        (, int256 answer,, uint256 updatedAt,) = IFeed(cfg.usdcUsdFeed).latestRoundData();
        assertGt(answer, 0);
        assertGt(updatedAt, 0);
    }
}
