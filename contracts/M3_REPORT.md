# M3 report — hardening

No live deployment and no broadcast. Branch `cursor/vault-m3-hardening-01c3`.
The UI was not touched.

## Fuzzing

Medusa and Echidna were not used. The properties that talk to Chainlink need
`vm.mockCall` on the hardcoded feed addresses, and the role calls need
`vm.prank`. Those are Foundry cheatcodes. Medusa 1.5.1 has a Linux build, but
it does not run Foundry `setUp`, so it would fuzz an uninitialized handler.
The campaign was run with Foundry's invariant fuzzer instead, on a local vault
(no RPC) wrapped around the real hook, guard, guardian, role manager, and
strategy lock.

Command:

```bash
FOUNDRY_INVARIANT_RUNS=1000 FOUNDRY_INVARIANT_DEPTH=1000 \
  forge test --match-contract CampaignInvariantTest
```

Result on the final source: **1,000 runs, depth 1,000, 1,000,000 calls, 0 reverts, 139 seconds.** Every invariant in that suite passed. No property failed, so there is no minimized counterexample and no regression test for a discovered bug.

What those calls check:

| Id | Property |
|---|---|
| I1 | The campaign vault is never paused. Nothing in our modules can pause it. |
| I3, I10 | Forbidden bits, emergency, debt, reporting, and queue bits stay on the pinned holders. |
| I4, I12 | After a successful `setTargetDebt`, debt is within the absolute and 80% caps, and an increase leaves at least 20% idle. |
| I7 | `available_deposit_limit` matches the feed, pause, cap, and sequencer ghost. |
| I8 | A deposit then immediate redeem never returns more than was deposited. |
| I9 | Once the lock accepts, management is the lock and pending management is zero. |
| I11 | `twoKeyShutdown` never returns to false after it has been seen true. |

The Yearn-backed fork suite was also raised, in `foundry.toml`, from 20×15 to **40 runs × depth 25**. That run did **1,000 calls, 0 reverts**, in about 43 seconds, and I1–I12 on the real vault all passed. CI uses this setting. It does not re-run the million-call profile.

Coverage was measured with instrumentation on the campaign and the allocator fuzz only (`FOUNDRY_INVARIANT_RUNS=10`, depth 20), not on the fork tests:

| Contract | Lines | Branches |
|---|---|---|
| Campaign harness | 85.46% (194/227) | 50.96% (53/104) |
| AllocatorGuard | 84.85% (56/66) | 50.00% (11/22) |
| OracleDepositHook | 69.09% (38/55) | 26.09% (6/23) |
| VeriYieldRoleManager | 74.36% (58/78) | 4.55% (1/22) |
| StrategyManagerLock | 70.97% (22/31) | 0% (the revert branches are not hit once the lock is sealed) |
| GuardianModule | 34.41% (32/93) | 0% (shutdown and deallocate are not in this handler) |

The lender, the launch contract, and the fork invariant handler show 0% in that run because they were not executed. Their behavior is covered by the fork tests, which were run separately and passed.

`forge test` on this branch: **33 passed, 0 failed** (the previous 31, plus the heartbeat constant test and the campaign invariant at the CI depth).

## Aderyn high — 18 sites, one detector

Aderyn 0.6.8, built from the v0.6.8 source tarball, reports one high: "state change after external call", 18 sites. None is an unguarded USDC callback. USDC does not have a transfer hook. The fixes below are `nonReentrant` on the functions that talk to an outside contract and still have to read it before they write. Aderyn still flags a view call followed by a write, because that is what the detector matches. The constructor sites cannot be reordered into checks-effects-interactions: the immutable has to be stored after the deploy returns, and during construction the runtime code is not installed, so an outside call cannot re-enter those stores.

