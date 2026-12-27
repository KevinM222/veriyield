# Fresh v2 redeploy on Base Sepolia

Build-only package for a new VeriYield v2 stack on chain **84532**. Nothing in this page has been broadcast. No private key is read. The dashboard still reads `contracts/deployments/base-sepolia.json` (v1). This rehearsal does not switch that file.

Kevin's Safe is the `GuardianModule` owner (Dec 14). Pass it as `OWNER_SAFE`. The script does not hardcode that address. Two-key shutdown stays off. Adding an allocator needs timelock 72 and the guardian. Removing one needs either key. See [SETALLOCATOR_TWO_KEY.md](SETALLOCATOR_TWO_KEY.md).

The CRE keeper adapter source is unchanged on this branch. The constructor stays `constructor(Init memory init, address[] memory forwarders)` with `Init = (keeper, guardianModule, timelock, chainSelector, workflowId, workflowName, workflowOwner)`. This script reads that tuple from `CRE_KEEPER_WORKFLOW_ID`, `CRE_KEEPER_WORKFLOW_NAME`, and `CRE_KEEPER_WORKFLOW_OWNER`, and reverts on a missing, zero, whitespace-only, placeholder, or simulation-forwarder value. It then passes the tuple into the adapter constructor, which is what the K-1 note asks for.

## Script and candidate file

| | |
| --- | --- |
| Script | `contracts/script/RedeployV2Fresh.s.sol` (`RedeployV2Fresh`) |
| Dry-run wrapper | `contracts/script/dry-run-redeploy-v2-fresh.sh` |
| Fork test | `contracts/test/RedeployV2Fresh.t.sol` |
| Pin | Base Sepolia block **72,539,000** (`PRE_SHUTDOWN_FORK_BLOCK`) |
| Candidate manifest | `contracts/deployments/base-sepolia.v2.redeploy.json` |
| Live dashboard manifest | `contracts/deployments/base-sepolia.json` (not written) |
| Existing v2 candidate | `contracts/deployments/base-sepolia.next.json` (not written) |
| Monitor input | `contracts/deployments/base-sepolia.v2.redeploy.json` via `cre/peg-rate-verification/v2CandidateManifest.ts`. `contracts/deployments/base-sepolia.v2.json` is not written. |

The candidate path is fixed. `VERIYIELD_WRITE_MANIFEST=true` reverts. `--broadcast` reverts.

## Environment

Every role and address is required. A missing or zero value reverts. Chain 8453 reverts before any deploy.

| Variable | Role |
| --- | --- |
| `OWNER_SAFE` | GuardianModule owner. Must be a contract whose `getThreshold()` is at least 2. Must not be the guardian. |
| `VERIYIELD_GUARDIAN` | Guardian EOA on the new module. |
| `VERIYIELD_ALLOCATOR` | First allocator written in the guard constructor. |
| `VERIYIELD_PROPOSER` | Proposer (and executor) on both timelocks. Schedules `proposeAllocator(keeper)`. |
| `VERIYIELD_EXECUTOR` | Executor (and proposer) on both timelocks. Executes that grant. |
| `VERIYIELD_SIGNER` | Testnet signer / deployer. Must hold no vault role and no timelock role after setup. |
| `VERIYIELD_PROPOSER2` | Optional second proposer and executor. Zero skips it. |
| `CRE_KEEPER_WORKFLOW_ID` | `bytes32` workflow id from `cre workflow deploy`. Missing or zero reverts. The repo placeholder ids revert. |
| `CRE_KEEPER_WORKFLOW_NAME` | Plaintext workflow name. Missing, empty, or whitespace-only reverts. |
| `CRE_KEEPER_WORKFLOW_OWNER` | Workflow owner from `cre workflow deploy`. Missing or zero reverts. The simulation forwarder and the repo placeholder owners revert. |
| `BASE_SEPOLIA_RPC_URL` | Optional. Default `https://sepolia.base.org`. |

Do not set `VERIYIELD_TESTNET_PRIVATE_KEY`, `PRIVATE_KEY`, or `ETH_PRIVATE_KEY` for this dry-run. The wrapper unsets them and refuses a broadcast flag.

Owner, guardian, and allocator must be three different addresses. The signer must not be the Safe, the guardian, the allocator, the proposer, or the executor. After the timelocks are deployed, the guardian must not be timelock 48 or timelock 72.

## CRE workflow tuple (K-1)

`docs/CRE_KEEPER_ADAPTER.md` records K-1: the old adapter dry-run hardcoded a placeholder workflow id. Adding the real tuple later with `setWorkflow` needs `twoKeyShutdown`, which is false on the live module.

At the real deploy, run `cre workflow deploy` first and copy the tuple it prints:

1. workflow id → `CRE_KEEPER_WORKFLOW_ID`
2. workflow name → `CRE_KEEPER_WORKFLOW_NAME`
3. workflow owner → `CRE_KEEPER_WORKFLOW_OWNER`

The redeploy script passes those three values into `VeriYieldCreKeeperAdapter.Init`. The constructor allow-lists that tuple. Do not deploy the adapter with a placeholder and plan to add the real id later unless Kevin separately approves turning two-key on.

The adapter allow-lists only the production forwarder `0xF8344CFd5c43616a4366C34E3EEE75af79a74482`. It does not receive the allocator role. The keeper does.

## Deploy and role-grant order

Do these in order. The fork dry-run follows the same order.

