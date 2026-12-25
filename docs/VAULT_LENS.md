# VaultLens

Read-only on-chain view for the dashboard. Replace the preview APY line and the preview Chainlink sentence with these calls. Do not invent a number when a flag says the read failed.

Contracts, AGPL-3.0, no owner:

| Contract | Role |
| --- | --- |
| `VaultLens` | No state-changing functions. `snapshot`, `apy`, `userView`. Existing signatures are unchanged. |
| `VaultEdgeLens` | No state-changing functions. Dust and epoch quotes: `quoteDeposit`, `quoteMint`, `quoteRedeem`, `minDepositForNonZero`, `epochBudget`. |
| `PpsCheckpoint` | Permissionless price-per-share history. The only write is `record(vault)`. |

ABIs are plain JSON arrays:

- `contracts/abi/VaultLens.json`
- `contracts/abi/VaultEdgeLens.json`
- `contracts/abi/PpsCheckpoint.json`

`VaultLens` is constructed with the checkpoint address. That address is immutable. A zero checkpoint makes `apy` return "no rate" and leaves `snapshot` working.

Every external read is capped at 250,000 gas. A revert, an out-of-gas component, or dirty ABI padding becomes `false` and zeros. The lens call itself still returns. Give the `eth_call` at least 8,000,000 gas.

Asset amounts are raw token units. This USDC vault uses 6 decimals. `pricePerShare` is in that same scale: `1_000_000` is one USDC per share. It is not a 1e18 wad.

## Why APY is a checkpoint, not the profit-unlock rate

`apy(vault)` is a realized simple annualization of `pricePerShare()`. It does not read an off-chain series and it does not use Yearn's `profitUnlockingRate`.

The live Base Sepolia vault is `TestnetVault`. A report is booked into the share price immediately. That vault does not implement `profitUnlockingRate`, `fullProfitUnlockDate`, or `profitMaxUnlockTime`. An APY derived from the unlock rate would be "no data" on the only vault the dashboard can read today.

On a Yearn VaultV3 the unlock rate is the profit already reported and still vesting, in shares per second. It falls to zero between reports while Aave is still accruing, and it does not show a loss that has already changed the share price.

`PpsCheckpoint.record(vault)` stores the vault's own `pricePerShare()` and `decimals()`. Anyone can call it, including a keeper. It stores at most once per 12 hours (`MIN_SPACING`, the same pace as `Reporter`) and keeps 16 points (`CAPACITY`). It does not accept a caller-supplied price. `TestnetKeeper` is unchanged; a keeper transaction can add a separate `record` call, or any address can.

`apy` uses the oldest stored point and the newest. Until there are two points at least 12 hours apart, or the math does not fit in `int256`, the rate is not a number.

## `apy(vault)`

Returns `ApyView`:

| Field | Meaning |
| --- | --- |
| `apyWad` | Signed wad. `1e18` is +100% per year. `-1e18` is -100% per year. Truncates toward zero. |
| `sufficient` | `false`: ignore `apyWad` (it is 0). There is no rate. `true` and `apyWad == 0`: the share price was flat. That zero is real. |
| `method` | `0` (`APY_NONE`) or `1` (`APY_CHECKPOINT`). Only trust `apyWad` when `method` is 1 and `sufficient` is true. |
| `points` | How many checkpoints are stored (0..16). |
| `ppsThen`, `ppsNow` | Share prices at the two ends, vault scale. |
| `startedAt`, `endedAt`, `elapsed` | Unix seconds of that window. |
| `ppsDecimals` | `decimals()` stored with the series. |

`quoteApy(ppsThen, ppsNow, elapsed)` is the same formula with no vault. A doubled share price over 365 days is `+1e18`. A price that falls by half over 365 days is `-0.5e18`. A total loss over 365 days is `-1e18`.

`snapshot` still returns `unlockKnown`, `profitUnlockingRate`, `fullProfitUnlockDate`, and `profitMaxUnlockTime` when the vault implements all three. Those fields are not an APY. On the live Sepolia vault `unlockKnown` is false and the three numbers are 0.

## `snapshot(vault)`

One call. Components are discovered, not passed:

- Hook: `vault.deposit_hook()`, and only if that hook's `VAULT()` is this vault.
- Feed and sequencer: `priceFeed()` and `sequencerFeed()` on that hook.
- Strategies: `get_default_queue()`, or `strategy()` on `TestnetVault`.
- Guard and reporter: `role_manager().ALLOCATOR_GUARD()` and `REPORTER()`, and only if that contract's `vault()` is this vault and the guard or reporter `VAULT()` matches.

