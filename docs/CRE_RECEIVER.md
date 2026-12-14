# CRE receiver

`VeriYieldCreReceiver` is the Chainlink CRE consumer for the bounded trading strategy. A workflow does not call the strategy. The Keystone forwarder calls `onReport`. The receiver holds no USDC, WETH, or ETH, and it has no sweep. Every trade still goes through the strategy's own size, oracle, cooldown, exposure, and drawdown checks. Every allocation still goes through `AllocatorGuard.setTargetDebt`.

Nothing here is a broadcast. The fresh-stack dry-run allow-lists a placeholder workflow id. Replace that id with the one `cre workflow deploy` prints before any production report.

## Who may call

Only an allow-listed forwarder. On Base Sepolia those start as:

| | |
| --- | --- |
| Production KeystoneForwarder | `0xF8344CFd5c43616a4366C34E3EEE75af79a74482` |
| Simulation forwarder | `0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5` |

Both had code on `https://sepolia.base.org` when this was written. The TL72 timelock adds or removes forwarders. Adding one needs the guardian two-key switch. Removing one does not.

The guardian, or the guardian module, can `pause()`. A paused receiver discards reports. The timelock can `unpause()` as well.

Swapping the receiver is `setTrader` and `setAllocator` on TL72. Adding the new receiver as a trader needs two-key, same as any new trader. The old receiver is removed with `setTrader(old, false)` and `setAllocator(old, false)`.

## Metadata

`onReport(bytes metadata, bytes report)`.

The identity is packed, not ABI-encoded:

```text
abi.encodePacked(bytes32 workflowId, bytes10 workflowName, address workflowOwner)
```

That is 62 bytes. Production `KeystoneForwarder` sends 64 bytes: those 62, then a `bytes2` report id. The receiver accepts both lengths and ignores the report id. Any other length is discarded.

All three fields must be allow-listed. The workflow name in metadata is not the plaintext name. It is:

1. SHA-256 of the name string.
2. The first 10 hex characters of that hash, lowercase.
3. Those 10 ASCII characters, as `bytes10`.

`encodeWorkflowName` on the contract does this. `"my_workflow"` is `0x62373666336165316465`. The fresh deploy allow-lists the plaintext name `veriyield`, which is `0x30316434663137356333`.

The fresh deploy's workflow id is the placeholder

`0x500458b7d0296adb61feb026e083bcaf242063d3621c1b9d7966cc978f7f3c01`

(`keccak256("veriyield.cre.workflow.placeholder")`). The owner is the placeholder proposer `0x278153327E62d01aa0702a1941b58942ABf08f2F`. After the real workflow exists, TL72 calls `setWorkflowId(realId, true)` and `setWorkflowId(placeholder, false)`. The simulation forwarder on some networks still omits metadata. A report with no metadata is discarded. Production delivery has to send the 64-byte header.

## Report body

Data Feeds only. There is no Data Streams blob and no Automation upkeep.

```solidity
abi.encode(uint8 action, uint64 nonce, uint64 expiry, bytes payload)
```

`expiry` is a unix timestamp. `block.timestamp > expiry` is discarded. Nonces start at 1. Each accepted report must use a nonce strictly greater than the last accepted one. An equal or lower nonce is discarded and can be retried only if it was never accepted. A gap is allowed.

| Action | Value | Payload |
| --- | --- | --- |
| `executeTrade` | 1 | `abi.encode(bytes32 intentId, address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint24 poolFee, uint256 deadline)` which is 224 bytes |
| `flattenToUSDC` | 2 | `abi.encode(bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee, uint256 deadline)` which is 160 bytes |
| `setTargetDebt` | 3 | `abi.encode(address strategy, uint256 targetDebt, uint256 maxLossBps)` which is 96 bytes |

Any other action reverts. A payload of the wrong length reverts. The receiver does not change the amounts. If the strategy or the guard reverts, the nonce is not consumed, `ReportRejected` is stored, and the workflow can submit the same nonce again after the cap or cooldown allows it. A wrong forwarder reverts `NotForwarder` and stores nothing.

`tokenIn` and `tokenOut` are still only faucet USDC and WETH, and `poolFee` still has to be a fee the strategy has enabled. `minAmountOut` of 0 lets the strategy's Chainlink floor be the minimum. Passing a higher `minAmountOut` only tightens that floor.

## Fresh stack

`bash script/dry-run-fresh-stack.sh` deploys the receiver after the Safe turns on two-key, then TL72 grants it trader on the strategy and allocator on the guard. The placeholder trader stays. Shutdown still runs at the end of that rehearsal, so the new vault is closed on the fork. The script does not broadcast.