1. **Pre-checks.** Chain is 84532. `OWNER_SAFE` has code and threshold ≥ 2. Every required env value is non-zero. Signer is distinct. Live v1 vault and the current v2 vault are left untouched.
2. **Timelock 48**, then **timelock 72**. Delay 60 seconds. Admin is the signer. Proposer and executor come from env.
3. **Vault** (`TestnetVault`). Role manager is still the signer.
4. **GuardianModule**. `OWNER_SAFE` is the Safe from env. Testnet profile (`testnetMode` true, `enforceSafeThreshold` false).
5. Grant `CANCELLER_ROLE` on both timelocks to the module. Signer renounces `DEFAULT_ADMIN_ROLE` on both. Each timelock keeps admin of itself.
6. **Sequencer bypass**, then **deposit hook**. Module `setHook` and `close`.
7. **Strategy** (`TestnetDirectAaveStrategy`). Emergency admin is the module. Aave supply can credit 1–2 units less than the amount sent. The vault books the credited amount, so booked debt does not exceed what the strategy can return. That drop also shrinks `totalAssets` by 1–2 units. A later manual `setTargetDebt` in the same epoch that asks for the previous amount can revert `EpochMoveExceeded` because the 25% budget is computed from the lower `totalAssets`. Re-read `totalAssets` and `movedThisEpoch` and leave 2 units of headroom. The CRE rebalancer already caps to the remaining budget.
8. **Reporter**.
9. **AllocatorGuard**. Constructor allocator is `VERIYIELD_ALLOCATOR`. That address is the deploy-time bootstrap allocator. `sealBootstrap` closes further bootstrap adds. A later keeper grant uses two keys.
10. **Role manager**. Seed 10 USDC to `0xdead`. Set the deposit hook. Add the strategy and max debt. Hand the vault role manager over. `grantLaunchRoles`. Close. Signer vault roles become 0. TL72 gets 3207. TL48 gets 256. Guard gets 64. Reporter gets 32. Module gets 8384.
11. **TestnetKeeper**, bound to the new vault, strategy, reporter, and guard. Deployed only after those four exist.
12. **CRE keeper adapter**, bound to that keeper, the new module, and timelock 72, with the workflow tuple from env. Production forwarder only.
13. **CRE rebalancer adapter**, bound to the new vault, strategy, guard, module, and timelock 72, with `CRE_REBALANCER_WORKFLOW_*`. Production forwarder only. Not granted allocator.
14. **Role grant.** Proposer schedules `AllocatorGuard.proposeAllocator(keeper)` on timelock 72. After the delay, executor executes. The guardian then calls `confirmAllocator(keeper)`. Neither CRE adapter is made an allocator. The original allocator stays. The keeper adapter does not need the allocator role.
14. **Post-checks** below. Write `deployments/base-sepolia.v2.redeploy.json` with `"broadcast": false`.
15. Stop. Do not copy the candidate over `base-sepolia.json`. Do not enable two-key. Do not register the CRE workflow until Kevin says so.

## Pre-checks

From `contracts/`:

```bash
# Public RPC is enough. Do not export a private key.
export BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
# Fill every required variable from the table above, including OWNER_SAFE
# and the tuple `cre workflow deploy` prints.
bash script/dry-run-redeploy-v2-fresh.sh
```

The wrapper runs `forge test --match-contract RedeployV2Fresh`. That suite forks block 72,539,000, deploys a threshold-2 Safe on the fork (not Kevin's Safe), runs the full deploy and role setup, asserts the final state, writes the candidate, then deletes it. The live, next, and v2 monitor files must be unchanged.

Also confirm:

- `cast chain-id --rpc-url https://sepolia.base.org` is 84532.
- Kevin's Safe `getThreshold()` is at least 2, and the Safe is not the guardian.
- The signer holds at least 10 faucet USDC for the seed, and enough ETH for gas, only after Kevin approves a real broadcast. This PR does not broadcast.

## Post-checks

After a fork dry-run, or after a later approved broadcast:

- `GuardianModule.OWNER_SAFE()` equals `OWNER_SAFE`.
- `twoKeyShutdown()` is false.
- Vault roles: signer 0, TL72 3207, TL48 256, guard 64, reporter 32, module 8384.
- Signer has no `DEFAULT_ADMIN_ROLE`, `PROPOSER_ROLE`, `EXECUTOR_ROLE`, or `CANCELLER_ROLE` on either timelock.
- Proposer has `PROPOSER_ROLE`. Executor has `EXECUTOR_ROLE`. Module has `CANCELLER_ROLE`. `EXECUTOR_ROLE` is not granted to `address(0)`.
- `allocators(VERIYIELD_ALLOCATOR)` and `allocators(keeper)` are true. `allocators(adapter)` is false.
- Adapter `KEEPER()` is the new keeper. `isForwarder` is true for the production forwarder and false for the simulation forwarder.
- Seed shares at `0xdead` are at least 10 USDC.
- `deployments/base-sepolia.json` still names the v1 vault `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`.

## Rollback

This package does not send a transaction, so a failed dry-run needs no on-chain rollback. Delete `deployments/base-sepolia.v2.redeploy.json` if a local run left it behind. The live dashboard file is not an output of this script.

If a later approved broadcast stops mid-way:

- Do not point the dashboard at a partial stack.
- A vault whose role manager is still the signer is not handed off. Do not grant launch roles by hand.
- If launch roles are already written and the signer still holds a timelock admin role, the signer must `renounceRole(DEFAULT_ADMIN_ROLE, signer)` on that timelock before the stack is treated as set up.
- If the keeper grant is scheduled and not executed, the proposer or the module can cancel it. Do not execute a grant against the wrong keeper.
- Leave the current live v2 vault `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` as it is. This redeploy does not migrate shares and does not shut that vault.

A real broadcast still needs Kevin's explicit go-ahead. This page is not that go-ahead.
