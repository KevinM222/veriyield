# ChainConfig

Draft schema for the multichain launch. One audited VeriYield bytecode deploys on every listed EVM chain. Only constructor arguments change. Solana (`svm`) is out of this document.

`ChainConfig.forChain(chainId)` is the source of the addresses below. `BaseConstants` stays the Base mainnet launch-number library (deposit cap, fee bounds, report interval). Production contracts take those addresses as immutables. They do not hardcode Base.

Every address in the tables was checked with `eth_getCode` or `eth_call` (`description()`, `symbol()`, `UNDERLYING_ASSET_ADDRESS()`, `getReserveData`) on 2026-12-30. A zero code size is recorded as missing. Nothing here is a live deploy.

## Struct

```text
ChainConfig.Config
  chainId                 uint256
  name                    string
  usdc                    address     native Circle USDC, or the verified testnet USDC
  aavePool                address
  aUsdc                   address
  usdcUsdFeed             address
  usdcUsdStaleness        uint256     seconds
  ethUsdFeed              address
  ethUsdStaleness         uint256     seconds
  sequencerMode           uint8       1 = REAL, 0 = NONE
  sequencerFeed           address     zero when sequencerMode is NONE
  creForwarder            address     production KeystoneForwarder
  ccipChainSelector       uint64
  swapRouter02            address     Uniswap v3 SwapRouter02
  allowedFeeTiers         uint24[]    default [500]
  weth                    address     WETH priced by ETH/USD. Zero when that chain has no WETH.
  vaultFactory            address     Yearn V3.1.1 factory. Canonical on all six mainnets. Launch-deployed on Optimism and Polygon.
  tokenizedStrategy       address     Yearn TokenizedStrategy v3.1.1. Canonical on all six mainnets. Launch-deployed on Optimism and Polygon.
  timelock48Delay         uint256     mainnet 172800, testnet 60
  timelock72Delay         uint256     mainnet 259200, testnet 60
  mainnet                 bool
  forkOnly                bool        true when a required protocol or feed is missing
  nativeSymbol            string
```

`sequencerMode = REAL` keeps the L2 sequencer-uptime check and the one-hour grace. `NONE` skips that check and still applies the USDC/USD staleness and depeg band.

Mainnet timelock floors stay on chain: TL48 `minDelay` 172800, TL72 `minDelay` 259200. Testnet may deploy 60 second delays. The owner Safe is a deploy-time parameter. It is never stored in ChainConfig.

## Sequencer mode

| Chain | chainId | sequencerMode | Sequencer feed |
| --- | --- | --- | --- |
| Ethereum | 1 | NONE | none |
| Base | 8453 | REAL | `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433` |
| Arbitrum One | 42161 | REAL | `0xFdB631F5EE196F0ed6FAa767959853A9F217697D` |
| OP Mainnet | 10 | REAL | `0x371EAD81c9102C9BF4874A9075FFFf170F2Ee389` |
| Polygon | 137 | NONE | none |
| Avalanche | 43114 | NONE | none |
| Base Sepolia | 84532 | REAL on a live L2, testnet bypass today | Base Sepolia has no official sequencer feed |
| Arbitrum Sepolia | 421614 | REAL | testnet feed if present, otherwise bypass |
| OP Sepolia | 11155420 | REAL | testnet feed if present, otherwise bypass |
| Ethereum Sepolia | 11155111 | NONE | none |
| Avalanche Fuji | 43113 | NONE | none |
| Polygon Amoy | 80002 | NONE | none |

## Mainnet addresses

