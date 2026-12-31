# Known issues

Baseline `96a32cb`. V2-1 is fixed in this pull request for newly deployed bytecode. The live shut vault still runs the old bytecode until a redeploy.

## V2-1. Shut v2 vault books 1–2 units more than Aave can return

**Status:** Fixed in source on this pull request. `TestnetDirectAaveStrategy.deposit` returns the recoverable increase, `withdraw` returns USDC actually paid, and `TestnetVault` books those amounts and then caps strategy debt at `estimatedAssets()`. A fresh deploy that supplies 15 USDC no longer books more debt than the strategy can return. The live vault `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` is unchanged until redeploy.

**Severity:** Low (1–2 base units of faucet USDC on this vault). The same booking rule would scale with every Aave supply and withdraw.

**Where:** Live Base Sepolia v2 vault `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0`, strategy `0xF601913951B09889067BaDC2ebD582ec9366db46`. First shut block 72,539,597.

**What the monitor sees.** Idle 45 USDC, booked debt 15 USDC, total assets 60 USDC. Strategy `estimatedAssets()` and aUSDC balance were 14,999,999. Idle plus recoverable = 59,999,999. The withdraw-liquidity check asks whether `totalAssets` can be paid and warns that it is 1 unit short.

**Cause (verified on chain and on a fork of block 72,539,597).** This is Aave index rounding, then vault booking, not a missing transfer.

1. At block 72,539,495 the vault supplied 15,000,000 units to Aave. `TestnetVault.update_debt` books the amount sent. `TestnetDirectAaveStrategy.deposit` returns that same amount. aUSDC credited **14,999,999**.
2. `Reporter._impaired` ignores a 1-unit gap, so the loss is not booked at once.
3. Shutdown followed at 72,539,597 with debt still 15,000,000 and recoverable 14,999,999.
4. After the last user exit, a second 1-unit Aave withdraw rounding showed up: booked debt 10,000,000 vs strategy 9,999,998.

The unverified guess that "strategy rounding on deposit/withdraw" is the cause is therefore correct, with the vault booking the requested amount rather than the aToken delta.

**Can the last redeemer get stuck or shorted?** On this holder set, no.

- Shares: deployer `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5` holds 50 USDC; 10 USDC is locked at `0xdead`.
- `maxWithdraw(holder)` is 50 USDC. Idle 45 plus a 5 USDC pull from the strategy paid **50 USDC in full** on a 0 bps withdraw and on a default redeem.
- After that exit the holder has 0 shares. The remaining 10 USDC claim belongs to the locked seed. Nobody can redeem those shares. The 1–2 unit gap sits on that locked claim and on the booked totals.

A last **user** can still be shorted in a different holder set: if idle is already 0 and that user is owed more than the strategy can pull, a 0 bps withdraw reverts `TooMuchLoss` (or fails the cash transfer if the strategy over-reports the pull), and a redeem with the default 10,000 bps max loss pays what Aave returns. They are not stuck if they redeem; they can be 1 unit short.

**Fix landed.** Allocate books the credited recoverable amount. The credit can be 1 or 2 units below the amount sent: on a pinned fork, 1 USDC and 2 USDC lost 1 unit, and 12.345678 USDC lost 2. A 15 USDC supply lost 2 units at the pinned block and 1 unit after a 7-day warp. Deallocate and user pulls book USDC actually received, then snap debt down if Aave's remaining balance is lower. Access control is unchanged. Evidence for the old live vault: `contracts/test/V2ShutdownLiquidity.t.sol`. Evidence for the fix, including the 1–2 unit fuzz: `contracts/test/AaveRounding.t.sol`.

## V2-2. A share worth 0 assets could not be redeemed

**Status:** Fixed in `TestnetVault` on this pull request.

