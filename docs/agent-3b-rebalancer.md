# Agent 3B: Rebalancer (execute)

Agent 3B turns an approved Agent 3A allocation proposal into a CRE report for `VeriYieldCreRebalancerAdapter`. The adapter's only action is 5. It calls `AllocatorGuard.setTargetDebt` and nothing else. Guard limits stay in force. The adapter adds feed, strategy, and per-report delta checks. It cannot loosen a cap, the idle floor, the 24h budget, the cooldown, or the loss cap.

Nothing in this package is deployed, broadcast, or registered. `executeEnabled` is false. Every decision has `mode: "simulation"` and `sent: false`.

## Contract

`contracts/src/VeriYieldCreRebalancerAdapter.sol`

- Workflow identity and forwarder checks match the keeper adapter, including placeholder, whitespace, and simulation-forwarder rejection.
- Production forwarder only: `0xF8344CFd5c43616a4366C34E3EEE75af79a74482`.
- Report: `abi.encode(uint8 action, uint64 nonce, uint64 expiry, uint64 chainSelector, address receiver, bytes payload)` with action 5 and payload `abi.encode(strategy, targetDebt, maxLossBps)`.
- Replay protection is the adapter's own nonce stream.
- `maxDeltaBps` defaults to `BaseConstants.EPOCH_MOVE_BPS` (2500).
- USDC/USD must be fresh (`BaseConstants.STALENESS`) and inside `DEPEG_MIN`/`DEPEG_MAX`.
- Before `setTargetDebt`, the adapter reads the constructor `sequencerFeed` (`latestRoundData`: answer 0 = up, 1 = down). It reverts `SequencerDown` when the sequencer is down, `SequencerGracePeriod` when it came back up less than `SEQUENCER_GRACE_PERIOD` ago (constructor `0` selects the 3600s default), and `SequencerBadRound` / `SequencerUnreadable` for a stale or invalid round. `address(0)` is rejected. Base Sepolia has no official sequencer feed, so the dry-run deploy uses the v2 manifest `sequencerBypass` (`TestnetSequencerBypass`). Base mainnet's documented feed is `BaseConstants.SEQUENCER_FEED` (`0xBCF85224fc0756B9Fa45aA7892530B47e10b6433`, [L2 sequencer feeds](https://docs.chain.link/data-feeds/l2-sequencer-feeds)); this adapter still refuses chain 8453.
- The adapter is not an allocator at deploy. A later grant waits for Kevin and, on a fresh guard, needs timelock 72 plus the guardian.

Dry-run deploy: `contracts/script/DeployCreRebalancerAdapter.s.sol`. `--broadcast` reverts. The v2 fresh redeploy deploys the adapter after the keeper adapter and does not grant it allocator.

Env for a real tuple, after `cre workflow deploy`:

| Variable | Field |
| --- | --- |
| `CRE_REBALANCER_WORKFLOW_ID` | workflow id |
| `CRE_REBALANCER_WORKFLOW_NAME` | plaintext name |
| `CRE_REBALANCER_WORKFLOW_OWNER` | workflow owner |
| _(none)_ | `sequencerFeed` is read from `deployments/base-sepolia.v2.json` field `sequencerBypass`. Grace `0` in the constructor selects 3600s. No new secret or env key. |

CI dry-run uses fake values. Unset env keeps the placeholder tuple, which the constructor rejects.

## CRE path

From `cre/peg-rate-verification`:

```bash
npm run rebalancer:execute -- --mode fixture --scenario live-9dec
```

The v2 CRE handler reads the 3A snapshot, encodes the 3B report when an adapter address is set, and never calls `writeReport`. `--execute`, `--broadcast`, `--send`, `--sign`, and `--private-key` exit 3.

Fail-closed holds include stale feeds, depeg, a 3A hold, a guard check that would revert, a missing adapter, and `EXECUTE_DISABLED`.

## Approvals Kevin still needs

1. Deploy `VeriYieldCreRebalancerAdapter` on Base Sepolia with the real workflow tuple.
2. On a fresh guard: timelock 72 `proposeAllocator(adapter)`, then guardian `confirmAllocator(adapter)`. The live guards still use one-key `setAllocator` until redeploy.
3. Hosted CRE workflow registration and a later decision to set `executeEnabled`.

Until those three, status and `/api/agent-activity` show 3B as not deployed, simulation, `sent: false`, with the informational note `v2-3b-execute-pending`.