| Field | Meaning |
| --- | --- |
| `vaultOk` | `totalAssets`, `totalSupply`, `pricePerShare`, and `decimals` all decoded. |
| `asset` | Vault asset. Zero if the read failed. |
| `totalAssets`, `totalSupply`, `pricePerShare`, `decimals` | Vault totals. `pricePerShare` is vault scale. |
| `depositLimit`, `depositLimitKnown`, `depositLimitRemaining` | Hook `cap()` when the hook is bound. Otherwise the vault's `deposit_limit()`. Remaining is `cap - totalAssets` when the cap is larger. |
| `maxDeposit`, `maxDepositKnown` | `maxDeposit(address(0))`. This is what the vault would accept right now, after pause, cap, stale feed, and shutdown. |
| `launchCap` | `50_000e6`. The mainnet launch cap (`LAUNCH_CAP`). Same on Sepolia. |
| `launchRemaining` | `launchCap - totalAssets` when `vaultOk` and assets are under the cap. Otherwise 0. A zero with `vaultOk == false` means unknown, not "the cap is full". |
| `idle`, `deployed` | `totalIdle()` and `totalDebt()`. |
| `balancesKnown`, `balancesMatch` | Both reads succeeded, and `idle + deployed == totalAssets`. |
| `vaultMinimumIdle`, `vaultMinimumKnown` | Vault `minimum_total_idle()`. |
| `guardIdleFloor` | `totalAssets * guard.minIdleBps / 10_000`. The guard's 20% floor (`minIdleBps` is 2000 unless governance changed it). |
| `bindingIdleFloor` | The larger of the vault minimum and the guard floor. |
| `idleFloorKnown`, `aboveIdleFloor` | Known only when balances and the vault minimum were read. `aboveIdleFloor` is `idle >= bindingIdleFloor`. |
| `strategies` | Up to 10 rows. See below. |
| `strategiesKnown` | The queue or the single `strategy()` was read. A row can still have `ok == false`. |
| `lastReport`, `lastReportKnown` | Newest timestamp found on a strategy's `last_report` or on `Reporter.lastReport` / `lastVaultReport`. |
| `reporter`, `reporterOk` | Reporter pinned on the role manager. |
| `unlockKnown` and the three profit-unlock fields | Present only when all three Yearn getters exist. Not an APY. |
| `shutdown`, `shutdownKnown` | `isShutdown()`. Do not treat `shutdown == false` as "open" when `shutdownKnown` is false. |
| `hook`, `hookOk` | Bound deposit hook. `hookOk` also means `launchUnpaused` and `pausedUntil` were read. |
| `launchUnpaused`, `pausedUntil` | Launch pause and guardian pause expiry. `pausedUntil == 0` means no guardian pause. |
| `sequencerOk` | Same sequencer checks as `OracleDepositHook` (answer 0, started, grace elapsed). |
| `feed` | Chainlink round. See below. |
| `depositAvailable` | True only when `depositReason` is OK. |
| `depositReason` | `uint8` code below. |
| `guard` | Allocator guard epoch and cooldown. See below. |

### Strategy row

| Field | Meaning |
| --- | --- |
| `strategy` | Address from the queue or `strategy()`. |
| `ok` | `strategies(strategy)` decoded. False when that call reverts or runs out of gas. Other snapshot fields still return. |
| `activation`, `lastReport` | Yearn `StrategyParams`. |
| `currentDebt`, `maxDebt` | Booked debt and the debt ceiling. |
| `lastMove`, `cooldownRemaining` | From the guard, for this strategy. `lastMove == 0` means this strategy has never moved, so the cooldown is not running and `cooldownRemaining` is 0. |

### Feed

| Field | Meaning |
| --- | --- |
| `feed` | `hook.priceFeed()`. On the live deployment this is `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165`. |
| `ok` | A round decoded and `updatedAt` is in the past. This is not a freshness check and not a peg check. |
| `answer` | `int256`. 8 decimals on the USDC/USD feed. `100_000_000` is $1. |
| `decimals` | Feed `decimals()`. |
| `roundId`, `answeredInRound` | A round with `answeredInRound < roundId` is an oracle failure. |
| `updatedAt`, `age` | `age` is `block.timestamp - updatedAt` when the timestamp is in the past. Otherwise 0 and `ok` is false. |
| `staleLimit` | `90_000` seconds (24h heartbeat + 1h). Same constant the deposit hook uses. |
| `isStale` | `ok` and `age > staleLimit`. Exactly 90,000 seconds is still fresh, matching the hook (`>` not `>=`). |

The hook also rejects a non-positive answer, a zero or future `updatedAt`, an incomplete round, and a price outside `$0.98`..`$1.02` (`98_000_000`..`102_000_000`).

### Deposit reason

Check `vaultOk` first. `depositAvailable` is true only for OK.