| Field | Ethereum | Base | Arbitrum | Optimism | Polygon | Avalanche |
| --- | --- | --- | --- | --- | --- | --- |
| USDC | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` | `0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85` | `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359` | `0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E` |
| Aave pool | `0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2` | `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` | `0x794a61358D6845594F94dc1DB02A252b5b4814aD` | `0x794a61358D6845594F94dc1DB02A252b5b4814aD` | `0x794a61358D6845594F94dc1DB02A252b5b4814aD` | `0x794a61358D6845594F94dc1DB02A252b5b4814aD` |
| aUSDC | `0x98C23E9d8f34FEFb1B7BD6a91B7FF122F4e16F5c` | `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` | `0x724dc807b04555b71ed48a6896b6F41593b8C637` | `0x38d693ce1df5aadf7bc62595a37d667ad57922e5` | `0xA4D94019934D8333Ef880ABFFbF2FDd611C762BD` | `0x625E7708f30cA75bfd92586e17077590C60eb4cD` |
| USDC/USD | `0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6` | `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B` | `0x50834F3163758fcC1Df9973b6e91f0F0F0434aD3` | `0x16a9FA2FDa030272Ce99B29CF780dFA30361E0f3` | `0xfE4A8cc5b5B2366C1B58Bea3858e81843581b2F7` | `0xF096872672F44d6EBA71458D74fe67F9a77a23B9` |
| ETH/USD | `0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419` | `0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70` | `0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612` | `0x13e3Ee699D1909E989722E753853AE30b17e08c5` | `0xF9680D99D6C9589e2a93a78A04A279e509205945` | `0x976B3D034E162d8bD72D6b9C989d545b839003b0` |
| SwapRouter02 | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0x2626664c2603336E57B271c5C0b26F421741e481` | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0xbb00FF08d01D300023C629E8fFfFcb65A5a578cE` |
| WETH | `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` | `0x4200000000000000000000000000000000000006` | `0x82aF49447D8a07e3bd95BD0d56f35241523fBab1` | `0x4200000000000000000000000000000000000006` | `0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619` | `0x49D5c2BdFfac6CE2BFdB6640F4F80f226bc10bAB` |
| CRE forwarder | `0x0b93082D9b3C7C97fAcd250082899BAcf3af3885` | `0xF8344CFd5c43616a4366C34E3EEE75af79a74482` | `0xF8344CFd5c43616a4366C34E3EEE75af79a74482` | `0xF8344CFd5c43616a4366C34E3EEE75af79a74482` | `0x76c9cf548b4179F8901cda1f8623568b58215E62` | `0x76c9cf548b4179F8901cda1f8623568b58215E62` |
| CCIP selector | `5009297550715157269` | `15971525489660198786` | `4949039107694359620` | `3734403246176062136` | `4051577828743386545` | `6433500567565415381` |
| Yearn V3.1.1 factory | present | present | present | launch-deployed | launch-deployed | present |

Optimism and Polygon mainnet still have no live Yearn V3.1.1 code. `ChainConfig` points both chains at the canonical factory `0x311de24e48C360B9A7765E7aB7eCDBABCd27B134` and TokenizedStrategy `0x3110D1Eec90f0651C18e75AD37711A8777342504`. The launch package deploys Yearn's published CreateX payloads to those addresses. Coverage `yearn` stays false until that deploy lands. Fork tests deploy the published bytecode, match the runtime byte for byte, and run the mainnet launch path.

USDC/USD staleness defaults to heartbeat plus one hour. Base USDC/USD stays 90,000 seconds, the window already measured in `M3_REPORT.md`. Other chains use the same 90,000 second window unless a later heartbeat measurement shortens it. ETH/USD uses 3,600 + 1,800 seconds on L2s that publish a one-hour heartbeat, and 90,000 seconds where the published heartbeat is 24 hours. The trading strategy stores those windows as constructor limits.

## Testnet addresses

| Field | Base Sepolia | Arbitrum Sepolia | OP Sepolia | Ethereum Sepolia | Fuji | Amoy |
| --- | --- | --- | --- | --- | --- | --- |
| chainId | 84532 | 421614 | 11155420 | 11155111 | 43113 | 80002 |
| USDC | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` | `0x5fd84259d66Cd46123540766Be93DFE6D43130D7` | `0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8` | `0x5425890298aed601595a70AB815c96711a31Bc65` | `0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582` |
| Aave pool | `0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27` | `0xBfC91D59fdAA134A4ED45f7B584cAf96D7792Eff` | `0xb50201558B00496A145fE76f7424749556E326D8` | `0x6Ae43d3271ff6888e7Fc43Fd7321a503ff738951` | `0x8B9b2AF4afB389b4a70A474dfD4AdCD4a302bb40` | **missing** |
| aUSDC | `0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC` | `0x460b97BD498E1157530AEb3086301d5225b91216` | `0xa818F1B57c201E092C4A2017A91815034326Efd1` | `0x16dA4541aD1807f4443d92D26044C1147406EB80` | `0x9CFcc1B289E59FBe1E769f020C77315DF8473760` | **missing** |
| USDC/USD | `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` | `0x0153002d20B96532C639313c2d54c3dA09109309` | `0x6e44e50E3cc14DD16e01C590DC1d7020cb36eD4C` | `0xA2F78ab2355fe2f984D808B5CeE7FD0A93D5270E` | `0x97FE42a7E96640D932bbc0e1580c73E705A8EB73` | `0x1b8739bB4CdF0089d07097A9Ae5Bd274b29C6F16` |
| ETH/USD | `0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1` | `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` | `0x61Ec26aA57019C486B10502285c5A3D4A4750AD7` | `0x694AA1769357215DE4FAC081bf1f309aDC325306` | `0x86d67c3D38D2bCeE722E601025C25a575021c6EA` | `0xF0d50568e3A7e8259E16663972b11910F89BD8e7` |
| SwapRouter02 | `0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4` | `0x101F443B4d1b059569D643917553c771E1b9663E` | `0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4` | `0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E` | **missing** | **missing** |
| WETH / wrapped | `0x4200000000000000000000000000000000000006` | `0x980B62Da83eFf3D4576C647993b0c1D7faf17c73` | `0x4200000000000000000000000000000000000006` | `0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14` | zero (WAVAX is not WETH) | zero (WPOL is not WETH) |
| CRE forwarder | `0xF8344CFd5c43616a4366C34E3EEE75af79a74482` | `0x76c9cf548b4179F8901cda1f8623568b58215E62` | `0x76c9cf548b4179F8901cda1f8623568b58215E62` | `0xF8344CFd5c43616a4366C34E3EEE75af79a74482` | `0x76c9cf548b4179F8901cda1f8623568b58215E62` | `0x76c9cf548b4179F8901cda1f8623568b58215E62` |
| CCIP selector | `10344971235874465080` | `3478487238524512106` | `5224473277236331295` | `16015286601757825753` | `14767482510784806043` | `16281711391670634445` |
| Yearn V3.1.1 | missing | missing | missing | missing | missing | missing |

