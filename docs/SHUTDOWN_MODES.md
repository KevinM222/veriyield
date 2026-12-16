# Shutdown modes

How `GuardianModule` shuts a vault, what that does to deposits and withdrawals, and what is live on Base Sepolia. This page describes the current contracts. It does not send a transaction.

The module is de-risk only. It cannot raise a cap, pause withdrawals, move fees, or send tokens to an arbitrary address. Vault shutdown starts guardian-alone. The owner turns on a one-way two-key switch, and after that the guardian needs the owner to confirm.

## Who does what

| Action | Caller | When it works |
| --- | --- | --- |
| `shutdownVault` | `guardian` | `twoKeyShutdown` is false, and the vault is not already shut. Mode `0` (`MODE_GUARDIAN`). |
| `enableTwoKeyShutdown` | `OWNER_SAFE` | The switch is still false. On the mainnet profile, `OWNER_SAFE.getThreshold()` must be at least 2. |
| `proposeShutdown` | `guardian` | Any time. Sets a 7-day expiry (`BaseConstants.SHUTDOWN_TTL`). A new proposal replaces the previous expiry. |
| `confirmShutdown` | `OWNER_SAFE` | A proposal exists and `block.timestamp` is still within that expiry. The timestamp equal to the expiry still confirms. One second later reverts `NoProposal`. |

Anyone else reverts `NotGuardian` or `NotOwner`.

`enableTwoKeyShutdown` is one-way. The second call reverts `TwoKeyOn`. There is no function that sets `twoKeyShutdown` back to false. `M3_REPORT.md` records that as invariant I11.

The mainnet launch (`VeriYieldLaunch`) constructs the module with `testnetMode = false` and `enforceSafeThreshold = true`. Those two flags cannot both be true. With the threshold flag on, an EOA owner reverts `SafeThreshold`, because the `getThreshold()` staticcall fails and the module treats that as threshold 0. A threshold of 1 reverts the same way. Threshold 2 or more latches the switch.

The testnet deploy (`TestnetDeployer`) uses `testnetMode = true` and `enforceSafeThreshold = false`. The owner can latch the switch with one signature. The live Sepolia modules use that profile.

`confirmShutdown` does not read `twoKeyShutdown`. A live proposal can be confirmed while the switch is still off. `M2_REPORT.md` records that. The switch's effect on shutdown is to make `shutdownVault` revert `TwoKeyOn`. Turning the switch on does not itself shut the vault, and it does not touch deposits until a shutdown call lands.

The same switch gates loosening elsewhere. `OracleDepositHook.raiseCap` and a loosening `AllocatorGuard.setParams` revert until `twoKeyShutdown` is true. On the mainnet profile those two calls also need `GuardianModule.confirmOperation` of the exact hash from the guardian. `requiresLooseningConfirm()` is that mainnet flag: `VeriYieldLaunch` sets it true, and `TestnetDeployer` leaves it false. The constructor rejects a module that is both testnet mode and threshold-enforcing. On the testnet profile the timelock can loosen those two calls once the switch is on. Testnet timelocks use a 60-second delay.

CRE receiver and keeper-adapter loosenings do not use `confirmOperation`. The guardian calls `confirmWorkflowAdd`, `confirmWorkflowExpiry`, `confirmForwarder`, `confirmMaxNonceGap`, or `confirmMinGas` on that contract. A Safe guardian calls the contract directly. See [CRE_RECEIVER.md](CRE_RECEIVER.md) and [CRE_KEEPER_ADAPTER.md](CRE_KEEPER_ADAPTER.md).

## What a shutdown call does

