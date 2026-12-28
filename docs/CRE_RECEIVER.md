# CRE receiver

`VeriYieldCreReceiver` is the Chainlink CRE consumer for the bounded trading strategy. A workflow does not call the strategy. The Keystone forwarder calls `onReport`. The receiver holds no USDC, WETH, or ETH, and it has no sweep. Every trade still goes through the strategy's own size, oracle, cooldown, exposure, and drawdown checks. Every allocation still goes through `AllocatorGuard.setTargetDebt`.

Nothing here is a broadcast. The constructor and `setWorkflow` reject the repo placeholder workflow ids and owners, and the constructor reverts `EmptyForwarders` when the forwarders array is empty. The fresh-stack dry-run therefore needs a test-only `CRE_RECEIVER_WORKFLOW_*` tuple; a real deploy still waits for the tuple `cre workflow deploy` prints.

## Who may call

Only an allow-listed forwarder. A receiver that can trade or allocate allow-lists one forwarder:

| | |
| --- | --- |
| Production KeystoneForwarder | `0xF8344CFd5c43616a4366C34E3EEE75af79a74482` |

The simulation forwarder `0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5` (`MockKeystoneForwarder.report`) is permissionless. It does not check signatures or the DON config. `VeriYieldCreReceiver` reverts in the constructor and in `setForwarder` if that address is passed, whether or not the receiver is later granted a role. `script/DeployCreSimReceiver.s.sol` deploys a different contract, `CreSimThrowaway`, for simulation. `setTrader` and `setAllocator` probe a contract with a capped `staticcall` to `isForwarder` for that address. The stipend is 50,000 gas. The grant proceeds only when the call succeeds, returns exactly 32 bytes, and decodes to false. A revert, a short or long return, true, or a call that burns more than 50,000 gas is refused. A proxy whose `isForwarder` is a fallback plus a delegatecall often fails that probe. Such a contract needs its own cheap `isForwarder` that returns false. An EOA is still allowed, including a keeper EOA. A contract keeper has to return false from `isForwarder`, the way the current `TestnetKeeper` source does. TL72 is the real boundary for both grants. Two-key is the real boundary for adding a trader. This probe is only a guardrail. `setAllocator` does not consult the two-key switch. Both forwarders had code on `https://sepolia.base.org` when this was written.

Deploy checklist, before TL72 grants trader or allocator: every contract in that grant returns an exact false from `isForwarder` for the simulation forwarder, in one 32-byte word, inside 50,000 gas. The keeper trigger is not an action on this receiver. It is `VeriYieldCreKeeperAdapter` ([CRE_KEEPER_ADAPTER.md](CRE_KEEPER_ADAPTER.md)).

`cre workflow simulate --broadcast` sends through that simulation forwarder. Point it at a separate throwaway. `forge script script/DeployCreSimReceiver.s.sol` deploys `CreSimThrowaway` with only that forwarder. The script does not broadcast, does not grant roles, and does not send tokens. The throwaway has no strategy, guard, module, or timelock.

The TL72 timelock adds or removes forwarders. Adding one needs the guardian two-key switch. Removing one does not. Do not add the simulation forwarder to the wired receiver.

The guardian, or the guardian module, can `pause()`. A paused receiver discards reports. The timelock can `unpause()` as well.

Swapping the receiver is `setTrader` and an allocator add on TL72. Adding the new receiver as a trader needs two-key, same as any new trader. Adding it as an allocator needs `proposeAllocator` and `confirmAllocator`. The old receiver is removed with `setTrader(old, false)` and `setAllocator(old, false)`.

## Metadata

`onReport(bytes metadata, bytes report)`.

Both the production forwarder and the simulation forwarder deliver 64 bytes. 62 bytes is never what they send, and the receiver discards any other length. The layout is packed, not ABI-encoded:

```text
abi.encodePacked(bytes32 workflowId, bytes10 workflowName, address workflowOwner, bytes2 reportId)
```

The first 62 bytes are the identity. The last two are the report id. The id is not an allow-list field.

The allow-list is one tuple, not three independent sets. The key is

