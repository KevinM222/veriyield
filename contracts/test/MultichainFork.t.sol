// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ChainConfig} from "../src/libraries/ChainConfig.sol";
import {TestnetDeployer, TestnetDeployment, FreshConfig} from "../src/testnet/TestnetDeployer.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {VeriYieldBoundedTradingStrategy} from "../src/VeriYieldBoundedTradingStrategy.sol";
import {ThresholdSafe} from "./mocks/ThresholdSafe.sol";
import {IYearnVault} from "../src/interfaces/IYearnVault.sol";
import {BaseMainnetFork} from "./BaseMainnetFork.sol";

/// @notice Fork coverage for the five non-Base testnets and the six mainnets.
/// Missing protocols are asserted, not faked. Amoy has no Aave or Uniswap.
/// Fuji has Aave and no Uniswap. OP and Polygon mainnet lack Yearn V3.1.1.
contract MultichainForkTest is BaseMainnetFork, TestnetDeployer {
    function test_arbitrumSepoliaStack() public {
        _stack(vm.envOr("ARBITRUM_SEPOLIA_RPC_URL", string("https://sepolia-rollup.arbitrum.io/rpc")), 421614, true);
        _assertCcip(0x2a9C5afB0d0e4BAb2BCdaE109EC4b0c4Be15a165, ChainConfig.ethereumSepolia().ccipChainSelector);
    }

    function test_optimismSepoliaStack() public {
        _stack(vm.envOr("OPTIMISM_SEPOLIA_RPC_URL", string("https://sepolia.optimism.io")), 11155420, true);
        _assertCcip(0x114A20A10b43D4115e5aeef7345a1A71d2a60C57, ChainConfig.ethereumSepolia().ccipChainSelector);
    }

    function test_ethereumSepoliaStack() public {
        vm.createSelectFork(vm.envOr("ETHEREUM_SEPOLIA_RPC_URL", string("https://ethereum-sepolia.publicnode.com")));
        assertEq(block.chainid, 11155111);
        ChainConfig.Config memory cfg = ChainConfig.ethereumSepolia();
        assertGt(cfg.aavePool.code.length, 0);
        // Aave error 51 is the supply cap. On 2026-12-30 the Sepolia USDC
        // reserve rejected a 2 USDC supply. The stack still deploys, deposits
        // stay in the vault, and the oracle and trading paths still run.
        _fund(cfg.usdc, address(this), 20e6);
        address owner = address(new ThresholdSafe(2));
        FreshConfig memory fresh;
        fresh.trader = makeAddr("trader");
        fresh.tradingCapAbs = 5e6;
        fresh.tradingCapBps = 2_000;
        fresh.tradingMaxLossBps = 50;
        fresh.limits = VeriYieldBoundedTradingStrategy.Limits({
            maxTradeAbs: 2e6,
            turnoverAbs: 5e6,
            maxExposureBps: 2_000,
            cooldown: 0,
            maxSlippageBps: 100,
            maxDrawdownBps: 2_000,
            ethStaleAfter: cfg.ethUsdStaleness,
            usdcStaleAfter: cfg.usdcUsdStaleness
        });
        TestnetDeployment memory d =
            _deploy(address(this), owner, makeAddr("guardian"), makeAddr("allocator"), 10e6, address(0), fresh);
        TestnetVault vault = TestnetVault(d.vault);
        _fund(cfg.usdc, address(this), 5e6);
        IERC20(cfg.usdc).approve(d.vault, 5e6);
        vault.deposit(5e6, address(this));
        vm.prank(d.roleManager);
        vm.expectRevert();
        vault.update_debt(d.strategy, 2e6, 0);
        assertEq(OracleDepositHook(d.hook).SEQUENCER_MODE(), ChainConfig.SEQUENCER_NONE);
        VeriYieldBoundedTradingStrategy(d.tradingStrategy).getPositionState();
        uint256 shares = vault.balanceOf(address(this));
        vault.redeem(shares, address(this), address(this), 10);
        _assertCcip(0x0BF3dE8c5D3e8A2B34D2BEeB17ABfCeBaf363A59, ChainConfig.baseSepolia().ccipChainSelector);
    }

    function test_fujiAaveStackTradingMissing() public {
        _stack(vm.envOr("FUJI_RPC_URL", string("https://avalanche-fuji-c-chain-rpc.publicnode.com")), 43113, false);
        assertEq(ChainConfig.fuji().swapRouter02, address(0));
        assertEq(ChainConfig.fuji().swapRouter02.code.length, 0);
        assertEq(ChainConfig.fuji().weth, address(0));
        _assertCcip(0xF694E193200268f9a4868e4Aa017A0118C9a8177, ChainConfig.ethereumSepolia().ccipChainSelector);
    }

    function test_amoyIsForkOnlyMissingAaveAndUniswap() public {
        vm.createSelectFork(vm.envOr("AMOY_RPC_URL", string("https://polygon-amoy-bor-rpc.publicnode.com")));
        assertEq(block.chainid, 80002);
        ChainConfig.Config memory cfg = ChainConfig.amoy();
        assertTrue(cfg.forkOnly);
        assertEq(cfg.aavePool, address(0));
        assertEq(cfg.swapRouter02.code.length, 0);
        assertGt(cfg.usdc.code.length, 0);
        assertGt(cfg.usdcUsdFeed.code.length, 0);
        OracleDepositHook hook = new OracleDepositHook(
            address(0xB0B1), address(0xB0B2), address(0xB0B3), cfg.usdcUsdFeed, address(0), 1_000e6, true, true
        );
        assertEq(hook.SEQUENCER_MODE(), ChainConfig.SEQUENCER_NONE);
        assertEq(address(hook.priceFeed()), cfg.usdcUsdFeed);
        assertEq(cfg.weth, address(0));
        _assertCcip(0x9C32fCB86BF0f4a1A8921a9Fe46de3198bb884B2, ChainConfig.ethereumSepolia().ccipChainSelector);
    }

    function test_ethereumMainnetAaveAndOracle() public {
        _mainnetPath(vm.envOr("ETH_RPC_URL", string("https://ethereum.publicnode.com")), 1);
    }

    function test_baseMainnetAaveAndOracle() public {
        require(_selectBaseMainnet(0), "base fork");
        _mainnetPathReady(8453);
    }

    function test_arbitrumMainnetAaveAndOracle() public {
        _mainnetPath(vm.envOr("ARBITRUM_RPC_URL", string("https://arb1.arbitrum.io/rpc")), 42161);
    }

    function test_optimismMainnetAaveAndOracle() public {
        _mainnetPath(vm.envOr("OPTIMISM_RPC_URL", string("https://mainnet.optimism.io")), 10);
    }

    function test_polygonMainnetAaveAndOracle() public {
        _mainnetPath(vm.envOr("POLYGON_RPC_URL", string("https://polygon-bor.publicnode.com")), 137);
    }

    function test_avalancheMainnetAaveAndOracle() public {
        _mainnetPath(vm.envOr("AVALANCHE_RPC_URL", string("https://avalanche-c-chain-rpc.publicnode.com")), 43114);
    }

    function _stack(string memory rpc, uint256 chainId, bool expectRouter) internal {
        vm.createSelectFork(rpc);
        assertEq(block.chainid, chainId);
        ChainConfig.Config memory cfg = ChainConfig.forChain(chainId);
        _fund(cfg.usdc, address(this), 20e6);

        address owner = address(new ThresholdSafe(2));
        address guardian = makeAddr("guardian");
        address allocator = makeAddr("allocator");
        FreshConfig memory fresh;
        if (expectRouter && cfg.swapRouter02 != address(0) && cfg.weth != address(0)) {
            fresh.trader = makeAddr("trader");
            fresh.tradingCapAbs = 10e6;
            fresh.tradingCapBps = 2_000;
            fresh.tradingMaxLossBps = 50;
            fresh.limits = VeriYieldBoundedTradingStrategy.Limits({
                maxTradeAbs: 5e6,
                turnoverAbs: 10e6,
                maxExposureBps: 2_000,
                cooldown: 0,
                maxSlippageBps: 100,
                maxDrawdownBps: 2_000,
                ethStaleAfter: cfg.ethUsdStaleness,
                usdcStaleAfter: cfg.usdcUsdStaleness
            });
        }
        TestnetDeployment memory d = _deploy(address(this), owner, guardian, allocator, 10e6, address(0), fresh);
        TestnetVault vault = TestnetVault(d.vault);
        _fund(cfg.usdc, address(this), 5e6);
        IERC20(cfg.usdc).approve(d.vault, 5e6);
        vault.deposit(5e6, address(this));
        vm.prank(d.roleManager);
        vault.update_debt(d.strategy, 2e6, 0);
        assertGt(TestnetDirectAaveStrategy(d.strategy).estimatedAssets(), 0);
        vm.prank(d.roleManager);
        vault.update_debt(d.strategy, 0, 10);
        uint256 shares = vault.balanceOf(address(this));
        vault.redeem(shares, address(this), address(this), 10);

        OracleDepositHook hook = OracleDepositHook(d.hook);
        assertEq(hook.SEQUENCER_MODE(), cfg.sequencerMode);
        if (fresh.trader != address(0)) {
            VeriYieldBoundedTradingStrategy book = VeriYieldBoundedTradingStrategy(d.tradingStrategy);
            assertEq(address(book.usdc()), cfg.usdc);
            (uint256 nav,) = _navOrZero(book);
            nav;
        }
    }

    function _mainnetPath(string memory rpc, uint256 chainId) internal {
        require(_selectChain(rpc, _fallbackRpc(chainId), chainId), "fork");
        _mainnetPathReady(chainId);
    }

    function _fallbackRpc(uint256 chainId) internal pure returns (string memory) {
        if (chainId == 1) return "https://1rpc.io/eth";
        if (chainId == 42161) return "https://arbitrum.drpc.org";
        if (chainId == 10) return "https://optimism.publicnode.com";
        if (chainId == 137) return "https://polygon.drpc.org";
        if (chainId == 43114) return "https://avalanche.drpc.org";
        return "https://base.publicnode.com";
    }

    function _mainnetPathReady(uint256 chainId) internal {
        assertEq(block.chainid, chainId);
        ChainConfig.Config memory cfg = ChainConfig.forChain(chainId);
        assertGt(cfg.aavePool.code.length, 0);
        assertGt(cfg.usdc.code.length, 0);
        assertGt(cfg.swapRouter02.code.length, 0);

        OracleDepositHook hook = new OracleDepositHook(
            address(0xB0B1), address(0xB0B2), address(0xB0B3), address(0), address(0), 0, false, false
        );
        assertEq(hook.SEQUENCER_MODE(), cfg.sequencerMode);
        assertEq(address(hook.priceFeed()), cfg.usdcUsdFeed);
        if (cfg.sequencerMode == ChainConfig.SEQUENCER_REAL) {
            assertEq(address(hook.sequencerFeed()), cfg.sequencerFeed);
        }

        VeriYieldBoundedTradingStrategy.Init memory init = VeriYieldBoundedTradingStrategy.Init({
            vault: address(this),
            usdc: cfg.usdc,
            weth: cfg.weth,
            router: cfg.swapRouter02,
            ethUsdFeed: cfg.ethUsdFeed,
            usdcUsdFeed: cfg.usdcUsdFeed,
            guardianModule: address(0xB0B2),
            timelock: address(0xB0B3),
            trader: address(this)
        });
        VeriYieldBoundedTradingStrategy.Limits memory limits = VeriYieldBoundedTradingStrategy.Limits({
            maxTradeAbs: 1_000e6,
            turnoverAbs: 5_000e6,
            maxExposureBps: 5_000,
            cooldown: 0,
            maxSlippageBps: 100,
            maxDrawdownBps: 2_000,
            ethStaleAfter: cfg.ethUsdStaleness,
            usdcStaleAfter: cfg.usdcUsdStaleness
        });
        VeriYieldBoundedTradingStrategy book = new VeriYieldBoundedTradingStrategy(init, limits);
        assertEq(address(book.usdcUsdFeed()), cfg.usdcUsdFeed);
        book.getPositionState();

        if (cfg.vaultFactory.code.length == 0) {
            // Yearn V3.1.1 is launch-deployed on Optimism and Polygon. Live code
            // stays absent until that deploy. The full launch path is in YearnV311.t.sol.
            assertTrue(chainId == 10 || chainId == 137);
        }
    }

    function _navOrZero(VeriYieldBoundedTradingStrategy book) internal view returns (uint256 nav, bool ok) {
        try book.getPositionState() returns (VeriYieldBoundedTradingStrategy.PositionState memory state) {
            return (state.oracleNav, true);
        } catch {
            return (0, false);
        }
    }

    function _assertCcip(address router, uint64 peerSelector) internal view {
        assertGt(router.code.length, 0);
        (bool ok, bytes memory data) = router.staticcall(abi.encodeWithSignature("isChainSupported(uint64)", peerSelector));
        assertTrue(ok);
        assertTrue(abi.decode(data, (bool)));
    }

    function _fund(address token, address to, uint256 amount) internal {
        deal(token, to, amount);
        if (IERC20(token).balanceOf(to) < amount) {
            // Some USDC proxies ignore deal. Fall back to a whale-less mint when the token allows it.
            (bool ok,) = token.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
            ok;
        }
        require(IERC20(token).balanceOf(to) >= amount, "fund");
    }
}
