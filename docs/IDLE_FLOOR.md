# Idle floor and strategy cap

Mainnet launch defaults are now a 0 idle floor and a 100% strategy cap. The deploy config can still set `minIdle` and `minIdleBps`. `capAbs` is the 50,000 USDC deposit cap, so a full vault can be fully invested. The epoch move cap stays 2,500 bps per 24 hours and the cooldown stays 1 hour.

There is no idle buffer. Withdrawals use the default queue and pull the Aave strategy. Available liquidity on Aave is what makes that withdrawal succeed.

## Where the old floor lived

Line numbers are this branch.

| Area | Location |
| --- | --- |
| Defaults | `contracts/src/libraries/BaseConstants.sol:28` `MIN_IDLE`, `:29` `AAVE_CAP_ABS`, `:36` `AAVE_CAP_BPS`, `:38` `MIN_IDLE_BPS` |
| Guard | `contracts/src/AllocatorGuard.sol:123` constructor floor, `:152` `bootstrapMinIdleBps`, `:193` `IdleFloor` check |
| Launch | `contracts/src/launch/VeriYieldLaunch.sol:73-74` default config, `:256` vault minimum idle, queue setup beside `add_strategy` |
| Assertions | `contracts/src/launch/PostDeployAssertions.sol:70` default queue, `:72` minimum idle, `:166-167` caps, `:172` `minIdleBps` |
| Keeper | `contracts/src/testnet/TestnetKeeper.sol:178` floor from `guard.minIdleBps()` |
| CRE adapter | `contracts/src/VeriYieldCreRebalancerAdapter.sol:488` idle floor preflight |
| Scripts | `contracts/script/DeployFork.s.sol:52-53`, `contracts/script/VerifyLiveSepolia.s.sol` live v1 floor is 0, `contracts/script/PrepareV2Keeper.s.sol:314` |
| Tests | `contracts/test/Launch.t.sol`, `contracts/test/FullInvest.t.sol`, `contracts/test/AllocatorGuard.t.sol`, `contracts/test/TestnetKeeper.t.sol`, `contracts/test/Invariants.t.sol:106` |
| Docs | `docs/MAINNET_READINESS.md`, `docs/V2_KEEPER.md`, `contracts/README.md`, this file |

## Monitor pin values

A monitor for a fresh mainnet launch should expect:

| Limit | Value |
| --- | --- |
| `capBps` | 10000 |
| `minIdleBps` | 0 |
| `capAbs` | 50000000000 (50,000 USDC) |
| `epochMoveBps` | 2500 |
| `cooldown` | 3600 |
| performance fee default | 800 bps |
| performance fee cap | 2500 bps |

The Chainlink monitor pins v1 `allocatorExpected` at `capBps` 10000 and `minIdleBps` 0 in `cre/peg-rate-verification/config.sepolia.json`, matching the live v1 guard after the 31 Dec 2026 setParams. The v2 pin in `config.sepolia-v2.json` stays at `capBps` 8000 and `minIdleBps` 2000, matching the live v2 guard. A fresh mainnet launch with `capBps` 10000 and `minIdleBps` 0 matches the v1 pin and is looser than the v2 pin.