```text
keccak256(abi.encode(workflowId, encodedName, workflowOwner))
```

`encodedName` is the `bytes10` in the metadata, not the plaintext. A report whose id, name, and owner are not that exact tuple is discarded.

The workflow name in metadata is:

1. SHA-256 of the plaintext workflow-name.
2. The first 10 hex characters of that hash, lowercase.
3. Those 10 ASCII characters, as `bytes10`.

`encodeWorkflowName` on the contract does this. `"my_workflow"` is `0x62373666336165316465`. The fresh deploy's placeholder plaintext is `veriyield`, which is `0x30316434663137356333`. That string is not the trading workflow's name. The live name is the exact `workflow-name` of the workflow `cre workflow deploy` created. TL72 sets it.

The fresh deploy's workflow id is the placeholder

`0x500458b7d0296adb61feb026e083bcaf242063d3621c1b9d7966cc978f7f3c01`

(`keccak256("veriyield.cre.workflow.placeholder")`). The owner placeholder is `0x278153327E62d01aa0702a1941b58942ABf08f2F`. The real owner is the address from the CRE login, which is not known until that login exists.

TL72 calls `setWorkflow(id, plaintextName, owner, true, expiry)` to add a tuple and `setWorkflow(..., false, 0)` to remove one. `expiry` is a unix timestamp. Zero means the tuple does not expire. Adding needs two-key. The guardian calls `confirmWorkflowAdd` on the receiver. That arms `keccak256(abi.encode("workflow", id, plaintextName, owner, expiry, generation))` for the generation that is current at the call. There is no way to arm a later generation in advance. TL72 spends the arm. Removing the tuple and adding it again needs a new confirmation. A confirmation for a different expiry does not authorize this one.

The same one-shot arm covers every other loosening on this receiver. Clearing or extending an expiry uses `confirmWorkflowExpiry`. Adding a forwarder uses `confirmForwarder`. Raising `maxNonceGap` uses `confirmMaxNonceGap`. Lowering `minGas` uses `confirmMinGas`. Each hash includes the exact new value and that path's generation. After the timelock uses it, the same confirmation does not authorize the loosening again. Shortening an expiry does not need a confirmation. An old tuple can stay allowed while the new one is added. A report for an expired tuple is discarded with `ReportRejected` (`WorkflowExpired`) and does not move the nonce.

`GuardianModule.confirmOperation` does not arm this receiver. The receiver does not read that mapping. The guardian calls `confirmWorkflowAdd`, `confirmWorkflowExpiry`, `confirmForwarder`, `confirmMaxNonceGap`, or `confirmMinGas` on the receiver. When the guardian is a Safe, the Safe calls the receiver directly. The mainnet profile sets `requiresLooseningConfirm()` true, so those arms are required. The testnet profile leaves `requiresLooseningConfirm()` false. `VeriYieldLaunch` constructs the mainnet profile (`testnetMode` false, `enforceSafeThreshold` true). `TestnetDeployer` constructs the testnet profile (`testnetMode` true, `enforceSafeThreshold` false). The module constructor rejects both flags together.

The constructor stores the strategy, the guard, the guardian module, and the timelock only when each address has code. There is no setter that replaces the strategy or the guard.

## Report body

Data Feeds only. There is no Data Streams blob and no Automation upkeep.

```solidity
abi.encode(
    uint8 action,
    uint64 nonce,
    uint64 expiry,
    uint64 chainSelector,
    address receiver,
    bytes payload
)
```

