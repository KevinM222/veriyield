# VeriYield CRE writer

One Chainlink CRE workflow with two cron handlers and one shared config. The read-only monitor stays in `cre/peg-rate-verification/`. Together those are the two workflows in this repo.

Base Sepolia stays `config.sepolia.json` with the live addresses unchanged. Other EVM chains have their own config and simulation target. A chain whose manifest vault is empty stays blocked. Mainnet is not a deploy target. `keeperAdapter` and `rebalancerAdapter` are placeholder addresses with no code until those contracts are deployed. `gasLimit` is per chain and stays at or under 10,000,000.

The rebalancer config still points at the v2 vault that was shut down on 16 Dec 2026 (`0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0`). Before any deploy, repoint the writer at the fresh v2 stack and replace both adapter placeholders. Do not treat the current addresses as a deploy target.

## Handlers

Handler 0, keeper, cron `0 0 */12 * * *`:

1. Read `TestnetKeeper.preview()` and the keeper adapter nonce at the **latest** block. Finalized Base Sepolia blocks trail by about 23 minutes and would give a stale nonce.
2. Encode the action-4 poke with `cre/peg-rate-verification/creKeeperReport.ts`. Expiry is `runtime.now()` plus `reportExpirySeconds`, not the latest block timestamp.
3. If the poke is due, `runtime.report(prepareReportRequest(encoded)).result()`, then `EVMClient.writeReport` with `gasLimit: "950000"`. Fail unless `txStatus` is SUCCESS, a `txHash` is present, and `receiverContractExecutionStatus` is success. Then read `lastNonce` again and fail if it did not advance to the report nonce. The adapter can emit `ReportRejected` and return without reverting.

Handler 1, rebalancer, cron `0 0 6,18 * * *` (offset from the keeper):

1. One Multicall3 read at the latest block: the rebalancer views, plus the extra views `evaluateSentinel` needs (hook, sequencer, guardian, strategy report age). The tier comes from the monitor's `evaluateSentinel`, not a hardcoded NORMAL.
2. **SKIP** unless the adapter returns nonce state (it has code) and `AllocatorGuard.allocators(adapter)` is true. Also SKIP if `paused()` is true, or if the sentinel tier is at or above `proposalBlockedFromTier` (`WARNING`). The allocation target is the on-chain `capBps`, `capAbs` and `minIdleBps` read each run. `targetDebtBps` is 10000 and `idleBufferBps` defaults to 0 so a 100% cap with a 0% idle floor can be fully invested. The sentinel stays NORMAL when strategy debt is 100% of a 100% cap, and warns only above `capUtilization.warningBps` (default 10000).
3. Build the allocation proposal with the existing Agent 3A engine, then call `previewSetTargetDebt`. SKIP if that view reverts (sequencer) or returns a non-zero reason (feed staleness, depeg, guardrails, delta).
4. Encode the action-5 report with `cre/peg-rate-verification/creRebalancerReport.ts` and write it the same way as the keeper handler. After SUCCESS, read `lastNonce` and fail if it did not advance.

The keeper handler uses two EVM reads. The rebalancer handler uses three (Multicall3, preview, nonce). Both stay under CRE's 15-read cap. There is no config flag that enables rebalancing: changing config changes the workflow id. The handler stays inert until the adapter is deployed and the allocator grant is approved and executed.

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
