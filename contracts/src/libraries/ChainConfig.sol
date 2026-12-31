// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

/// @title ChainConfig
/// @notice Per-chain addresses and launch windows. Production contracts take
/// these values as constructor arguments or read {current}. The same bytecode
/// deploys on every listed chain. Owner, guardian, and allocator are never
/// stored here.
library ChainConfig {
    uint8 internal constant SEQUENCER_NONE = 0;
    uint8 internal constant SEQUENCER_REAL = 1;

    uint256 internal constant LOCAL_CHAIN_ID = 31337;

    error UnknownChain(uint256 chainId);

    struct Config {
        uint256 chainId;
        string name;
        address usdc;
        address aavePool;
        address aUsdc;
        address usdcUsdFeed;
        uint256 usdcUsdStaleness;
        address ethUsdFeed;
        uint256 ethUsdStaleness;
        uint8 sequencerMode;
        address sequencerFeed;
        address creForwarder;
        uint64 ccipChainSelector;
        address swapRouter02;
        uint24 allowedFeeTier;
        address weth;
        address vaultFactory;
        address tokenizedStrategy;
        uint256 timelock48Delay;
        uint256 timelock72Delay;
        bool mainnet;
        bool forkOnly;
    }

    uint256 internal constant STALENESS_24H = 90_000;
    uint256 internal constant STALENESS_1H = 5_400;
    address internal constant YEARN_FACTORY_311 = 0x311de24e48C360B9A7765E7aB7eCDBABCd27B134;
    address internal constant TOKENIZED_STRATEGY_311 = 0x3110D1Eec90f0651C18e75AD37711A8777342504;

    function known(uint256 chainId) internal pure returns (bool) {
        return chainId == 1 || chainId == 8453 || chainId == 42161 || chainId == 10 || chainId == 137 || chainId == 43114
            || chainId == 84532 || chainId == 421614 || chainId == 11155420 || chainId == 11155111 || chainId == 43113
            || chainId == 80002;
    }

    function isMainnet(uint256 chainId) internal pure returns (bool) {
        return chainId == 1 || chainId == 8453 || chainId == 42161 || chainId == 10 || chainId == 137 || chainId == 43114;
    }

    function isTestnet(uint256 chainId) internal pure returns (bool) {
        return chainId == 84532 || chainId == 421614 || chainId == 11155420 || chainId == 11155111 || chainId == 43113
            || chainId == 80002;
    }

    /// @notice Config for `block.chainid`. Anvil 31337 uses the Base mainnet
    /// addresses so local Yearn harnesses that etch those tokens keep working.
    function current() internal view returns (Config memory) {
        if (block.chainid == LOCAL_CHAIN_ID) return base();
        return forChain(block.chainid);
    }

    function forChain(uint256 chainId) internal pure returns (Config memory cfg) {
        if (chainId == 1) return ethereum();
        if (chainId == 8453) return base();
        if (chainId == 42161) return arbitrum();
        if (chainId == 10) return optimism();
        if (chainId == 137) return polygon();
        if (chainId == 43114) return avalanche();
        if (chainId == 84532) return baseSepolia();
        if (chainId == 421614) return arbitrumSepolia();
        if (chainId == 11155420) return optimismSepolia();
        if (chainId == 11155111) return ethereumSepolia();
        if (chainId == 43113) return fuji();
        if (chainId == 80002) return amoy();
        revert UnknownChain(chainId);
    }

    function ethereum() internal pure returns (Config memory cfg) {
        cfg = _mainnet(1, "ethereum");
        cfg.usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
        cfg.aavePool = 0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2;
        cfg.aUsdc = 0x98C23E9d8f34FEFb1B7BD6a91B7FF122F4e16F5c;
        cfg.usdcUsdFeed = 0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6;
        cfg.ethUsdFeed = 0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_NONE;
        cfg.creForwarder = 0x0b93082D9b3C7C97fAcd250082899BAcf3af3885;
        cfg.ccipChainSelector = 5_009_297_550_715_157_269;
        cfg.swapRouter02 = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
        cfg.weth = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
        cfg.vaultFactory = YEARN_FACTORY_311;
        cfg.tokenizedStrategy = TOKENIZED_STRATEGY_311;
    }

    function base() internal pure returns (Config memory cfg) {
        cfg = _mainnet(8453, "base");
        cfg.usdc = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
        cfg.aavePool = 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5;
        cfg.aUsdc = 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB;
        cfg.usdcUsdFeed = 0x7e860098F58bBFC8648a4311b374B1D669a2bc6B;
        cfg.ethUsdFeed = 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_REAL;
        cfg.sequencerFeed = 0xBCF85224fc0756B9Fa45aA7892530B47e10b6433;
        cfg.creForwarder = 0xF8344CFd5c43616a4366C34E3EEE75af79a74482;
        cfg.ccipChainSelector = 15_971_525_489_660_198_786;
        cfg.swapRouter02 = 0x2626664c2603336E57B271c5C0b26F421741e481;
        cfg.weth = 0x4200000000000000000000000000000000000006;
        cfg.vaultFactory = YEARN_FACTORY_311;
        cfg.tokenizedStrategy = TOKENIZED_STRATEGY_311;
    }

    function arbitrum() internal pure returns (Config memory cfg) {
        cfg = _mainnet(42161, "arbitrum");
        cfg.usdc = 0xaf88d065e77c8cC2239327C5EDb3A432268e5831;
        cfg.aavePool = 0x794a61358D6845594F94dc1DB02A252b5b4814aD;
        cfg.aUsdc = 0x724dc807b04555b71ed48a6896b6F41593b8C637;
        cfg.usdcUsdFeed = 0x50834F3163758fcC1Df9973b6e91f0F0F0434aD3;
        cfg.ethUsdFeed = 0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612;
        cfg.ethUsdStaleness = STALENESS_24H;
        cfg.sequencerMode = SEQUENCER_REAL;
        cfg.sequencerFeed = 0xFdB631F5EE196F0ed6FAa767959853A9F217697D;
        cfg.creForwarder = 0xF8344CFd5c43616a4366C34E3EEE75af79a74482;
        cfg.ccipChainSelector = 4_949_039_107_694_359_620;
        cfg.swapRouter02 = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
        cfg.weth = 0x82aF49447D8a07e3bd95BD0d56f35241523fBab1;
        cfg.vaultFactory = YEARN_FACTORY_311;
        cfg.tokenizedStrategy = TOKENIZED_STRATEGY_311;
    }

    function optimism() internal pure returns (Config memory cfg) {
        cfg = _mainnet(10, "optimism");
        cfg.usdc = 0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85;
        cfg.aavePool = 0x794a61358D6845594F94dc1DB02A252b5b4814aD;
        cfg.aUsdc = 0x38d693cE1dF5AaDF7bC62595A37D667aD57922e5;
        cfg.usdcUsdFeed = 0x16a9FA2FDa030272Ce99B29CF780dFA30361E0f3;
        cfg.ethUsdFeed = 0x13e3Ee699D1909E989722E753853AE30b17e08c5;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_REAL;
        cfg.sequencerFeed = 0x371EAD81c9102C9BF4874A9075FFFf170F2Ee389;
        cfg.creForwarder = 0xF8344CFd5c43616a4366C34E3EEE75af79a74482;
        cfg.ccipChainSelector = 3_734_403_246_176_062_136;
        cfg.swapRouter02 = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
        cfg.weth = 0x4200000000000000000000000000000000000006;
        // Launch-deployed. CreateX is present, so these are Yearn's canonical addresses.
        // Live code is absent until the Yearn deploy script runs.
        cfg.vaultFactory = YEARN_FACTORY_311;
        cfg.tokenizedStrategy = TOKENIZED_STRATEGY_311;
        cfg.forkOnly = false;
    }

    function polygon() internal pure returns (Config memory cfg) {
        cfg = _mainnet(137, "polygon");
        cfg.usdc = 0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359;
        cfg.aavePool = 0x794a61358D6845594F94dc1DB02A252b5b4814aD;
        cfg.aUsdc = 0xA4D94019934D8333Ef880ABFFbF2FDd611C762BD;
        cfg.usdcUsdFeed = 0xfE4A8cc5b5B2366C1B58Bea3858e81843581b2F7;
        cfg.ethUsdFeed = 0xF9680D99D6C9589e2a93a78A04A279e509205945;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_NONE;
        cfg.creForwarder = 0x76c9cf548b4179F8901cda1f8623568b58215E62;
        cfg.ccipChainSelector = 4_051_577_828_743_386_545;
        cfg.swapRouter02 = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
        cfg.weth = 0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619;
        // Launch-deployed. CreateX is present, so these are Yearn's canonical addresses.
        // Live code is absent until the Yearn deploy script runs.
        cfg.vaultFactory = YEARN_FACTORY_311;
        cfg.tokenizedStrategy = TOKENIZED_STRATEGY_311;
    }

    function avalanche() internal pure returns (Config memory cfg) {
        cfg = _mainnet(43114, "avalanche");
        cfg.usdc = 0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E;
        cfg.aavePool = 0x794a61358D6845594F94dc1DB02A252b5b4814aD;
        cfg.aUsdc = 0x625E7708f30cA75bfd92586e17077590C60eb4cD;
        cfg.usdcUsdFeed = 0xF096872672F44d6EBA71458D74fe67F9a77a23B9;
        cfg.ethUsdFeed = 0x976B3D034E162d8bD72D6b9C989d545b839003b0;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_NONE;
        cfg.creForwarder = 0x76c9cf548b4179F8901cda1f8623568b58215E62;
        cfg.ccipChainSelector = 6_433_500_567_565_415_381;
        cfg.swapRouter02 = 0xbb00FF08d01D300023C629E8fFfFcb65A5a578cE;
        cfg.weth = 0x49D5c2BdFfac6CE2BFdB6640F4F80f226bc10bAB;
        cfg.vaultFactory = YEARN_FACTORY_311;
        cfg.tokenizedStrategy = TOKENIZED_STRATEGY_311;
    }

    function baseSepolia() internal pure returns (Config memory cfg) {
        cfg = _testnet(84532, "base-sepolia");
        cfg.usdc = 0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f;
        cfg.aavePool = 0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27;
        cfg.aUsdc = 0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC;
        cfg.usdcUsdFeed = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;
        cfg.ethUsdFeed = 0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_REAL;
        cfg.creForwarder = 0xF8344CFd5c43616a4366C34E3EEE75af79a74482;
        cfg.ccipChainSelector = 10_344_971_235_874_465_080;
        cfg.swapRouter02 = 0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4;
        cfg.weth = 0x4200000000000000000000000000000000000006;
    }

    function arbitrumSepolia() internal pure returns (Config memory cfg) {
        cfg = _testnet(421614, "arbitrum-sepolia");
        cfg.usdc = 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d;
        cfg.aavePool = 0xBfC91D59fdAA134A4ED45f7B584cAf96D7792Eff;
        cfg.aUsdc = 0x460b97BD498E1157530AEb3086301d5225b91216;
        cfg.usdcUsdFeed = 0x0153002d20B96532C639313c2d54c3dA09109309;
        cfg.ethUsdFeed = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;
        cfg.ethUsdStaleness = STALENESS_24H;
        cfg.sequencerMode = SEQUENCER_REAL;
        cfg.creForwarder = 0x76c9cf548b4179F8901cda1f8623568b58215E62;
        cfg.ccipChainSelector = 3_478_487_238_524_512_106;
        cfg.swapRouter02 = 0x101F443B4d1b059569D643917553c771E1b9663E;
        cfg.weth = 0x980B62Da83eFf3D4576C647993b0c1D7faf17c73;
    }

    function optimismSepolia() internal pure returns (Config memory cfg) {
        cfg = _testnet(11155420, "optimism-sepolia");
        cfg.usdc = 0x5fd84259d66Cd46123540766Be93DFE6D43130D7;
        cfg.aavePool = 0xb50201558B00496A145fE76f7424749556E326D8;
        cfg.aUsdc = 0xa818F1B57c201E092C4A2017A91815034326Efd1;
        cfg.usdcUsdFeed = 0x6e44e50E3cc14DD16e01C590DC1d7020cb36eD4C;
        cfg.ethUsdFeed = 0x61Ec26aA57019C486B10502285c5A3D4A4750AD7;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_REAL;
        cfg.creForwarder = 0x76c9cf548b4179F8901cda1f8623568b58215E62;
        cfg.ccipChainSelector = 5_224_473_277_236_331_295;
        cfg.swapRouter02 = 0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4;
        cfg.weth = 0x4200000000000000000000000000000000000006;
    }

    function ethereumSepolia() internal pure returns (Config memory cfg) {
        cfg = _testnet(11155111, "ethereum-sepolia");
        cfg.usdc = 0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8;
        cfg.aavePool = 0x6Ae43d3271ff6888e7Fc43Fd7321a503ff738951;
        cfg.aUsdc = 0x16dA4541aD1807f4443d92D26044C1147406EB80;
        cfg.usdcUsdFeed = 0xA2F78ab2355fe2f984D808B5CeE7FD0A93D5270E;
        cfg.ethUsdFeed = 0x694AA1769357215DE4FAC081bf1f309aDC325306;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_NONE;
        cfg.creForwarder = 0xF8344CFd5c43616a4366C34E3EEE75af79a74482;
        cfg.ccipChainSelector = 16_015_286_601_757_825_753;
        cfg.swapRouter02 = 0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E;
        cfg.weth = 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14;
    }

    function fuji() internal pure returns (Config memory cfg) {
        cfg = _testnet(43113, "avalanche-fuji");
        cfg.usdc = 0x5425890298aed601595a70AB815c96711a31Bc65;
        cfg.aavePool = 0x8B9b2AF4afB389b4a70A474dfD4AdCD4a302bb40;
        cfg.aUsdc = 0x9CFcc1B289E59FBe1E769f020C77315DF8473760;
        cfg.usdcUsdFeed = 0x97FE42a7E96640D932bbc0e1580c73E705A8EB73;
        cfg.ethUsdFeed = 0x86d67c3D38D2bCeE722E601025C25a575021c6EA;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_NONE;
        cfg.creForwarder = 0x76c9cf548b4179F8901cda1f8623568b58215E62;
        cfg.ccipChainSelector = 14_767_482_510_784_806_043;
        // WAVAX is not WETH and is not priced by ETH/USD.
        cfg.weth = address(0);
        cfg.forkOnly = true;
    }

    function amoy() internal pure returns (Config memory cfg) {
        cfg = _testnet(80002, "polygon-amoy");
        cfg.usdc = 0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582;
        cfg.usdcUsdFeed = 0x1b8739bB4CdF0089d07097A9Ae5Bd274b29C6F16;
        cfg.ethUsdFeed = 0xF0d50568e3A7e8259E16663972b11910F89BD8e7;
        cfg.ethUsdStaleness = STALENESS_1H;
        cfg.sequencerMode = SEQUENCER_NONE;
        cfg.creForwarder = 0x76c9cf548b4179F8901cda1f8623568b58215E62;
        cfg.ccipChainSelector = 16_281_711_391_670_634_445;
        // WPOL is not WETH and is not priced by ETH/USD.
        cfg.weth = address(0);
        cfg.forkOnly = true;
    }

    function _mainnet(uint256 chainId, string memory name) private pure returns (Config memory cfg) {
        cfg.chainId = chainId;
        cfg.name = name;
        cfg.usdcUsdStaleness = STALENESS_24H;
        cfg.allowedFeeTier = 500;
        cfg.timelock48Delay = 172_800;
        cfg.timelock72Delay = 259_200;
        cfg.mainnet = true;
    }

    function _testnet(uint256 chainId, string memory name) private pure returns (Config memory cfg) {
        cfg.chainId = chainId;
        cfg.name = name;
        cfg.usdcUsdStaleness = STALENESS_24H;
        cfg.allowedFeeTier = 500;
        cfg.timelock48Delay = 60;
        cfg.timelock72Delay = 60;
        cfg.mainnet = false;
    }
}