Yearn is absent on every listed testnet. Testnet stacks use `TestnetVault` and a testnet Aave strategy.

## Amoy and Fuji, checked first

Checked 2026-12-30.

### Polygon Amoy (80002)

RPC: `https://polygon-amoy-bor-rpc.publicnode.com` (`eth_chainId` = 80002).

| Check | Result |
| --- | --- |
| Circle USDC `0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582` | code present, `symbol()` = USDC, `decimals()` = 6 |
| Aave v3 pool | **missing**. Canonical mainnet pool and Sepolia pool have no code. Aave address book has no Amoy market. |
| Uniswap v3 SwapRouter02 / factory | **missing**. Canonical router, factory, and the Mumbai SDK router have no code. |
| USDC/USD `0x1b8739bB4CdF0089d07097A9Ae5Bd274b29C6F16` | code present, `description()` = `USDC / USD`, latest answer 0.99975 |
| ETH/USD `0xF0d50568e3A7e8259E16663972b11910F89BD8e7` | code present, `description()` = `ETH / USD` |
| CRE KeystoneForwarder | code present |
| Yearn V3.1.1 | missing |

Amoy is **fork-only**. Aave and Uniswap are absent, so a full deposit / allocate / withdraw / trade path cannot run against live Amoy protocols. The oracle hook can still be forked for the NONE sequencer mode and the USDC/USD staleness check.

### Avalanche Fuji (43113)

RPC: `https://avalanche-fuji-c-chain-rpc.publicnode.com` (`eth_chainId` = 43113).

| Check | Result |
| --- | --- |
| USDC `0x5425890298aed601595a70AB815c96711a31Bc65` | code present |
| Aave v3 pool `0x8B9b2AF4afB389b4a70A474dfD4AdCD4a302bb40` | code present. `getReserveData(USDC)` returns aToken `0x9CFcc1B289E59FBe1E769f020C77315DF8473760` |
| aUSDC | code present |
| Uniswap v3 SwapRouter02 / factory | **missing**. Avalanche mainnet router, factory, and the canonical router have no code on Fuji. |
| USDC/USD `0x97FE42a7E96640D932bbc0e1580c73E705A8EB73` | code present, `description()` = `USDC / USD`, latest answer 0.99983 |
| ETH/USD `0x86d67c3D38D2bCeE722E601025C25a575021c6EA` | code present, `description()` = `ETH / USD` |
| CRE KeystoneForwarder | code present |
| Yearn V3.1.1 | missing |

Fuji is **fork-only** for the trading strategy. Aave deposit, allocate, and withdraw can run on a Fuji fork. The Uniswap oracle/slippage path cannot, because SwapRouter02 has no code.

## Launch numbers that stay the same

- Mainnet deposit cap: 50,000 USDC
- Mainnet TL48 / TL72 floors: 172800 / 259200
- Testnet delay: 60 seconds
- Default performance fee: 800 bps, cap 2,500 bps
- Owner Safe: constructor parameter, code present, `getThreshold() >= 2`
- Guardian, two-key allocator add, two-key shutdown: unchanged

See [DEPLOYMENT_MANIFEST.md](./DEPLOYMENT_MANIFEST.md) for the JSON index CRE and the app read.
