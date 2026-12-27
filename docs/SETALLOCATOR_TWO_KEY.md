# Allocator add and remove

Kevin's decision, 26 Dec 2026: **two keys to add, one key to remove.**

This page replaces the earlier one-key / two-key comparison. The live v1 and live v2 guards still run the old one-key `setAllocator`. A fresh deploy of `AllocatorGuard` uses the rule below.

## What changed

An allocator is an address that may call `AllocatorGuard.setTargetDebt`. Adding one now needs both:

1. Timelock 72 (`proposeAllocator`)
2. The guardian EOA or the guardian module (`confirmAllocator`)

Either key may go first. The add lands when both have approved and the pending round has not expired. Pending adds last `BaseConstants.ALLOCATOR_ADD_TTL` (7 days), the same window as shutdown. The timelock or the guardian may `cancelAllocatorAdd`. An expired round cannot be completed; cancel it, then start a new one. Generation counters stop a cancelled or completed round from being replayed.

`setAllocator(who, true)` reverts `TwoKeyRequired`. `setAllocator(who, false)` removes with one key: timelock 72, the guardian, or the guardian module. A compromised allocator can be cut off without waiting for the second key.

`GuardianModule.confirmOperation` does not arm an allocator add. The guardian calls `confirmAllocator` on the guard, the same pattern as the CRE adapter `confirm*` functions.

This rule does not wait for `enableTwoKeyShutdown`. Loosening a cap still does.

## Role matrix

| Action | Who | Keys |
| --- | --- | --- |
| Constructor allocator | Deployer, once | Deploy ceremony |
| `bootstrapAllocator` before `sealBootstrap` | Deployer, once | Deploy ceremony |
| Propose or finish an add | Timelock 72 | One of the two add keys |
| Confirm or finish an add | Guardian or guardian module | The other add key |
| Cancel a pending add | Timelock 72 or guardian / module | One key |
| Remove an allocator | Timelock 72 or guardian / module | One key |
| `VeriYieldRoleManager` launch bits | Deployer, then TL72 for later role writes | Unchanged. The manager pins `DEBT_MANAGER` to the guard. It does not keep the allocator allow-list. |

## Deploy-time setup

The constructor writes the first allocator and marks `allocatorAddApproved`. Before `sealBootstrap`, the deployer may call `bootstrapAllocator` for any extra initial allocator, including a keeper that must exist at deploy. After the seal, bootstrap reverts. Later adds use the two-key path.

The CRE keeper adapter does not need the allocator role. The keeper does. On a fresh v2 redeploy the constructor allocator is `VERIYIELD_ALLOCATOR`. After the keeper is deployed and bootstrap is already sealed, timelock 72 schedules `proposeAllocator(keeper)`, the executor finishes that call, and the guardian calls `confirmAllocator(keeper)`. Neither CRE adapter is made an allocator.

## Live stacks

`PrepareV2Keeper`, `EnableTestnetKeeper`, and `RotateV2Signers` still target the live guards, which do not have `proposeAllocator`. Those scripts keep the old `setAllocator` selector. Do not point them at a freshly deployed guard.