| # | Location | Call, then write | Exploitable? | What we did |
|---|---|---|---|---|
| 1 | `AllocatorGuard.sol:96` | `strategies()` then later `movedThisEpoch` / `lastMove` | No. View on the vault we deployed. `setTargetDebt` is `nonReentrant`, and the meter is charged before `update_debt`. | Left the order. The read has to happen first. |
| 2 | `AllocatorGuard.sol:100` | `totalAssets()` then the same meter | No, same reason. | Same. |
| 3 | `AllocatorGuard.sol:105` | `totalIdle()` then the same meter | No, same reason. | Same. |
| 4 | `AllocatorGuard.sol:149` | `twoKeyShutdown()` then `configs` / epoch fields | No. The caller is TL72. The callee is our guardian, and the function is a view. `setParams` is now `nonReentrant`. | Added `nonReentrant`. |
| 5 | `Reporter.sol:33` | `strategies().activation` then `lastReport` | No. View on our vault. `reportStrategy` is `nonReentrant`, and `lastReport` is set before `report()` / `process_report`. | Left the activation read where it is. Skipping it would let a stranger stamp the rate limit on a random address. |
| 6 | `StrategyManagerLock.sol:46` | `asset()` then `strategy =` | Only if the deployer committed a malicious strategy. The launch contract commits the lender it just deployed. `commitStrategy` is one-shot and now `nonReentrant`. | Added `nonReentrant`. |
| 7 | `StrategyManagerLock.sol:47` | `pendingManagement()` then `strategy =` | Same as 6. | Same. |
| 8–11 | `VeriYieldRoleManager.sol:65-68` | `FACTORY`, `asset`, `role_manager`, `future_role_manager`, then `vault =` | Only if the deployer bound a fake vault. `commitVault` checks the Yearn factory and USDC, is one-shot, and is now `nonReentrant`. | Added `nonReentrant`. |
| 12 | `VeriYieldLaunch.sol:49` | `USDC.balanceOf` then immutable stores | No. Constructor. The seed balance is checked before any of our modules exist. | Documented. |
| 13 | `VeriYieldLaunch.sol:59` | `deploy_new_vault` then `vault =` | No. Constructor. The factory is the deployed Yearn factory. | Documented. |
| 14 | `VeriYieldLaunch.sol:79` | `new OracleDepositHook` then `hook =` | No. Constructor. A `new` does not call back into unset immutables. | Documented. |
| 15–18 | `VeriYieldLaunch.sol:87-90` | strategy configuration, `commitStrategy`, `acceptManagement`, `close` | No. Constructor, and the strategy is the one just deployed. The lock methods are `nonReentrant`. | Documented. |

`nonReentrant` was also added to `acceptManagement`, `setProfitMaxUnlockTime`, `setName`, `acceptVaultRoleManager`, `grantLaunchRoles`, `setRole`, `addRole`, `removeRole`, `setVaultName`, and `setVaultSymbol`. Guardian entry points that already had the guard now put `nonReentrant` first.

Aderyn still reports the same 18 sites after those guards. That is the detector, not a missed callback. Low findings went from 11 to 10. The remaining lows are centralization (the timelocks and the guardian, which is the design), the empty `post_deposit`, numeric literals, PUSH0, unchecked returns, and interface pragmas. An unused `TwoKeyOff` error was deleted.

## Slither mediums

Slither 0.11.6 on `src/`, libs and tests filtered. Final count: **0 high, 9 medium, 14 low, 67 informational.** M2 had 10 mediums. Two were fixed. One new equality was added by the withdraw fix, so the net is 9.

| # | Detector | Where | Verdict |
|---|---|---|---|
| 1 | divide-before-multiply | `AllocatorGuard._rollEpoch` lines 160-161 | Not a precision bug. `steps` is the whole number of epochs, and `steps * 1 days` is the exact timestamp of that boundary. A modulo form of the same line was scored High as a weak PRNG, which it is not, so the multiply stays. |
| 2 | incorrect-equality | `_freeFunds`, `amount == 0` | Intentional. Zero means there is nothing to withdraw. |
| 3 | incorrect-equality | `_freeFunds`, `freed == 0` | Intentional. Aave returning nothing means the call freed no assets. Added while using the return value (see 6). |
| 4 | incorrect-equality | `PostDeployAssertions`, burn balance `== 0` | Intentional. The assertion is "the seed minted shares". |
| 5 | incorrect-equality | `availableWithdrawLimit`, `supplied == 0` | Intentional. No aUSDC means only idle can be withdrawn. |
| 6 | unused-return | `VeriYieldLaunch` seed `deposit` | **Fixed.** The return is checked: the 10 USDC seed must mint 10 shares. |
| 7 | unused-return | `_freeFunds` `withdraw` | **Fixed.** The amount freed is captured. A zero return leaves the function. |
| 8 | unused-return | `Reporter.reportStrategy` ignores `process_report` | Intentional. The event uses the strategy `report()` profit and loss, which is what the spec's keeper step returns. `process_report` reverts on failure, so a success is the check. |
| 9 | unused-return | `Reporter.tend` ignores the second `tendTrigger` return | Intentional. That value is the calldata hint. We call `tend()` ourselves. The bool is used. |
| 10 | unused-return | `_priceOk` `latestRoundData` | False positive. `roundId`, `answer`, `updatedAt`, and `answeredInRound` are all used. `startedAt` is not meaningful for this price check. |
| 11 | unused-return | `_sequencerOk` `latestRoundData` | False positive. `answer` and `startedAt` are the sequencer rule. The round ids are not part of that rule. |