| Code | Name | Meaning |
| --- | --- | --- |
| 0 | `REASON_OK` | Deposits are open. `maxDeposit > 0`. |
| 1 | `REASON_PAUSED` | Launch pause (`launchUnpaused == false`) or guardian pause (`pausedUntil` still in the future). Checked before the oracle, same as the hook. |
| 2 | `REASON_CAP` | The hook cap or `maxDeposit(address(0))` is zero, and nothing earlier in the list applies. |
| 3 | `REASON_STALE` | Feed age is over 90,000 seconds. |
| 4 | `REASON_SHUTDOWN` | `isShutdown()`. Wins over a stale feed. |
| 5 | `REASON_DEPEG` | Answer is outside `$0.98`..`$1.02`. |
| 6 | `REASON_SEQUENCER` | Sequencer feed is down, unread, or still inside the grace period. |
| 7 | `REASON_ORACLE` | Feed missing, round failed, non-positive answer, future or zero `updatedAt`, or `answeredInRound < roundId`. |
| 8 | `REASON_UNAVAILABLE` | The vault or a required field could not be read. Not "deposits are open". |

### Guard

| Field | Meaning |
| --- | --- |
| `guard`, `ok` | Allocator guard for this vault. |
| `limitsKnown` | The epoch budget fit in `uint256`. If false, do not display `epochBudget` or `epochRemaining`. |
| `epochStart` | Stored epoch start. |
| `epochStartEffective` | Start after the same 24h roll the guard applies on the next allocation. The stored counter does not move until that call. |
| `movedThisEpoch` | Stored counter, in asset units. |
| `effectiveMoved` | Counter after the virtual roll. Use this for "how much of the epoch is used". It is 0 once 24h have passed, even if `movedThisEpoch` is still non-zero. |
| `epochBudget`, `epochRemaining` | `totalAssets * epochMoveBps / 10_000`, then minus `effectiveMoved`. Default `epochMoveBps` is 2500 (25% per 24h). |
| `cooldown` | Duration in seconds. Default 3600 (1h). |
| `minIdleBps` | Idle floor in bps. Default 2000 (20%). |
| `primaryLastMove`, `cooldownRemaining` | Copied from the first strategy row. Per-strategy values are on the row. |

## `userView`

`userView(vault, user)` and `userView(vault, user, migrator)`. Pass `address(0)` when there is no migrator.

| Field | Meaning |
| --- | --- |
| `shares`, `sharesKnown` | `balanceOf(user)`. |
| `assets`, `assetsKnown` | `convertToAssets(shares)`. |
| `maxWithdraw` | Assets. `maxWithdraw(user)`. |
| `maxRedeem` | Shares. `maxRedeem(user)`. |
| `positionOk` | Shares, assets, maxWithdraw, and maxRedeem all decoded. |
| `migrator`, `migrationRequested` | Requested only when the third argument is non-zero. |
| `migrationMatches` | The migrator's immutable `v1()` is this vault. A migrator pinned to another vault does not get a preview. |
| `migrationPossible` | A full-balance `TestnetMigrator.quote` would succeed: known shares and assets, same asset on v2, `shares > 0`, `assets > 0`, and `assets <= maxDeposit(user)` on v2. |
| `migrateShares`, `migrateAssets` | Full balance preview. Still filled when v2 has no room. |
| `migrateRoom` | v2 `maxDeposit(user)`. |
| `v2` | The migrator's immutable v2. |

Nothing is transferred. `quote` reverts on an empty balance or a short v2 cap; this view returns the numbers and sets `migrationPossible` false.

## `VaultEdgeLens`

Sibling of `VaultLens`. The dashboard snapshot signatures stay on `VaultLens`. These quotes do not move tokens.

`known = false` means the lens could not determine the answer. It does not mean the action is OK. Callers must treat `known = false` as unknown and must not send the deposit, mint, redeem, or `setTargetDebt` on that result.

### `quoteDeposit(vault, assets)` and `quoteMint(vault, shares)`

| Field | Meaning |
| --- | --- |
| `shares` / `assets` | `convertToShares(assets)` for a deposit. Assets pulled, rounded up, for a mint. |
| `assetsBack` | `convertToAssets` of those shares. |
| `maxDeposit` | `maxDeposit(address(0))`. This assumes the deposit hook ignores the receiver. With a receiver-dependent hook, quote with the real receiver. |
| `known` | Totals, shutdown, and `maxDeposit` all decoded. `false` is unknown, not OK. |
| `wouldRevert` | `TestnetVault` would revert `BadAmount` for a zero amount, shares worth 0 assets, shutdown, or an amount above `maxDeposit`. Token balance and allowance are not included. Trust this flag only when `known` is true. |
| `zeroShares`, `zeroValue`, `shutdown`, `overMax` | The individual reasons behind `wouldRevert`. |

