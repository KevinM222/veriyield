# VeriYield CRE writer

One Chainlink CRE workflow with two cron handlers and one shared config. The read-only monitor stays in `cre/peg-rate-verification/`. Together those are the two workflows in this repo.

This workflow is **Base Sepolia only**. Mainnet is not configured. `keeperAdapter` and `rebalancerAdapter` are placeholder addresses with no code until those contracts are deployed.

## Handlers

Handler 0, keeper, cron `0 0 */12 * * *`:

1. Read `TestnetKeeper.preview()` and the keeper adapter nonce at the **latest** block. Finalized Base Sepolia blocks trail by about 23 minutes and would give a stale nonce.
2. Encode the action-4 poke with `cre/peg-rate-verification/creKeeperReport.ts`. Expiry uses DON time (`runtime.now()`).
3. If the poke is due, `runtime.report(prepareReportRequest(encoded)).result()`, then `EVMClient.writeReport` with `gasLimit: "950000"`. Fail unless `txStatus` is SUCCESS, a `txHash` is present, and `receiverContractExecutionStatus` is success.

Handler 1, rebalancer, cron `0 0 6,18 * * *` (offset from the keeper):

1. Read the v2 vault, strategy, AllocatorGuard, USDC/USD feed, and the rebalancer adapter at the latest block.
2. **SKIP** unless the adapter returns nonce state (it has code) and `AllocatorGuard.allocators(adapter)` is true. Also SKIP if `paused()` is true.
3. Build the allocation proposal with the existing Agent 3A engine, then call `previewSetTargetDebt`. SKIP if that view reverts (sequencer) or returns a non-zero reason (feed staleness, depeg, guardrails, delta).
4. Encode the action-5 report with `cre/peg-rate-verification/creRebalancerReport.ts` and write it the same way as the keeper handler.

Each handler uses at most two EVM reads (one Multicall3, plus the rebalancer preview). There is no config flag that enables rebalancing: changing config changes the workflow id. The handler stays inert until the adapter is deployed and the allocator grant is approved and executed.

## Simulate (no broadcast)

From `cre/`:

```bash
cd veriyield-writer && npm ci && cd ..
cre workflow simulate veriyield-writer --target sepolia-settings --non-interactive --trigger-index 0
cre workflow simulate veriyield-writer --target sepolia-settings --non-interactive --trigger-index 1
```

Both commands must exit 0 while the adapter addresses are placeholders. Do **not** pass `--broadcast`.

## Deploy

Deploy needs CRE deploy access and Kevin's approval. Nothing in this directory runs `cre workflow deploy` or `cre workflow activate`.

After every deploy, allow-list the new workflowId, name and org-owner tuple on BOTH adapters through the timelock. The rebalance handler stays inert until `setAllocator(rebalancer adapter)` is approved and executed. On `AllocatorGuard`, adding an allocator is the two-key path `proposeAllocator` then `confirmAllocator`; `setAllocator(who, true)` reverts `TwoKeyRequired`, and `setAllocator(who, false)` only removes.