While price per share is below 1, `convertToShares(1)` can return 1 share and `convertToAssets(1)` returns 0. The old redeem path reverted `BadAmount` because the asset amount was 0, so that share could not exit. After yield lifted price per share to 1.000010, a 1-share redeem paid 1 again, but any balance whose value still rounded to 0 stayed stuck.

A deposit or mint that would issue shares worth 0 assets now reverts, and the caller keeps the USDC. A redeem whose asset value is 0 burns shares and pays 0 only when it exits the owner's entire balance. A partial zero-value redeem reverts `BadAmount`, including a delegated redeem, so one share of a larger claim is not burned for 0. The check uses the owner's balance, not the spender's allowance. Withdraw stays asset-denominated and still rejects a 0-asset request. Evidence: `contracts/test/DustExit.t.sol`.

## V2-4. `maxDeposit` can advertise a 1-unit deposit that reverts

**Status:** Documented. No change to `maxDeposit`, `maxMint`, or `convertToShares`. Read-only quotes live on `VaultEdgeLens`.

ERC-4626 `maxDeposit` is a maximum, not a minimum. While price per share is below 1, `convertToShares(1)` can return 1 and `convertToAssets(1)` returns 0. `maxDeposit` can still be far above 1, and `deposit(1)` or `mint(1)` reverts `BadAmount` so the caller keeps the USDC. Returning 0 from `maxDeposit` would close deposits entirely, which is the wrong signal. Callers should treat a reverting dust deposit as expected and deposit an amount whose shares convert back to at least 1 asset.

`maxRedeem` returns the full balance, which is the full-exit amount. While price per share is below 1, a partial redeem worth 0 assets reverts `BadAmount`.

Integrators can read the same rules without sending a transaction:

- `VaultEdgeLens.quoteDeposit(vault, assets)` and `quoteMint(vault, shares)` return the shares or assets, whether the shares convert back to 0, and `wouldRevert` when `TestnetVault` would revert `BadAmount` for that dust rule, a zero amount, shutdown, or an amount above `maxDeposit`.
- `VaultEdgeLens.quoteRedeem(vault, owner, shares)` returns the asset quote and `wouldRevert`. A zero-value redeem is allowed only when `shares` equals the owner's full balance.
- `VaultEdgeLens.minDepositForNonZero(vault)` is the smallest asset amount whose shares convert back to at least 1 asset.

Evidence: `contracts/test/VaultLensEdge.t.sol`. Differential fuzz checks that the quote's `wouldRevert` matches a real `deposit`, `mint`, or `redeem`.

## V2-5. Manual `setTargetDebt` can miss the epoch budget by 1–2 units

**Status:** Documented. No guard change. The CRE rebalancer already caps a proposal to the remaining budget. `VaultEdgeLens.epochBudget` reports the live budget and a 2-unit `safeRemaining`.

`AllocatorGuard.setTargetDebt` allows a move only when `delta + movedThisEpoch <= totalAssets * epochMoveBps / 10000`, using `totalAssets` at call time. An allocate books 1–2 units less than the amount sent, so `totalAssets` falls by that many units and the epoch budget can shrink by a unit. A later manual call in the same epoch that asks for the previous amount, or for a budget computed from the assets before that drop, can revert `EpochMoveExceeded`. Re-read `totalAssets` and `movedThisEpoch` and leave 2 units of headroom. The rebalancer path already does this.

`VaultEdgeLens.epochBudget(vault)` and `epochBudget(vault, guard)` return the `totalAssets`-based budget, `movedThisEpoch`, the remaining budget after the same 24h roll `setTargetDebt` applies, and `safeRemaining = remaining - 2` (or 0 when remaining is at most 2). A `setTargetDebt` whose delta is at most `safeRemaining` does not revert `EpochMoveExceeded`. Evidence: `contracts/test/VaultLensEdge.t.sol`.

## V2-3. Unbooked strategy balance after a full deallocate

**Status:** Not stranded. No contract change.