A funded caller with a non-zero receiver sees the same revert the quote reports, when the hook ignores the receiver. Differential tests are in `contracts/test/VaultLensEdge.t.sol`.

### `quoteRedeem(vault, owner, shares)`

| Field | Meaning |
| --- | --- |
| `assets` | `convertToAssets(shares)`. |
| `ownerShares` | `balanceOf(owner)`. |
| `known` | Totals and `balanceOf(owner)` decoded. `false` is unknown, not OK. |
| `wouldRevert` | Shares are 0, shares exceed the owner's balance, or the redeem is worth 0 assets and is not the owner's full balance. Trust this flag only when `known` is true. |
| `zeroValue`, `fullExit`, `exceedsBalance` | The individual redeem flags. |

A full-balance redeem worth 0 assets is allowed and pays 0. A partial zero-value redeem reverts `BadAmount`.

### `minDepositForNonZero(vault)`

Smallest `assets` whose minted shares convert back to at least 1 asset. `0` when the vault cannot be read, or when `totalAssets` is 0 and supply is not. Shutdown and `maxDeposit` are not applied.

### `epochBudget(vault)` and `epochBudget(vault, guard)`

| Field | Meaning |
| --- | --- |
| `budget` | `totalAssets * epochMoveBps / 10_000`. |
| `movedThisEpoch` | Counter currently stored on the guard. |
| `effectiveMoved` | Counter after the same 24h roll `setTargetDebt` applies. |
| `remaining` | `budget - effectiveMoved`, or 0. |
| `safeRemaining` | Snapshot at read time of `remaining - 2`, or 0 when remaining is at most 2. Not a guarantee. |
| `headroom` | `2` (`EPOCH_HEADROOM`). |
| `known`, `limitsKnown` | Guard bound to this vault, and the budget fit in `uint256`. `known = false` is unknown, not OK. |

`safeRemaining` is a snapshot at read time, not a guarantee. Another move or a `totalAssets` change in the same epoch can shrink it, so re-read it right before calling `setTargetDebt`. A `setTargetDebt` whose delta is at most the freshly read `safeRemaining` does not revert `EpochMoveExceeded`.

`epochBudget` and `safeRemaining` cover only the epoch move budget. Other guard and vault checks still apply, including shutdown: on a shut-down vault a debt increase reverts `Closed()` even when `safeRemaining > 0`, while a decrease still works. Cooldown, caps, and the idle floor still apply as well.

That shutdown note describes this repo's `TestnetVault`. The live v2 deployment `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` runs older bytecode. There, an increase within `safeRemaining` can succeed during shutdown, and a decrease is still subject to the epoch budget, so it can revert `EpochMoveExceeded`. "A decrease still works" holds only within the epoch budget.

## Live Base Sepolia snapshot

Fork block `66,747,767` (`https://sepolia.base.org`), vault `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`, feed `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165`.

| Field | Value |
| --- | --- |
| `totalAssets`, `totalSupply`, `pricePerShare` | `10_000_000`, `10_000_000`, `1_000_000` |
| `idle`, `deployed` | `6_000_001`, `3_999_999` (they sum to total assets; the 1 wei is Aave index rounding) |
| `depositLimit` | `1_000_000_000_000` (the Sepolia hook cap, 1,000,000 USDC) |
| `maxDeposit` | `999_990_000_000` |
| `launchCap`, `launchRemaining` | `50_000_000_000`, `49_990_000_000` |
| feed `answer`, `decimals`, `age`, `isStale` | `99_983_134`, `8`, `58_769` seconds, false |
| `depositReason` | 0 (open) |
| guard `effectiveMoved`, `cooldownRemaining` | `4_000_000`, `0` |
| strategy `currentDebt` | `3_999_999` |
| `unlockKnown` | false |
| APY before any checkpoint | `sufficient = false`, `apyWad = 0` |
| APY after two checkpoints 12h apart with an unchanged share price | `sufficient = true`, `apyWad = 0`, `points = 2`, `elapsed = 43200` |

The Sepolia hook cap is 1,000,000 USDC. The $50,000 figure is `launchCap` / `launchRemaining`, not `depositLimit`. Show `maxDeposit` as the amount a deposit would actually accept.

## Deploy

From `contracts/`. Dry-run. No broadcast. Does not write `deployments/base-sepolia.json` and does not read a private key.

```bash
forge script script/DeployVaultLens.s.sol --tc DeployVaultLens -vv
```

`script/dry-run-go-ahead.sh` includes this script. Chains other than 84532 and 31337 revert. Chain 8453 reverts even if `VERIYIELD_ALLOW_MAINNET` is set. A later broadcast also requires `VERIYIELD_DEPLOY_LENS=true` and reads only `VERIYIELD_TESTNET_PRIVATE_KEY`, which is never logged. Do not broadcast it from this change.
