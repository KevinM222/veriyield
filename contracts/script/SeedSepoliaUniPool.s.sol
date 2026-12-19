// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {Vm, VmSafe} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";

interface IUniFactory {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address);
    function createPool(address tokenA, address tokenB, uint24 fee) external returns (address pool);
}

interface IUniPool {
    function initialize(uint160 sqrtPriceX96) external;
    function slot0()
        external
        view
        returns (
            uint160 sqrtPriceX96,
            int24 tick,
            uint16 observationIndex,
            uint16 observationCardinality,
            uint16 observationCardinalityNext,
            uint8 feeProtocol,
            bool unlocked
        );
    function liquidity() external view returns (uint128);
}

interface IPositionManager {
    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }

    function mint(MintParams calldata params)
        external
        payable
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);
}

/// @notice Fork-only script that would create and seed a faucet-USDC/WETH 0.05%
/// pool at the Chainlink price. It does not broadcast.
///
/// On Base Sepolia the 0.05% pool already exists and is initialized at the
/// minimum tick with zero liquidity, about 100% away from ETH/USD. Uniswap
/// cannot reinitialize a pool. The script reports that and does not pretend
/// the existing pool was seeded. Creating the pool is the path used when
/// `getPool` is zero. Broadcasting it needs Kevin's go-ahead, and this file
/// has no send path.
contract SeedSepoliaUniPool is Script {
    uint24 public constant FEE = 500;
    int24 public constant MIN_TICK = -887270;
    int24 public constant MAX_TICK = 887270;

    address public pool;
    uint256 public deviationBps;
    uint256 public oracleUsdcPerEth;
    uint256 public poolUsdcPerEth;
    uint160 public oracleSqrtPriceX96;
    bool public seeded;
    bool public poolMissing;
    bool public poolUnusable;

    error BroadcastRefused();
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error BadPrice();

    function run() external {
        _run();
    }

    /// @notice `true` always reverts. No key is read.
    function runAs(bool broadcasting) external {
        if (broadcasting) revert BroadcastRefused();
        _run();
    }

    function _run() internal {
        if (_broadcasting()) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);

        (uint256 ethUsd, uint256 usdcUsd) = _oracle();
        oracleUsdcPerEth = ethUsd * 1e6 / usdcUsd;
        oracleSqrtPriceX96 = sqrtPriceX96(ethUsd, usdcUsd);
        pool = IUniFactory(TestnetConstants.UNISWAP_V3_FACTORY)
            .getPool(TestnetConstants.WETH, TestnetConstants.USDC, FEE);

        if (pool == address(0)) {
            poolMissing = true;
            pool = new OraclePoolSeeder().createAndSeed(oracleSqrtPriceX96, oracleUsdcPerEth);
            seeded = true;
        } else {
            (poolUsdcPerEth, deviationBps) = _deviation(pool, oracleUsdcPerEth);
            // A 1% guard cannot trade a pool this far from the oracle. The
            // 0.05% pool cannot be created again, and a pool at the minimum
            // tick cannot be reinitialized.
            poolUnusable = deviationBps > 100;
            seeded = false;
        }
        _log();
    }

    /// @dev token0 is WETH, token1 is faucet USDC. The result is sqrt(USDC raw / WETH raw) * 2^96.
    function sqrtPriceX96(uint256 ethUsd, uint256 usdcUsd) public pure returns (uint160) {
        if (ethUsd == 0 || usdcUsd == 0) revert BadPrice();
        uint256 ratio = (ethUsd << 192) / (usdcUsd * 1e12);
        return uint160(_sqrt(ratio));
    }

    function _deviation(address pool_, uint256 oraclePerEth) internal view returns (uint256 poolPerEth, uint256 bps) {
        (uint160 sqrtP,,,,,,) = IUniPool(pool_).slot0();
        // sqrtP can exceed 2^128, so the square does not fit in uint256.
        // mulDiv keeps the same quote: sqrtP * sqrtP * 1e18 / 2^192.
        poolPerEth = Math.mulDiv(uint256(sqrtP), uint256(sqrtP) * 1e18, uint256(1) << 192);
        if (oraclePerEth == 0) return (poolPerEth, BPS_MAX());
        uint256 gap = poolPerEth > oraclePerEth ? poolPerEth - oraclePerEth : oraclePerEth - poolPerEth;
        bps = gap * 10_000 / oraclePerEth;
    }

    function BPS_MAX() internal pure returns (uint256) {
        return 10_000;
    }

    function _oracle() internal view returns (uint256 ethUsd, uint256 usdcUsd) {
        (, int256 eth,, uint256 ethAt,) = IAggregatorV3(TestnetConstants.ETH_USD_FEED).latestRoundData();
        (, int256 usd,, uint256 usdAt,) = IAggregatorV3(TestnetConstants.USDC_USD_FEED).latestRoundData();
        if (eth <= 0 || usd <= 0 || ethAt == 0 || usdAt == 0) revert BadPrice();
        ethUsd = uint256(eth);
        usdcUsd = uint256(usd);
    }

    function _sqrt(uint256 x) internal pure returns (uint256 y) {
        if (x == 0) return 0;
        uint256 z = (x + 1) / 2;
        y = x;
        while (z < y) {
            y = z;
            z = (x / z + z) / 2;
        }
    }

    function _log() internal view {
        console2.log("fork chain", block.chainid);
        console2.log("router", TestnetConstants.SWAP_ROUTER_02);
        console2.log("factory", TestnetConstants.UNISWAP_V3_FACTORY);
        console2.log("pool", pool);
        console2.log("oracle USDC per ETH", oracleUsdcPerEth);
        console2.log("pool USDC per ETH", poolUsdcPerEth);
        console2.log("deviation bps", deviationBps);
        console2.log("oracle sqrtPriceX96", oracleSqrtPriceX96);
        console2.log("pool missing", poolMissing);
        console2.log("pool unusable", poolUnusable);
        console2.log("seeded", seeded);
        console2.log("needs Kevin go-ahead before any broadcast");
        console2.log("no broadcast");
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}