After debt is pulled to 0, the strategy can still hold a few aUSDC units (9 on one fork run after epoch waits; the review saw 12). Those units are Aave yield and index rounding that accrued after the last booking. They stay in the strategy's aUSDC balance. `estimatedAssets()` reports them. The next `Reporter.reportStrategy` books the gain into vault debt and `totalAssets`, so remaining shareholders can claim it. They are not locked in the strategy and they are not missing from Aave. Until that report, `totalAssets` simply does not include the unbooked gain, which is the same as any other unreported Aave yield.

## Fee-1. Yearn protocol fee is a cut of our performance fee

**Status:** Documented. No local override.

Yearn TokenizedStrategy pays a protocol fee that is a percentage of the performance fee, from 0% to 50%, set by Yearn factory governance. Depositors pay at most the strategy performance fee. The protocol share splits that fee; it does not add to it. On Base mainnet the factory currently reports 0 bps. Governance can raise it later. At a 50% protocol fee and an 8% performance fee, 4% of profit goes to Yearn and 4% to the owner Safe.

## Fee-2. No high-water mark; recovery after a loss is charged

**Status:** Documented. TokenizedStrategy charges a fee only when assets rose since the last accounting. A loss report charges nothing. After a loss, `lastTotalAssets` resets to the lower value, so a later recovery is charged even before the previous peak. Example: 100 → 90 (no fee) → 100 (fee on the 10 of recovery). There is no separate high-water mark. A vault accountant stays forbidden.

## Fee-3. Safe check cannot prove the wallet stays a Safe

**Status:** Documented. Manual pre-sign check required.

The lock requires code and `getThreshold() >= 2`. The read is capped at 50,000 gas and copies at most 32 bytes. That does not prove the wallet is a Safe. A look-alike contract can implement that view. Owners can later drop the threshold to 1, or replace the implementation. Before signing a launch or a recipient change, check the recipient on a block explorer: it is the intended Safe, `getThreshold()` is at least 2, and the owners are the expected signers. Repeat that check immediately before the transaction is signed. See `docs/FEE_RUNBOOK.md`.

## V1-1. Live v1 strategy reports the whole balance as profit

**Status:** Documented. No redeploy.

Live Base Sepolia strategy `0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD` is the commit `40fc749` build. Its `report()` returns `estimatedAssets()` as profit and 0 as loss. Main's source returns the change versus booked debt. Vault accounting is unaffected: `TestnetVault.process_report` books its own delta. The `Reporter.Reported` event is what misleads monitors. Evidence: `contracts/test/V1ReportDelta.t.sol`.

## Invest-1. No idle buffer; withdrawals depend on Aave liquidity

**Status:** Documented. Mainnet launch defaults invest 100% of idle into the Aave strategy. Vault `minimum_total_idle` is 0 and guard `minIdleBps` is 0. The default withdraw queue is the strategy. A withdrawal is paid from idle first, then from Aave. If Aave cannot return the USDC, a 0 max-loss withdraw reverts and the user keeps the shares. There is no silent partial loss.

## Delay-1. Testnet timelock minDelay is 60 seconds

**Status:** Documented. Testnet profile only.

Live Base Sepolia v1 TL72 `0xebfa105406cf8856A2a7147Cf4e1F13350261c8e` and the other live testnet timelocks return `getMinDelay() == 60`. A 72 hour operation on that profile was only delayed when the scheduler passed an explicit longer delay. The on-chain minimum did not enforce 72 hours. A fresh mainnet launch deploys TL48 at 172800 seconds and TL72 at 259200 seconds, and the launch, predeploy script, and post-deploy assertions refuse a shorter delay on the mainnet profile and on chain 8453. Evidence: `contracts/test/TimelockDelay.t.sol`.

## Fee-4. An expired proposal can be replaced

**Status:** Fixed in this pull request.

An expired fee or recipient proposal used to revert `NoProposal` until someone cancelled it. A new proposal now replaces the expired one. The fee or recipient still changes only after both keys approve the new round.