`expiry` is a unix timestamp. `block.timestamp > expiry` is discarded. Nonces start at 1 and are a small increasing counter. A unix timestamp used as the nonce is above the gap and is discarded. A report executes only when `nonce > lastNonce`. The gap is `nonce <= max(lastNonce, highestSeenNonce) + maxNonceGap`. `highestSeenNonce` advances only after the report has passed the forwarder, the workflow tuple, the chain selector, and this receiver. A wrong chain or a wrong receiver does not move it. A later discard, such as a strategy revert, does, so a run of those discards cannot lock the receiver. `maxNonceGap` starts at 1000. TL72 sets it with `setMaxNonceGap`. Raising it needs the guardian two-key switch. It cannot be set above 1_000_000. A nonce above that window is discarded as `NonceGap` and does not move `highestSeenNonce`. A nonce at or below `lastNonce` is discarded as `StaleNonce`. An unauthenticated report does not move `highestSeenNonce`. TL72 can call `resetNonce(uint64)` with no two-key confirmation. It is a recovery tool: it may skip nonces that were seen but never executed, so a later report can start past a discarded stretch. The new value must be strictly greater than `lastNonce` and no further than `max(lastNonce, highestSeenNonce) + maxNonceGap`. A jump to `2^64-1` reverts. A backwards reset would reopen an unexpired older report. The guardian and the forwarder cannot reset.

A discarded report returns from `onReport` without reverting. The Keystone forwarder stores that as a successful transmission and will not deliver it again. The workflow has to monitor `ReportRejected`. `NotForwarder`, `UnknownAction`, `BadPayload`, and `InsufficientGas` revert, which is the path the forwarder can retry.

`chainSelector` must equal the selector stored at construction. On Base Sepolia that is `10344971235874465080`. `receiver` must equal this contract. Either mismatch is discarded and emitted (`WrongChain` or `WrongReceiver`). The call does not revert, so the forwarder will not retry a report that can never succeed here, and the nonce does not move.

| Action | Value | Payload |
| --- | --- | --- |
| `executeTrade` | 1 | `abi.encode(bytes32 intentId, address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint24 poolFee, uint256 deadline)` which is 224 bytes |
| `flattenToUSDC` | 2 | `abi.encode(bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee, uint256 deadline)` which is 160 bytes |
| `setTargetDebt` | 3 | `abi.encode(address strategy, uint256 targetDebt, uint256 maxLossBps)` which is 96 bytes |

Any other action reverts. A payload of the wrong length reverts. The receiver does not change the amounts. If the strategy or the guard reverts, the nonce is not consumed, `ReportRejected` is stored, and the workflow can submit the same nonce again after the cap or cooldown allows it. A wrong forwarder reverts `NotForwarder` and stores nothing.

`tokenIn` and `tokenOut` are still only faucet USDC and WETH, and `poolFee` still has to be a fee the strategy has enabled. `minAmountOut` of 0 lets the strategy's Chainlink floor be the minimum. Passing a higher `minAmountOut` only tightens that floor.

## Gas

Before the strategy or guard call, `gasleft()` must be at least `minGas`. The default is 500_000, which covers `executeTrade` at about 472_000 gas after the EIP-150 63/64 stipend. The timelock may raise the floor. It cannot set the floor under 500_000 or above 2_000_000. Lowering it back toward that default needs two-key. If the strategy's `executeTrade` grows past about 472_000 gas, raise `minGas` toward 600_000. It still cannot pass 2_000_000.

If the call still runs out of gas, the receiver reverts `InsufficientGas` and does not consume the nonce. The forwarder records the transmission as failed, which is retryable. A short stipend used to be caught as a normal strategy failure: the forwarder stored success and the report was gone. That window sat near a `report` gas limit of 382_000 to 400_000.

Set the workflow `gasLimit` around 900_000 to 1_000_000. `onReport` for `executeTrade` is about 472_000 gas, `flattenToUSDC` about 285_000, and the forwarder adds about 190_000 before `onReport`.

## Fork tests

`BASE_MAINNET_RPC_URL`, when set, is the archive endpoint for the Base mainnet swap forks. `BASE_SEPOLIA_RPC_URL`, when set, is the endpoint for the Sepolia forwarder forks. Neither URL is logged. The mainnet tests pin block 70_472_711 when that endpoint can serve it, and otherwise use the head the endpoint will serve. If the fork cannot be created, the test calls `vm.skip` and does not fail.

## Fresh stack

`bash script/dry-run-fresh-stack.sh` deploys the receiver after the Safe turns on two-key, then TL72 grants it trader on the strategy and allocator on the guard. The allow-list is the production forwarder only. The placeholder trader stays. Shutdown still runs at the end of that rehearsal, so the new vault is closed on the fork. The script does not broadcast.