/// @dev Holds the seed tokens. Not a script, so it can use its own address.
/// Used only when the 0.05% pool does not exist yet.
contract OraclePoolSeeder {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint24 internal constant FEE = 500;
    int24 internal constant MIN_TICK = -887270;
    int24 internal constant MAX_TICK = 887270;

    error SeedFailed();

    function createAndSeed(uint160 sqrtPriceX96, uint256 oracleUsdcPerEth) external returns (address created) {
        created = IUniFactory(TestnetConstants.UNISWAP_V3_FACTORY)
            .createPool(TestnetConstants.WETH, TestnetConstants.USDC, FEE);
        IUniPool(created).initialize(sqrtPriceX96);
        uint256 wethIn = 0.1 ether;
        uint256 usdcIn = oracleUsdcPerEth / 10;
        vm.deal(address(this), wethIn);
        (bool ok,) = TestnetConstants.WETH.call{value: wethIn}(abi.encodeWithSignature("deposit()"));
        if (!ok) revert SeedFailed();
        vm.prank(TestnetConstants.USDC_OWNER);
        (ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", address(this), usdcIn));
        if (!ok) revert SeedFailed();
        (ok,) = TestnetConstants.WETH.call(
            abi.encodeWithSignature("approve(address,uint256)", TestnetConstants.UNISWAP_POSITION_MANAGER, wethIn)
        );
        if (!ok) revert SeedFailed();
        (ok,) = TestnetConstants.USDC.call(
            abi.encodeWithSignature("approve(address,uint256)", TestnetConstants.UNISWAP_POSITION_MANAGER, usdcIn)
        );
        if (!ok) revert SeedFailed();
        IPositionManager(TestnetConstants.UNISWAP_POSITION_MANAGER)
            .mint(
                IPositionManager.MintParams({
                    token0: TestnetConstants.WETH,
                    token1: TestnetConstants.USDC,
                    fee: FEE,
                    tickLower: MIN_TICK,
                    tickUpper: MAX_TICK,
                    amount0Desired: wethIn,
                    amount1Desired: usdcIn,
                    amount0Min: 0,
                    amount1Min: 0,
                    recipient: address(this),
                    deadline: block.timestamp + 1 hours
                })
            );
    }
}