Items 2–5 and 8–11 are the remaining mediums (9 detector rows: the two `_freeFunds` equalities are one function, counted as two rows). No medium was left without a decision.

## TL72 mask

**7303 is the right mask. 7431 is not.**

Spec v1.1 section 3.2 names the TL72 roles and then prints `= 7431`. The names are:

| Role | Bit |
|---|---|
| ADD_STRATEGY_MANAGER | 1 |
| REVOKE_STRATEGY_MANAGER | 2 |
| FORCE_REVOKE_MANAGER | 4 |
| MAX_DEBT_MANAGER | 128 |
| MINIMUM_IDLE_MANAGER | 1024 |
| PROFIT_UNLOCK_MANAGER | 2048 |
| DEBT_PURCHASER | 4096 |

OR of those bits:

```text
1 + 2 + 4 + 128 + 1024 + 2048 + 4096 = 7303
```

The printed 7431 is `7303 - 128 + 256`. That drops MAX_DEBT and adds DEPOSIT_LIMIT (256), which the same table gives to TL48 alone. Granting 7431 would let the 72h timelock change the deposit hook and would stop it setting max debt.

`test_tl72MaskMatchesNamedRolesAndOnChainGrants` computes that OR, asserts it is 7303, asserts it is not the 7431 mix, and asserts the fork vault's `roles(TL72)` equals it bit by bit. It also asserts TL48 is exactly 256, the allocator guard is exactly debt (64), the reporter is exactly reporting (32), and the guardian is exactly emergency + max debt + debt (8384).

## USDC/USD heartbeat

Feed `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B` on Base. `description()` is `USDC / USD`, 8 decimals. Current aggregator `0x68bE4C50235205Ede361ac8244B1ee221CDDA5E2`, proxy phase 3, aggregator rounds 1 through 103 (102 gaps), spanning about 102 days ending at the read on 30 Nov 2026.

| Stat | Seconds | Hours |
|---|---|---|
| Minimum gap | 72,038 | 20.01 |
| Median gap | 86,418 | 24.005 |
| Maximum gap | 86,490 | 24.025 |
| Mean | 86,277 | 23.97 |

101 of 102 gaps are between 23 and 24.5 hours. The largest price move between consecutive answers is **1.99 bps** (prices stayed between 0.999628 and 1.000000). A 0.3% deviation trigger would be 30 bps, so these updates are the heartbeat, not the deviation. The one 20-hour gap is a single early round, not a shorter heartbeat.

Chainlink's feed page for this address shows a deviation threshold of **0.3%** and a heartbeat field (the rendered page in search is `data.chain.link/feeds/base/base/usdc-usd`). That matches the on-chain cadence of 86,400 seconds. A third-party integration table (River) lists the same pair as 0.3% / 86,400s. One unrelated config sample claimed 68,400s; the round history rules that out.

**Heartbeat: 86,400 seconds. Deviation threshold: 0.3%. Staleness stays 90,000 seconds**, which is the heartbeat plus a one-hour margin. The longest observed gap, 86,490 seconds, still fits inside that margin with about 3,510 seconds to spare. `BaseConstants.PRICE_HEARTBEAT`, `STALENESS_MARGIN`, and `STALENESS` name that relationship. The numeric gate did not change. `test_stalenessMatchesConfirmedHeartbeat` locks 86,400 and 90,000.

## Code changes

- `nonReentrant` on the lock, the role manager, and `AllocatorGuard.setParams`. Guardian guards are ordered with `nonReentrant` first.
- Seed deposit must mint 10 shares. Aave `withdraw` return value is checked.
- TL72 mask test asserts 7303 and each granted bit on the fork.
- Heartbeat constants, campaign harness, Foundry invariant depth raised from 20×15 to 40×25.
- No production behavior change to the deposit gate, the role bits, or the allocation numbers.