## Redeem-1. Three-argument redeem defaults max loss to 100%

**Status:** Mitigated in the strategy. The Yearn vault bytecode is unchanged.

Yearn VaultV3 `redeem(shares, receiver, owner)` defaults `max_loss` to `10_000` (100%). `withdraw(assets, receiver, owner)` defaults `max_loss` to 0. The vault also pulls a strategy with the strategy's 3-arg `redeem`, which uses that same 100% default, and then checks the USDC it actually received against the user's `max_loss`.

If Aave `withdraw` returned 0 instead of reverting, the old strategy treated that as a successful free of nothing. A 3-arg vault redeem, or any redeem with `maxLoss` 10,000, then burned the user's shares and paid 0. Real Aave reverts when cash is short. The app uses the 4-arg form and rejects 10,000 bps.

`VeriYieldAaveV3Lender._freeFunds` now measures the USDC balance before and after the Aave withdraw and reverts `Shortfall` unless the balance rose by the requested amount. A 0 return cannot burn shares through this strategy. Integrators must still pass an explicit `maxLoss` and must not call the 3-arg `redeem`. Evidence: `contracts/test/ZeroRedeem.t.sol`.

## Chain-1. Amoy and Fuji are fork-only

**Status:** Documented. No fake protocol.

On 2026-12-30, Polygon Amoy had USDC and Chainlink USDC/USD and ETH/USD, and had no Aave v3 pool and no Uniswap v3 router. Avalanche Fuji had Aave v3 USDC and the Chainlink feeds, and had no Uniswap v3 router. Those chains are marked `forkOnly` in `contracts/deployments/`. Fork tests assert the missing code. They do not deploy a stand-in pool or router.

## Chain-3. Ethereum Sepolia Aave USDC supply cap

**Status:** Documented. No fake liquidity.

On 2026-12-30 a 2 USDC `supply` to the Ethereum Sepolia Aave v3 pool reverted with Aave error 51, the supply cap. The pool and aUSDC have code. Fork tests deploy the stack and deposit into the vault, then assert that allocating to Aave reverts. They do not mock a successful supply.

## Chain-2. Yearn V3.1.1 is missing on Optimism and Polygon mainnet

**Status:** Launch-deployed in this package. Live code is still absent until Kevin's go-ahead.

`eth_getCode` on 2026-12-30 found Yearn VaultFactory `0x311de24e48C360B9A7765E7aB7eCDBABCd27B134` on Ethereum, Base, Arbitrum, and Avalanche. Optimism and Polygon had V3.1.0 and not V3.1.1. This package deploys Yearn's published V3.1.1 payloads through CreateX on those two chains. `MainnetReadiness.requireYearnReady` refuses the launch until the runtime matches and governance is the supplied Safe. Coverage `yearn` stays false until the live deploy. Evidence: `contracts/script/verify-yearn-v311-bytecode.sh` and `contracts/test/YearnV311.t.sol`.

## Carry-1. `emergencyWithdraw` above the Aave balance

**Status:** Documented and tested.

`VeriYieldAaveV3Lender._freeFunds` treats `uint256.max` as "all". A finite amount above the aUSDC balance reverts `Shortfall`. The guardian call does not pull a partial amount in that case. `TestnetDirectAaveStrategy.emergencyWithdraw` caps the request at the aUSDC balance and pulls that amount. Evidence: `test_emergencyWithdrawAboveAaveBalanceRevertsShortfall` in `contracts/test/Carryover179.t.sol`. The strategy is shut down first so the call reaches `Shortfall`.

## Carry-2. Expired fee-recipient proposal can be replaced

**Status:** Tested.

An expired recipient proposal is replaced by a new round. The recipient still changes only after both keys approve the new round. Evidence: `test_expiredRecipientProposalCanBeReplaced`.

## Deploy-1. Full-stack schedule and post-delay need the owner Safe

