// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";

interface IStandinQuoter {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams memory params)
        external
        returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate);
}

interface IStandinFactory {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address);
}

interface IStandinPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function fee() external view returns (uint24);
}

/// @notice Live Base Sepolia quote of 300 USDC through the vyWETH stand-in pool.
/// No broadcast. The pool is re-pegged to Chainlink ETH/USD and must stay inside 1%.
contract StandinQuoteForkTest is Test {
    address internal constant USDC = 0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f;
    address internal constant VYWETH = 0xc941D1D805449d334B3a47e33C8f2014d27Cc9B3;
    address internal constant POOL = 0x09B30646e443172306bE2716aDe1aB556a637160;
    address internal constant FACTORY = 0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24;
    address internal constant QUOTER = 0xC5290058841028F1614F3A6F0F5816cAd0df5E27;
    address internal constant ETH_USD = 0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1;
    address internal constant USDC_USD = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;
    uint24 internal constant FEE = 500;
    uint256 internal constant AMOUNT_IN = 300e6;

    // Pinned after the stand-in pool was liquid and inside 1% of ETH/USD.
    // The live head drifts, so CI uses this block. STANDIN_QUOTE_LIVE=1 checks the head.
    uint256 internal constant PINNED_BLOCK = 79_016_000;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        if (vm.envOr("STANDIN_QUOTE_LIVE", false)) vm.createSelectFork(rpc);
        else vm.createSelectFork(rpc, PINNED_BLOCK);
        assertEq(block.chainid, 84532);
    }

    function test_standinPoolMatchesTheApprovedTokensAndFee() public view {
        assertEq(IStandinFactory(FACTORY).getPool(USDC, VYWETH, FEE), POOL);
        assertEq(IStandinPool(POOL).token0(), USDC);
        assertEq(IStandinPool(POOL).token1(), VYWETH);
        assertEq(IStandinPool(POOL).fee(), FEE);
        assertEq(IERC20Metadata(VYWETH).decimals(), 18);
        assertEq(IERC20Metadata(USDC).decimals(), 6);
    }

    function test_quote300UsdcIsWithinOnePercentOfEthUsd() public {
        (, int256 eth,, uint256 ethAt,) = IAggregatorV3(ETH_USD).latestRoundData();
        (, int256 usd,, uint256 usdAt,) = IAggregatorV3(USDC_USD).latestRoundData();
        assertGt(eth, 0);
        assertGt(usd, 0);
        assertGt(ethAt, 0);
        assertGt(usdAt, 0);

        (uint256 quoted,,,) = IStandinQuoter(QUOTER).quoteExactInputSingle(
            IStandinQuoter.QuoteExactInputSingleParams({
                tokenIn: USDC,
                tokenOut: VYWETH,
                amountIn: AMOUNT_IN,
                fee: FEE,
                sqrtPriceLimitX96: 0
            })
        );
        // Same units as the Agent 4 oracle: USDC 6 decimals, vyWETH 18 decimals, 8-decimal feeds.
        uint256 oracle = (AMOUNT_IN * uint256(usd) * 1e12) / uint256(eth);
        uint256 floor = (oracle * 99) / 100;
        uint256 ceiling = (oracle * 101) / 100;
        assertGe(quoted, floor, "stand-in quote more than 1% below ETH/USD");
        assertLe(quoted, ceiling, "stand-in quote more than 1% above ETH/USD");
    }
}
