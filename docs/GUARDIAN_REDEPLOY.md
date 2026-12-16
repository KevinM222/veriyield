# Redeploying the v2 GuardianModule

Fork-only rehearsal of replacing the live Base Sepolia v2 `GuardianModule`. `OWNER_SAFE` is immutable, so the temporary Security EOA cannot be rotated in place. A new module has to be deployed with the Safe in the constructor.

Nothing here was broadcast. The script does not read a key, and it does not print one. `src/`, `app/`, `providers.js`, and `deployments/` are unchanged.

The role transfer does not succeed. `VeriYieldRoleManager` pins the live module and reverts `ForbiddenRole` (bit 8192, `EMERGENCY_MANAGER`) both when the new module is granted the guardian roles and when those bits are cleared on the old module. The old module can still shut the vault alone. A contract change is required before this swap can be sent. This pull request does not make that change.

## Order

Do these in order. Steps 2 through 4 are not ready to send.

1. **Rotate the temporary signers.** `docs/SIGNER_ROTATION.md` (PR #115) is the rehearsal. It has not been broadcast. After it lands on chain, `SCHEDULE_FROM` and `EXECUTE_FROM` for this script must be the new proposer and the new executor. This dry-run still schedules as SEC `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2` and executes as CL `0x76360B6e54132e35F009BA5C9467221093b33f75`, because those two still hold the roles.

2. **Redeploy the module with a Safe owner.** This page. Deploy a new `GuardianModule` whose `OWNER_SAFE` is a Safe Kevin controls, with `getThreshold()` at least 2. Then grant that module the vault roles the old one holds, and clear the old module. The timelock batch that would do it reverts. See the contract change below.

3. **Enable two-key.** `docs/TWO_KEY_SHUTDOWN.md` and `docs/SHUTDOWN_MODES.md`. `enableTwoKeyShutdown` is `onlyOwner`. On the live module the owner is still the temporary SEC EOA, and `twoKeyShutdown` is false. Do not latch the switch there as a stand-in for a Safe. Latch it on the module that actually holds `EMERGENCY_MANAGER`, from an owner Kevin controls, and only after he says so.

4. **Switch the manifest.** `deployments/base-sepolia.json` stays the live v1 file. `deployments/base-sepolia.next.json` is the v2 candidate. `deployments/base-sepolia.v2.json` is monitor input. This rehearsal does not edit them. Do not point them at a replacement module until a role transfer can succeed.

## Addresses

Chain 84532. Read from `deployments/base-sepolia.next.json` and checked on the fork.

| Name | Address |
| --- | --- |
| Vault | `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` |
| GuardianModule (live) | `0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD` |
| `OWNER_SAFE` today | `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2` (temporary SEC, code size 0) |
| Guardian | `0xb1d573Af3cD813530858E675a977DC9D29E51d89` |
| Timelock 48 | `0xf0039755b96FC96351C2C8e6637d0De0958fFeCa` |
| Timelock 72 | `0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2` |
| Hook | `0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7` |
| Allocator guard | `0xad43fBe4e03a87DB6F4E741EB7A89b0B8ECe2aAE` |
| Role manager | `0x8D81219A877117A613F2Ce6aF68EF843cF1de325` |
| Strategy | `0xF601913951B09889067BaDC2ebD582ec9366db46` |
| Deployer (also the v2 share holder) | `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5` |

`getMinDelay` on both timelocks is 60 seconds. The names timelock 48 and timelock 72 are labels.

The live module is the testnet profile: `testnetMode` true, `enforceSafeThreshold` false, `closed` true, `twoKeyShutdown` false. Its vault roles are 8384 (`EMERGENCY_MANAGER | MAX_DEBT_MANAGER | DEBT_MANAGER`). It holds `CANCELLER_ROLE` on both timelocks. The hook, the guard, and `strategy.emergencyAdmin()` all name this module. The role manager's `OWNER` is timelock 72, and `GUARDIAN_MODULE` is this module.

## What the dry-run does

From `contracts/`:

```bash
bash script/dry-run-redeploy-guardian.sh
```

The wrapper forks `BASE_SEPOLIA_RPC_URL` (default `https://sepolia.base.org`). It unsets `VERIYIELD_TESTNET_PRIVATE_KEY`, `PRIVATE_KEY`, and `ETH_PRIVATE_KEY`. It refuses `--broadcast`, `--private-key`, `--unlocked`, and `--interactive`. `RedeployGuardianModule` reverts in a broadcast context and reverts on chain 8453.

`OWNER_SAFE` is optional. When it is unset, the script deploys a Safe on the fork. Set it to Kevin's Safe to print calldata for that address. The script still does not sign for a supplied Safe, and it still does not broadcast.

On the default path the script:

1. Deploys a Safe with threshold 2 through the canonical Safe v1.4.1 L2 contracts already on Base Sepolia: singleton `0x29fcB43b46531BcA003ddC8FCB67FFE91900C762`, proxy factory `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`, fallback handler `0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99`. The salt is `keccak256("veriyield.guardian-redeploy.safe")`. The two owners are rehearsal addresses derived inside the script. They are not Kevin's wallets. The scalars are not printed. Do not fund this Safe, and do not reuse it on the live chain.
2. Deploys a new `GuardianModule` with that Safe as `OWNER_SAFE`, the live guardian, the live vault, and both live timelocks. The constructor flags are the mainnet profile: `testnetMode` false, `enforceSafeThreshold` true. `enableTwoKeyShutdown` then reads `getThreshold()` and reverts below 2. The live module is not reconstructed and keeps the testnet profile. The deployer prank calls `setHook` (the live hook) and `close`.
3. Builds one timelock-72 batch: `roleManager.setRole(replacement, 8384)`, then `roleManager.setRole(liveModule, 0)`. SEC schedules it, the script warps 60 seconds, and CL's execute reverts `ForbiddenRole(8192)`. The operation stays pending in the fork simulation only. Vault roles stay 8384 on the live module and 0 on the replacement.
4. Prints a second pair of batches that would `grantRole(CANCELLER_ROLE)` to the replacement and `revokeRole` it from the live module, on each timelock. Those batches are not scheduled. The live module keeps canceller. Revoking it now would remove `cancelTimelockOp` from the only module that can still shut the vault.
5. Deposits 1 USDC and withdraws it while the vault is open.
6. The Safe, with both signatures, calls `enableTwoKeyShutdown`. That succeeds. One owner EOA calling `confirmShutdown` directly reverts `NotOwner`. One Safe signature reverts `GS020`. Both signatures do not shut the vault (`GS013`; the inner `shutdown_vault` reverts `NotAllowed` because the new module has no `EMERGENCY_MANAGER`). A direct call from the Safe address reverts `NotAllowed` the same way.
7. The live guardian then calls `shutdownVault` on the **old** module. That succeeds. `maxDeposit` is 0. A new deposit reverts. The deployer, who holds the migrated shares, withdraws 1 USDC.

v1 is not touched. The hook, the guard, the role manager, and `emergencyAdmin` still name the live module.

`forge test --match-contract RedeployGuardianModule` covers the same path plus the gates: broadcast, chain 8453, empty code, a zero owner, the temporary SEC address, the guardian, an EOA, a threshold of 1, and a threshold of 2.

### This run

`https://sepolia.base.org`, block **69,695,309** (2026-12-10 00:02:10 UTC). Exit 0. Foundry printed `Script ran successfully`. No on-chain execution. The three manifest files were unchanged.

The Safe and the replacement below exist only in that simulation. A later run of `forge script` creates the same Safe address, because the salt and the owners are fixed. The replacement address is the script's `CREATE` and can move. Neither address was broadcast.

| Fork-only result | Value |
| --- | --- |
| Safe | `0x3d21854a8311fB2d953C492ff6e31Fff221ad34d` |
| Threshold | 2 |
| Rehearsal owner A | `0x66E7568cDB06365B644D6D9e42e099F3ea85774B` |
| Rehearsal owner B | `0xfE6121B6BdeAAB6117900AD1dbe6813AcdAf1ba3` |
| Replacement module | `0xf13D09eD3cbdD1C930d4de74808de1f33B6b3D4f` |
| Role-manager revert | `ForbiddenRole(8192)` |
| Live module roles after the batch | 8384 |
| Replacement roles after the batch | 0 |
| `twoKeyShutdown` on the replacement | true, set by the Safe |
| `twoKeyShutdown` on the live module | false. `shutdownVault` does not set the switch |
| Holder withdraw after that shutdown | 1 USDC |

`maxDeposit` before shutdown was 999,940 USDC. The 1 USDC deposit and withdraw round-tripped, and it round-tripped again after the Safe's confirm failed and before the old module shut the vault.

## Contract change required for the live module

This pull request does not upgrade the live vault at `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0`. A new source file does not change that bytecode.

`OWNER_SAFE` has no setter. That part is solved by deploying a new module, which this rehearsal does. What it cannot do is hand the new module the rights the old one has. Four addresses are fixed:

| Contract | Immutable | What it blocks |
| --- | --- | --- |
| `VeriYieldRoleManager` | `GUARDIAN_MODULE` | `setRole` / `addRole` revert `ForbiddenRole(8192)` if `EMERGENCY_MANAGER` is granted to anyone else. `setRole` that drops that bit on the pinned module, and `removeRole` of that bit, revert the same way. `DEBT_MANAGER` is only the guard and the pinned module. `MAX_DEBT_MANAGER` is only timelock 72 and the pinned module. There is no call to `vault.transfer_role_manager`, so a new role manager cannot be installed. The vault's `role_manager` is this contract. |
| `OracleDepositHook` | `GUARDIAN_MODULE` | `pauseFor` and `lowerCap` accept only the live module. The role manager has no deposit-hook setter, so timelock 72 cannot point the vault at a new hook. |
| `AllocatorGuard` | `GUARDIAN_MODULE` | Two-key and loosening confirmation are read from the live module. |
| `TestnetDirectAaveStrategy` | `emergencyAdmin` | `shutdownStrategy` and `emergencyWithdraw` accept only the live module. |

`CANCELLER_ROLE` is the one permission that can move today. The timelock can `grantRole` it to the new module and `revokeRole` it from the old one. Doing that before the vault roles move takes cancel off the module that still holds emergency power. The script prints that calldata and does not send it.

A later change would need a timelocked way to move the guardian role bits, including `EMERGENCY_MANAGER`, from the pinned module to a successor, and a way to point the hook, the guard, and the strategy emergency admin at that successor. Until those exist, `confirmShutdown` on a newly deployed module reverts inside `vault.shutdown_vault`, and the live guardian can still shut the vault with one transaction.

## What Kevin still has to provide

- The Safe address he controls. Threshold at least 2. The owners must not be the guardian, so one person cannot both propose and confirm.
- The guardian address for the new module. Today it is `0xb1d573Af3cD813530858E675a977DC9D29E51d89`. It must not be the Safe.
- An explicit go-ahead before anyone broadcasts. This page is not that go-ahead.
- Base Sepolia ETH for gas on the proposer and the executor, after the signer rotation, and only enough for gas.

Do not reuse the temporary keys, the temporary addresses, or the 60-second delay on mainnet. The rehearsal owners above are not a Safe to deploy for real funds. Their signing material is derived in the script from public labels so the fork can sign, and it is not a key to put in a shell or a file.

## Recommendation

Wait. Leave the live module where it is: `twoKeyShutdown` false, `OWNER_SAFE` the temporary SEC EOA, vault roles 8384.

Do not send the role-manager batch. It reverts, and during the 60 seconds a temporary canceller can cancel it. Do not send the canceller revoke while the old module still has `EMERGENCY_MANAGER`. Do not call `enableTwoKeyShutdown` on the live module to imitate a Safe owner. Do not switch `deployments/base-sepolia.json`.

After the contract change above exists, run this rehearsal again against that bytecode, then ask Kevin before any broadcast.

## Fresh stack, separate from the live module

The live module cannot be pointed at a Safe. A new vault can be constructed with a Safe as `OWNER_SAFE` from the start. `script/DeployFreshStack.s.sol` is that rehearsal. It does not call the live vault, the live module, or the live role manager. It deploys a new vault, the Aave lender, `VeriYieldBoundedTradingStrategy`, the hook, AllocatorGuard, a guardian module, the role manager, TL48, TL72, and the reporter.

The Safe comes from the same v1.4.1 L2 factory and singleton as the rehearsal above, threshold 2. The guardian module is the testnet profile. Kevin's proposer, guardian, allocator, and trader addresses are placeholders, listed in [TRADING_STRATEGY.md](TRADING_STRATEGY.md). The trading strategy's admin is TL72. AllocatorGuard approves it at 1,500 bps, 200,000 USDC absolute, and 100 bps max loss.

On the fork the Safe calls `enableTwoKeyShutdown` (one signature reverts `GS020`, two succeed). TL72 then grants `VeriYieldCreReceiver` trader on the trading strategy and allocator on the guard. The placeholder trader stays. The placeholder guardian calls `proposeShutdown`. The Safe calls `confirmShutdown`. The new vault shuts and `maxDeposit` is 0. The receiver's report encoding is in [CRE_RECEIVER.md](CRE_RECEIVER.md). One fork run on 14 Dec 2026 against `https://sepolia.base.org` did that. Foundry did not report an on-chain execution. The manifests were unchanged.

A loosening of that receiver is not `GuardianModule.confirmOperation`. The guardian calls `confirmWorkflowAdd`, `confirmWorkflowExpiry`, `confirmForwarder`, `confirmMaxNonceGap`, or `confirmMinGas` on the receiver. When the guardian is a Safe, the Safe calls the receiver directly. The keeper adapter uses the same arms on its own contract ([CRE_KEEPER_ADAPTER.md](CRE_KEEPER_ADAPTER.md)). Every contract granted trader or allocator has to return an exact false from `isForwarder` for the simulation forwarder, inside the 50,000 gas probe.

From `contracts/`:

```bash
bash script/dry-run-fresh-stack.sh
```

The wrapper also runs `SeedSepoliaUniPool`, which only reports the existing 0.05% pool. See [TRADING_STRATEGY.md](TRADING_STRATEGY.md). `runAs(true)` reverts `BroadcastRefused`. Chain 8453 reverts. No key is read. This is not a go-ahead to broadcast.
