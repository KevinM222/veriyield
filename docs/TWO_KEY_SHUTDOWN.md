# Two-key shutdown on v2

Dry-run of the one live call that turns on two-key shutdown for the Base Sepolia v2 `GuardianModule`. Nothing here was broadcast. The script does not read a key. Kevin has to decide before anyone signs.

`docs/SHUTDOWN_MODES.md` is the description of the two modes. This page is the fork rehearsal of enabling the switch on the live v2 module, and the transaction that would do it.

## What the switch does

`enableTwoKeyShutdown` is `onlyOwner`. On the v2 module that owner is `OWNER_SAFE`.

The call sets `twoKeyShutdown` to true and stores `twoKeyEnabledAt`. It does not shut the vault, does not change the deposit cap, and does not move shares or USDC.

After it lands:

- `shutdownVault` from the guardian reverts `TwoKeyOn`. The guardian-alone path is gone.
- Shutdown is `proposeShutdown` from the guardian, then `confirmShutdown` from `OWNER_SAFE`, inside 7 days (`BaseConstants.SHUTDOWN_TTL`). A timestamp equal to the expiry still confirms. One second later reverts `NoProposal`.
- `confirmShutdown` shuts the vault. Deposits close. `withdraw` and `redeem` stay open, which is the holder exit.
- `OracleDepositHook.raiseCap` and a loosening `AllocatorGuard.setParams` start succeeding. On this testnet profile `requiresLooseningConfirm()` is false, so the guardian does not pre-confirm the hash. The caller is the timelock. Both v2 timelocks have a 60 second delay. `OWNER_SAFE` and the temporary CL address hold `PROPOSER_ROLE` and `EXECUTOR_ROLE` on each. `EXECUTOR_ROLE` is not open. The mainnet profile sets `requiresLooseningConfirm()` true. CRE receiver and keeper-adapter loosenings are armed with that contract's `confirm*` functions, not with `GuardianModule.confirmOperation`. A Safe guardian calls the contract directly.

The switch is one-way. The second `enableTwoKeyShutdown` reverts `TwoKeyOn`. No function sets `twoKeyShutdown` back to false. `M3_REPORT.md` records that as invariant I11.

The module is the testnet profile (`testnetMode` true, `enforceSafeThreshold` false). One signature from the owner EOA is enough. The mainnet profile reverts `SafeThreshold` unless `OWNER_SAFE.getThreshold()` is at least 2.

## Live transaction

Chain 84532. One call. Value 0.

| Field | Value |
| --- | --- |
| from | `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2` |
| to | `0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD` |
| data | `0xc7f1233c` |

`cast calldata "enableTwoKeyShutdown()"` is `0xc7f1233c`.

That is the whole transaction. The fork steps below (a deposit round trip, timelock cap raise, timelock parameter loosen, an expired proposal, a confirmed shutdown, and a 1 USDC withdraw) are demonstrations on a fork. They are not part of this transaction.

The v1 module `0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C` stays out of this transaction. Its `OWNER_SAFE` is the deployer `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5`. That address also holds the 50 USDC of v2 shares migrated from v1, so the fork uses it as the holder who withdraws. It is not the signer of the v2 enable call.

## Dry-run

From `contracts/`:

```bash
bash script/dry-run-two-key.sh
```

The wrapper forks `BASE_SEPOLIA_RPC_URL` (default `https://sepolia.base.org`) with `forge script --fork-url`. It unsets `VERIYIELD_TESTNET_PRIVATE_KEY`, `PRIVATE_KEY`, and `ETH_PRIVATE_KEY`. It does not pass a broadcast flag. `PrepareTwoKeyShutdown` reverts in a broadcast context and reverts on chain 8453. There is no send path and no key read.

On the fork the script checks the live module, pranks `OWNER_SAFE`, and calls `enableTwoKeyShutdown` once. It then checks `twoKeyShutdown`, `twoKeyEnabledAt`, that `shutdownVault` reverts `TwoKeyOn`, and that the vault is still open. The holder deposits 1 USDC and withdraws it back, and `maxDeposit` and `maxWithdraw` match the pre-enable values.

It then shows what the switch opens up. Before the call, `raiseCap` and a loosening `setParams` revert `TwoKeyRequired` even when the caller is the timelock. After the call, `OWNER_SAFE` schedules `raiseCap(1_000_001e6)` on timelock 48 and a `setParams` that drops `minIdleBps` from 2000 to 1999 on timelock 72. CL executes each after the 60 second warp. The guardian proposes shutdown, the script warps past the 7 day expiry, and `confirmShutdown` reverts `NoProposal` with the vault still open. A fresh proposal confirms, the vault shuts, `maxDeposit` is 0, and the holder withdraws 1 USDC.

A second run logs `already-enabled` and returns. It does not call `enableTwoKeyShutdown` again.

`forge test --match-contract PrepareTwoKeyShutdown` passed 10 tests: the same fork path, a second run that logs `already-enabled`, an open proposal, a vault that is already shut, the v1 address refusal, and the broadcast and mainnet gates.

### Output

Run against `https://sepolia.base.org` at block 69632551 (2026-12-09 20:32:59 UTC). Exit 0. Foundry printed `Script ran successfully`. No on-chain execution. `deployments/base-sepolia.json` and `deployments/base-sepolia.next.json` were unchanged.