Both shutdown paths call `_shutdown`, which stores `shutdownAt` and calls `vault.shutdown_vault()`. The event `VaultShutdown` carries the caller and the mode (`0` guardian-alone, `1` two-key). `confirmShutdown` also sets `shutdownConfirmed`, `confirmedAt`, and `confirmedExpiry` (the proposal's expiry) before that call.

`shutdownVault` checks the switch first, so once two-key is on it reverts `TwoKeyOn` even if the vault is already shut. A second shutdown on the guardian-alone path reverts `AlreadyShutdown`.

### Deposits and withdrawals

On `TestnetVault` (the Base Sepolia vault):

- `shutdown_vault` sets `shutdown`. The caller must hold `EMERGENCY_MANAGER` (role bit 8192). The launch grants that bit only to the guardian module, and `VeriYieldRoleManager` refuses to remove it from the module or to give it to anyone else.
- `maxDeposit` and `maxMint` return 0. `deposit` and `mint` revert `BadAmount`.
- `withdraw`, `redeem`, `maxWithdraw`, and `maxRedeem` ignore the flag. A holder can exit the full share balance, including assets the vault pulls back from the strategy to pay them.

Yearn VaultV3 (`yearn-vaults-v3` v3.0.4, the shape the mainnet launch uses) closes deposits by clearing the deposit-limit module and setting `deposit_limit` to 0. Its withdraw path does not read the shutdown flag, so withdrawals stay open there as well. The mainnet hook also starts paused, which is a separate deposit gate.

### Strategy and allocations

`shutdownVault` does not call `shutdownStrategy`, `emergencyWithdraw`, or `deallocate`. Debt stays where it is. The strategy's own shutdown flag stays false.

On the testnet vault that is a wider hole than Yearn. Yearn's `_update_debt` forces the target to 0 while the vault is shut, so a debt update can only pull funds. `TestnetVault.update_debt` has no shutdown check, so a later call can still push idle into the strategy. `AllocatorGuard.setTargetDebt` does not check the vault flag either. `test_testnetVaultShutdownStillAcceptsAHigherDebtTarget` covers the vault function. The contracts are unchanged; see Concerns below.

After the vault flag is set, `GuardianModule.deallocate` accepts a loss above the usual 10 bps (`MAX_LOSS_BPS`). That is the exit path for a lossy unwind. The guard's own `setTargetDebt` still caps loss at 10 bps.

`shutdownStrategy` and `emergencyWithdraw` are separate guardian calls. They require `strategy.emergencyAdmin()` to be the module. On v2 that address is the v2 module. On v1 the strategy runtime has no `emergencyAdmin`, `shutdownStrategy`, or `isShutdown` (those calls revert with empty data), so the module cannot shut that strategy or pull aTokens through `emergencyWithdraw`. Holders still exit through the vault, which calls `strategy.withdraw`.

## Recovery

There is no unshutdown. `TestnetVault` has no function that clears `shutdown`. `GuardianModule` never clears `shutdownAt` or `shutdownConfirmed`. The role manager cannot take `EMERGENCY_MANAGER` off the module. The owner Safe has no vault role and cannot call `shutdown_vault` itself.

Exit is the holder calling `withdraw` or `redeem`. The guardian can, as separate transactions, lower max debt, `deallocate` (with the wider loss allowance once the vault is shut), and on v2 call `shutdownStrategy` and `emergencyWithdraw` so the strategy's loose USDC is what the vault pays out. The CRE check `shutdown-flags` treats a recorded shutdown as something this monitor cannot reverse.

## Live Base Sepolia

Read-only `eth_call` against `https://sepolia.base.org` at block **69,536,608** (2026-12-09 15:13:10 UTC). `LiveShutdownStateTest` forks that block. Both modules are the testnet profile: `testnetMode` true, `enforceSafeThreshold` false, `closed` true, runtime 7,532 bytes. Both owners and the guardian are EOAs (code size 0). Neither vault is shut. `shutdownAt`, `twoKeyEnabledAt`, and `shutdownProposalExpiry` are 0. `shutdownConfirmed` is false. There is no open proposal.

The guardian on both modules is `0xb1d573Af3cD813530858E675a977DC9D29E51d89`. That one key can call `shutdownVault` on either vault today.

### v2

| Field | Value |
| --- | --- |
| GuardianModule | [`0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD`](https://sepolia.basescan.org/address/0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD) |
| Vault | [`0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0`](https://sepolia.basescan.org/address/0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0) |
| `OWNER_SAFE` | [`0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2`](https://sepolia.basescan.org/address/0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2) (temporary Security EOA) |
| `twoKeyShutdown` | `false` |
| Vault `isShutdown` | `false` |
| Assets | 60 USDC, all idle, debt 0, supply 60 USDC |
| Strategy | `0xF601913951B09889067BaDC2ebD582ec9366db46`, `isShutdown` false, `emergencyAdmin` is the v2 module |
| Module roles on the vault | 8384 (`EMERGENCY_MANAGER` \| `MAX_DEBT_MANAGER` \| `DEBT_MANAGER`) |
| `maxDeposit` | open at this block |

### v1

The manifest in `contracts/deployments/base-sepolia.json` still points here.

| Field | Value |
| --- | --- |
| GuardianModule | [`0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C`](https://sepolia.basescan.org/address/0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C) |
| Vault | [`0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`](https://sepolia.basescan.org/address/0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2) |
| `OWNER_SAFE` | [`0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5`](https://sepolia.basescan.org/address/0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5) (also `DEPLOYER`, an EOA) |
| `twoKeyShutdown` | `false` |
| Vault `isShutdown` | `false` |
| Assets | 10 USDC total, idle 6.000001 USDC, debt 3.999999 USDC, supply 10 USDC |
| Strategy | `0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD` (3,090 bytes). `isShutdown`, `emergencyAdmin`, and `shutdownStrategy` revert |
| Module roles on the vault | 8384 |
| `maxDeposit` | open at this block |

## Mainnet recommendation

Enable two-key before depositors can enter, and make `OWNER_SAFE` a Safe that Kevin controls.

The launch transaction is built to finish with the switch **off**. `PostDeployAssertions` reverts if `twoKeyShutdown` is already true, and the deposit hook is deployed paused. The follow-up, before TL48 `unpauseDeposits`, is `enableTwoKeyShutdown` from that Safe. Until that call, `shutdownVault` is a single guardian transaction. After it, shutdown is `proposeShutdown` from the guardian and `confirmShutdown` from the Safe, inside 7 days.

`OWNER_SAFE` has to be a Safe with `getThreshold() >= 2`. An EOA cannot pass `enableTwoKeyShutdown` on the mainnet profile. The Sepolia owners are EOAs (`0x4b7a…AbD2` on v2, `0x578e…13a5` on v1). Those addresses are the wrong shape for mainnet. The guardian should also be a key the Safe does not collapse into a single person who can both propose and confirm.

Turning the switch on does not shut the vault. It removes the guardian-alone path, and it is also what later allows a timelock cap raise or a loosened allocator parameter. On mainnet those hook and guard calls still wait out TL48 or TL72 and need the guardian's `confirmOperation` on the exact hash. A CRE receiver or keeper-adapter loosening is armed on that contract, not with `confirmOperation`. A Safe guardian calls the receiver or the adapter directly.

Enabling two-key on the live Sepolia modules is a transaction from the owner EOA of that module. It needs Kevin's go-ahead. This change does not broadcast it, does not read a key, and does not modify the contracts.

## Concerns

These are observations. The contracts in this change are untouched.

1. **Single-key shutdown is live on both vaults.** `twoKeyShutdown` is false on v1 and v2, and the shared guardian EOA can shut either vault alone. Both owners are EOAs, and the testnet profile skips the Safe-threshold check, so each owner can also latch two-key with one signature. After that latch, shutdown needs the guardian plus that same EOA. That is two keys. It is not a Safe.

2. **Testnet shutdown does not freeze or unwind debt.** `TestnetVault.shutdown_vault` only sets the flag. Deposits close and withdrawals stay open, which matches the intended holder experience. A later `update_debt` can still increase strategy debt. Yearn VaultV3 v3.0.4 forces the debt target to 0 while shut, so the next debt update pulls funds and cannot add debt. A guardian who shuts the testnet vault and expects Aave exposure to stop still has to `deallocate` or, on v2, `shutdownStrategy` and `emergencyWithdraw`.

3. **v1 has no strategy-shutdown surface.** `GuardianModule.shutdownStrategy` and `emergencyWithdraw` call functions the v1 strategy runtime does not implement. Vault-level shutdown and holder withdrawals still work. v2's strategy does implement them, and at this block it is not shut down.