**Status:** Builder added. The EOA broadcast path still fails closed.

`DeployFullStack` phases `schedule` and `post-delay` require the broadcaster to be the candidate owner. A Safe owner cannot sign those phases by broadcasting from one key. `BuildFullStackSafe` writes Safe Transaction Builder JSON and calldata for the same schedule, execute, and `enableTwoKeyShutdown` calls. The builder does not sign. Evidence: `contracts/test/SafeBuilder.t.sol`.

## Yearn-2. Official Yearn governance can set a protocol fee on our strategies and vaults

**Status:** Documented. Accepted on Ethereum, Base, Arbitrum, and Avalanche, where Yearn already deployed V3.1.1.

On those four chains the VaultFactory `0x311de24e48C360B9A7765E7aB7eCDBABCd27B134` is governed by Yearn InitGov `0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8`. That governance can set the default protocol fee, a custom protocol fee for one vault or strategy, and the fee recipient. The code maximum is 5,000 bps, which is 50% of the fee the vault or strategy charges. TokenizedStrategy `0x3110D1Eec90f0651C18e75AD37711A8777342504` reads `protocol_fee_config()` from its immutable `FACTORY` on every fee-charging report. A VeriYield vault reads the same config from the factory that deployed it, and only when an accountant has assessed a vault fee. Launch leaves the vault accountant unset, so the live protocol-fee path for our system is the strategy performance fee. As of 2026-12-31 the factory on all four chains reports protocol fee 0 bps and recipient `address(0)`. Governance can raise the fee later, up to 5,000 bps, after a recipient is set. Depositors still pay at most the strategy performance fee. The protocol share splits that fee.

## Yearn-1. Factory governance starts as Yearn's published governance

**Status:** Documented. Handoff is a Safe transaction, not a broadcast.

CreateX is present on Optimism and Polygon, so the launch package deploys Yearn's published V3.1.1 payloads and lands on the same addresses as Ethereum, Base, Arbitrum, and Avalanche. The factory constructor argument is Yearn's published governance `0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8`. Changing that argument changes the factory address and the TokenizedStrategy address, and the lender calls TokenizedStrategy at the canonical address. `GOVERNANCE` is Kevin's Safe, supplied as a parameter. The deploy script writes `transferGovernance`, `acceptGovernance`, `set_protocol_fee_recipient`, and `set_protocol_fee_bps(0)`. Launch refuses until that Safe is governance, the protocol fee is 0, and the fee recipient is that Safe. This repo does not hold Yearn's governance key and does not broadcast. Evidence: `contracts/test/YearnV311.t.sol`.

## Other open items already recorded

- Live v2 `OWNER_SAFE` is still the temporary Security EOA. A Safe owner needs a fresh module (this redeploy) because `OWNER_SAFE` is immutable and the role manager pins the live module.
- Fresh `AllocatorGuard` bytecode requires two keys to add an allocator and one key to remove one. See [SETALLOCATOR_TWO_KEY.md](../SETALLOCATOR_TWO_KEY.md). The live v1 and v2 guards still run the old one-key `setAllocator` until those stacks are replaced.
- K-1: adapter dry-run used a placeholder workflow id. The fresh redeploy script reads the real tuple from env. The adapter contract itself is unchanged in this package.
- Idle can be taken first when Aave cannot pay the rest of a withdraw. A withdraw-limit role is forbidden.
- Testnet vault is a stand-in, not Yearn VaultV3.
- While price per share is below 1, `maxDeposit` can still show room for a 1-unit deposit that `deposit` rejects. See V2-4 and `VaultEdgeLens.quoteDeposit`.
- Info: anyone can transfer shares to a dust holder so the holder's zero-value exit no longer equals the full balance and reverts `BadAmount`. This is a nuisance only, because the holder can redeem the new full balance.
- Info: if `totalAssets` is 0 while supply is greater than 0 (total loss), every full-exit redeem burns for 0.