```
===== PrepareTwoKeyShutdown =====
fork-only https://sepolia.base.org
prank OWNER_SAFE 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
no broadcast and no key
After the switch, hook.raiseCap on TL48 and a loosening AllocatorGuard.setParams on TL72 can be scheduled and executed. requiresLooseningConfirm is false on this testnet profile, so those calls do not need the guardian. The 60 second delay is the only wait.
Script ran successfully.

== Return ==
enabledNow: bool true

== Logs ==
  live tx from 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
  live tx to 0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD
  live tx value 0
  live tx data 0xc7f1233c
  cast calldata enableTwoKeyShutdown()
  block 69632551
  module 0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD
  owner 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
  owner code size 0
  guardian 0xb1d573Af3cD813530858E675a977DC9D29E51d89
  twoKeyShutdown false
  vault shutdown false
  proposal expiry 0
  holder shares 50000000
  maxDeposit 999940000000
  raiseCap blocked TwoKeyRequired
  setParams blocked TwoKeyRequired
  requiresLooseningConfirm false
  enabled by 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
  twoKeyEnabledAt 1796848379
  guardian shutdownVault reverts TwoKeyOn
  vault still open true
  deposit and withdraw round trip 1000000
  maxDeposit unchanged 999940000000
  maxWithdraw unchanged 50000000
  after two-key, TL48 raiseCap and TL72 loosening setParams are possible
  testnet profile does not need confirmOperation
  delay 60
  scheduled by 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
  timelock 0xf0039755b96FC96351C2C8e6637d0De0958fFeCa
  executed by 0x76360B6e54132e35F009BA5C9467221093b33f75
  raiseCap 1000000000000
  raiseCap after 1000001000000
  scheduled by 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
  timelock 0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2
  executed by 0x76360B6e54132e35F009BA5C9467221093b33f75
  minIdleBps 2000
  minIdleBps after 1999
  proposal expiry 1797453299
  expired proposal reverts NoProposal
  confirmShutdown by 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
  vault shutdown true
  holder 0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5
  holder withdrew after shutdown 1000000
  holder is not the enable signer
  v1 twoKey unchanged 0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C
  --- summary ---
  summary twoKeyShutdown true
  summary twoKeyEnabledAt 1796848379
  summary vaultOpenAfterEnable true
  summary guardianShutdownReverted true
  summary depositsUnchanged true
  summary withdrawsUnchanged true
  summary capBefore 1000000000000
  summary capAfter 1000001000000
  summary minIdleBefore 2000
  summary minIdleAfter 1999
  summary expiredReverted true
  summary confirmShutdown true
  summary holderWithdrawn 1000000
  summary no broadcast
===== PrepareTwoKeyShutdown ok =====
manifests unchanged
dry-run only; no broadcast
```

The cap move is 1 USDC, from 1,000,000 USDC to 1,000,001 USDC. `minIdleBps` moves from 2000 (20%) to 1999. Both are loosening, and both completed on the fork only. The confirmed shutdown and the 1 USDC withdraw are also fork-only. At the postflight, before those demonstrations, the vault was still open and the 1 USDC deposit and withdraw round-tripped.

## Risks

`OWNER_SAFE` is the temporary Security EOA `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2`. Code size 0. It lives on a shared box. Two-key on this module is two keys: that EOA and the guardian EOA `0xb1d573Af3cD813530858E675a977DC9D29E51d89`. There is no Safe, and the testnet profile does not check a threshold.

The vault already holds 60 USDC (50 with the deployer, 10 at the burn address). Enabling the switch removes guardian-alone shutdown. The same switch is what makes loosening possible. On this deployment the timelock wait is 60 seconds, and the guardian's `confirmOperation` is not required for a cap raise or an allocator-parameter loosening. A CRE receiver or keeper-adapter loosening is armed on that contract. On the mainnet profile a Safe guardian calls `confirmWorkflowAdd`, `confirmWorkflowExpiry`, `confirmForwarder`, `confirmMaxNonceGap`, or `confirmMinGas` directly. `confirmOperation` does not arm those. The temporary owner or CL can raise the deposit cap or lower the idle floor after that minute. That is a reason to wait until an owner Kevin controls exists, or to accept the loosening on testnet on purpose.

The v1 module uses a different owner, the deployer `0x578e…13a5`. Sending this calldata there would latch two-key on v1 under that deployer key. This rehearsal does not do that.

## Recommendation

Wait. Leave v2 `twoKeyShutdown` false until `OWNER_SAFE` is a key Kevin controls.

`docs/SHUTDOWN_MODES.md` asks for the switch before depositors enter, from a Safe Kevin controls, with threshold at least 2 on mainnet. This Sepolia vault is already funded, and the owner is the temporary EOA above. Signing now stops the guardian from shutting the vault alone, and it also arms cap raises and allocator loosening on a 60 second timelock those temporary signers already hold.

Accepting it on testnet is the other choice, if the point of the transaction is only to take `shutdownVault` away from the guardian and Kevin is fine with that loosening. The transaction to sign is the one in the table above, from `0x4b7a…AbD2`, and only that. This pull request does not send it, and it does not add a broadcast path.

The v1 module `0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C` is not part of that choice. Its owner is the deployer `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5`, and that key should not enable two-key there.
