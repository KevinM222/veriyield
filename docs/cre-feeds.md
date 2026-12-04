# CRE monitor: feed and contract sources

Every address the mainnet monitor reads, with the page it was verified against on 2 Dec 2026 (America/New_York). The machine-readable copy is `cre/peg-rate-verification/config.simulation.json` (each entry has a `source`). Re-check everything with:

```bash
cd cre/peg-rate-verification && npm run verify:sources
```

That script fetches the same reference-data JSON that the Chainlink docs address pages load (`https://reference-data-directory.vercel.app/feeds-<network>.json`), the L2 sequencer feeds page, and the official Aave address book, and fails on any mismatch in address, decimals or heartbeat.

## Chainlink price feeds

Max age is heartbeat + 3600s margin. The band is a sanity range: for USDC/USD it is the peg band (failure = **critical**); for ETH, POL and AVAX it only catches broken data (failure = warning).

| Chain | Pair | Proxy | Decimals | Heartbeat | Max age | Band | Source (docs network, reference-data path) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Ethereum (1) | USDC/USD | `0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6` | 8 | 82800s | 86400s | 0.98–1.02 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=ethereum) mainnet, path usdc-usd |
| Ethereum (1) | ETH/USD | `0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419` | 8 | 3600s | 7200s | 100–100000 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=ethereum) mainnet, path eth-usd |
| Base (8453) | USDC/USD | `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B` | 8 | 86400s | 90000s | 0.98–1.02 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=base) ethereum-mainnet-base-1, path usdc-usd |
| Base (8453) | ETH/USD | `0x50015f8b17fb2C290Dde41fDc246ed0dcEE93a8b` | 8 | 1200s | 4800s | 100–100000 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=base) ethereum-mainnet-base-1, path eth-usd-shared-svr-2 |
| Arbitrum (42161) | USDC/USD | `0x50834F3163758fcC1Df9973b6e91f0F0F0434aD3` | 8 | 255s | 3855s | 0.98–1.02 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=arbitrum) ethereum-mainnet-arbitrum-1, path usdc-usd |
| Arbitrum (42161) | ETH/USD | `0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612` | 8 | 1755s | 5355s | 100–100000 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=arbitrum) ethereum-mainnet-arbitrum-1, path eth-usd |
| OP Mainnet (10) | USDC/USD | `0x16a9FA2FDa030272Ce99B29CF780dFA30361E0f3` | 8 | 86400s | 90000s | 0.98–1.02 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=optimism) ethereum-mainnet-optimism-1, path usdc-usd |
| OP Mainnet (10) | ETH/USD | `0x13e3Ee699D1909E989722E753853AE30b17e08c5` | 8 | 1200s | 4800s | 100–100000 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=optimism) ethereum-mainnet-optimism-1, path eth-usd |
| Polygon (137) | USDC/USD | `0xfE4A8cc5b5B2366C1B58Bea3858e81843581b2F7` | 8 | 27s | 3627s | 0.98–1.02 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=polygon) matic-mainnet, path usdc-usd |
| Polygon (137) | ETH/USD | `0xF9680D99D6C9589e2a93a78A04A279e509205945` | 8 | 27s | 3627s | 100–100000 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=polygon) matic-mainnet, path eth-usd |
| Polygon (137) | POL/USD | `0xAB594600376Ec9fD91F8e885dADF0CE036862dE0` | 8 | 27s | 3627s | 0.01–100 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=polygon) matic-mainnet, path matic-usd |
| Avalanche (43114) | USDC/USD | `0xF096872672F44d6EBA71458D74fe67F9a77a23B9` | 8 | 86400s | 90000s | 0.98–1.02 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=avalanche) avalanche-mainnet, path usdc-usd |
| Avalanche (43114) | ETH/USD | `0x976B3D034E162d8bD72D6b9C989d545b839003b0` | 8 | 86400s | 90000s | 100–100000 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=avalanche) avalanche-mainnet, path eth-usd |
| Avalanche (43114) | AVAX/USD | `0x0A77230d17318075983913bC2145DB16C7366156` | 8 | 120s | 3720s | 0.5–10000 | [docs](https://docs.chain.link/data-feeds/price-feeds/addresses?network=avalanche) avalanche-mainnet, path avax-usd |

Notes:
- Standard (non-SVR-only) proxies with 8 decimals are used everywhere. On Base there is no plain `eth-usd` path; the ETH/USD proxy is the one listed on the "Shared SVR" row (`eth-usd-shared-svr-2`, 8 decimals), the same proxy the dashboard already uses.
- On Polygon the native token feed is listed as "MATIC / USD" (path `matic-usd`); it prices POL and is labeled POL/USD here.
- Polygon feeds list a 27s heartbeat and Arbitrum USDC/USD 255s; with the 1h margin and finalized-block reads they passed in every simulation run, but a long quiet period could raise a freshness **warning** there first.

## L2 sequencer uptime feeds

Answer 0 = up, 1 = down, anything else = invalid. A sequencer that came back up less than 3600s ago fails (grace period). Failure = **critical**.

| Chain | Feed | Source |
| --- | --- | --- |
| Base | `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433` | [L2 sequencer feeds](https://docs.chain.link/data-feeds/l2-sequencer-feeds) |
| Arbitrum | `0xFdB631F5EE196F0ed6FAa767959853A9F217697D` | [L2 sequencer feeds](https://docs.chain.link/data-feeds/l2-sequencer-feeds) |
| OP Mainnet | `0x371EAD81c9102C9BF4874A9075FFFf170F2Ee389` | [L2 sequencer feeds](https://docs.chain.link/data-feeds/l2-sequencer-feeds) |

## Aave V3 USDC supply rate

`AaveProtocolDataProvider.getReserveData(USDC).liquidityRate` (ray), compounded per second into an APY; sanity band 0–25%. Failure = warning. This is Aave's rate, not a VeriYield vault figure.

| Chain | Pool data provider | USDC (native) | Source |
| --- | --- | --- | --- |
| Ethereum | `0x0a16f2FCC0D44FaE41cc54e079281D84A363bECD` | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | [AaveV3Ethereum.sol](https://github.com/bgd-labs/aave-address-book/blob/main/src/AaveV3Ethereum.sol) (AAVE_PROTOCOL_DATA_PROVIDER, USDC_UNDERLYING) |
| Base | `0x0F43731EB8d45A581f4a36DD74F5f358bc90C73A` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | [AaveV3Base.sol](https://github.com/bgd-labs/aave-address-book/blob/main/src/AaveV3Base.sol) (AAVE_PROTOCOL_DATA_PROVIDER, USDC_UNDERLYING) |
| Arbitrum | `0x243Aa95cAC2a25651eda86e80bEe66114413c43b` | `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` | [AaveV3Arbitrum.sol](https://github.com/bgd-labs/aave-address-book/blob/main/src/AaveV3Arbitrum.sol) (AAVE_PROTOCOL_DATA_PROVIDER, USDCn_UNDERLYING) |
| OP Mainnet | `0x243Aa95cAC2a25651eda86e80bEe66114413c43b` | `0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85` | [AaveV3Optimism.sol](https://github.com/bgd-labs/aave-address-book/blob/main/src/AaveV3Optimism.sol) (AAVE_PROTOCOL_DATA_PROVIDER, USDCn_UNDERLYING) |
| Polygon | `0x243Aa95cAC2a25651eda86e80bEe66114413c43b` | `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359` | [AaveV3Polygon.sol](https://github.com/bgd-labs/aave-address-book/blob/main/src/AaveV3Polygon.sol) (AAVE_PROTOCOL_DATA_PROVIDER, USDCn_UNDERLYING) |
| Avalanche | `0x243Aa95cAC2a25651eda86e80bEe66114413c43b` | `0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E` | [AaveV3Avalanche.sol](https://github.com/bgd-labs/aave-address-book/blob/main/src/AaveV3Avalanche.sol) (AAVE_PROTOCOL_DATA_PROVIDER, USDC_UNDERLYING) |

## Multicall3

Each chain's reads go through one `aggregate3` call on Multicall3 `0xcA11bde05977b3631167028862bE2a173976CA11` (https://github.com/mds1/multicall3; contract code confirmed on each chain's public RPC). CRE allows 15 EVM reads per execution (`cre workflow limits export` → `ChainRead.CallLimit`); batching keeps the monitor at 6 reads instead of ~45, and `allowFailure: true` means one bad feed cannot hide the others. The same address is used on Base Sepolia (code confirmed via `https://sepolia.base.org`), where the 14 vault/strategy/feed reads, 31 governance reads and 13 flow-reconciliation reads are three `aggregate3` calls (3 of 15 reads).

## Base Sepolia (target `sepolia-settings`)

Read from `contracts/deployments/base-sepolia.json` (the Vault bot's committed live manifest, PR #40); `config.test.ts` fails if `config.sepolia.json` drifts from it.

| Item | Address |
| --- | --- |
| USDC/USD feed (8 decimals, 86400s heartbeat) | `0xd30e2101a97dcbaebcbc04f14c3f624e67a35165` |
| TestnetVault | `0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2` |
| Asset (Aave mock USDC, 6 decimals) | `0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f` |
| Strategy (`vault-strategy-wiring`, `vault-backing`) | `0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd` |
| OracleDepositHook (reference only, not read) | `0x0f7e0f9725e1c7f30def1b30a55a39385dce1b33` |
| aUSDC (`vault-strategy-wiring`; `balanceOf(strategy)` for accrual) | `0x10f1a9d11cdf50041f3f8cb7191cbe2f31750acc` |

Governance contracts (all from the same manifest; read by the 11 governance checks via a second Multicall3 call):

| Item | Address |
| --- | --- |
| Guardian module (`GuardianModule.sol`) | `0x1f4ca4499d382624f80c6cbb8670f9ceee1b8b1c` |
| Guardian (the module's `guardian()`) | `0xb1d573af3cd813530858e675a977dc9d29e51d89` |
| Allocator guard (`AllocatorGuard.sol`) | `0xc0ce57d45b5028fa982ddd9683069f5830b711e5` |
| Allocator | `0x269ff19bf193af132ce31f906c94febb25383a4c` |
| Reporter (`Reporter.sol`) | `0x57be0545518ea564dee1e359719e7541fd701c3a` |
| Role manager | `0xe060e40be440690a3e5c75d2aaaf714740985132` |
| Timelock 48h / 72h | `0x2e4ef8b0c529e67d14ff08d324c2b3abe5fe643f` / `0xebfa105406cf8856a2a7147cf4e1f13350261c8e` |

Governance functions read (all view): hook `VAULT`, `GUARDIAN_MODULE`, `TIMELOCK`, `cap`, `launchUnpaused`, `pausedUntil`, `available_deposit_limit` (OracleDepositHook.sol); guardian module `VAULT`, `TIMELOCK_48`, `TIMELOCK_72`, `guardian`, `hook`, `hookSet`, `closed`, `twoKeyShutdown`, `shutdownAt`, `shutdownConfirmed` (GuardianModule.sol); allocator guard `VAULT`, `GUARDIAN_MODULE`, `TIMELOCK`, `allocators`, `configs`, `epochMoveBps`, `cooldown`, `minIdleBps` (AllocatorGuard.sol); reporter `VAULT` (Reporter.sol); vault `strategies`, `deposit_hook`, `role_manager`, `totalAssets`, `totalIdle` (TestnetVault.sol).

Functions read on Sepolia: vault `asset`, `totalAssets`, `totalSupply`, `isShutdown`, `strategy`, `totalIdle`, `totalDebt` (TestnetVault.sol); strategy `totalAssets`, `aToken`, `vault` (TestnetDirectAaveStrategy.sol); ERC20 `balanceOf` on the mock USDC (vault cash) and aUSDC (strategy position).

No sequencer uptime feed exists on Base Sepolia, so there is no sequencer check there.

## Solana (profile `solana`, target `solana-settings`)

| Item | Value | Source |
| --- | --- | --- |
| SOL / USD price account (Transmissions) | `CH31Xns5z3M1cTAbKW34jcxPPciazARpijcHj9rxtemt` (8 decimals, 180 s heartbeat) | https://reference-data-directory.vercel.app/feeds-solana-mainnet.json (path `sol-usd`) |
| Store program (owner of the price account) | `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny` | https://docs.chain.link/data-feeds/solana/using-data-feeds-solana |
| Ethereum SOL / USD proxy used for the cross-check | `0x4ffC43a60e009B551865A93d232E33Fce9f01507` (8 decimals, 86,400 s heartbeat) | https://reference-data-directory.vercel.app/feeds-mainnet.json (path `sol-usd`) |

There is **no USDC / USD feed on Solana mainnet**. Full list, layout, caveats and the Solana-bot integration design:
[chainlink-solana-feeds.md](chainlink-solana-feeds.md). Cross-chain design notes: [chainlink-ccip-design.md](chainlink-ccip-design.md).

## Not included

- **Robinhood Chain**: not in this monitor. It is not one of the six chains here, the CRE tenant chain list (`cre workflow supported-chains`) shows only `robinhood-testnet`, and the earlier feed audit found no standard Chainlink feed set for it.
- **Sequencer feeds on Ethereum, Polygon, Avalanche**: none exist (not rollups with a Chainlink sequencer feed).
- **Chainlink Data Streams**: not used (feasibility, cost and credentials: [chainlink-ccip-design.md](chainlink-ccip-design.md), section 7). Streams are pulled from the Data Streams API with subscription credentials, which this simulation-only, no-secrets workflow deliberately does not hold. The on-chain Data Feeds above cover the same assets.
- **Aave on Base Sepolia**: the vault uses Aave's testnet mock USDC; there is no APY check on Sepolia.
