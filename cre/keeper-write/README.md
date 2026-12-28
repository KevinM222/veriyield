# CRE keeper write workflow

Cron → read → check → write, following the Chainlink Keeper Bot template and the CRE onchain-write guide:

- https://docs.chain.link/cre-templates/keeper-bot
- https://docs.chain.link/cre/guides/workflow/using-evm-client/onchain-write/writing-data-onchain

This workflow is **Base Sepolia only**. Mainnet is not configured. The adapter address is a config value and defaults to `null` because `VeriYieldCreKeeperAdapter` is not deployed. No adapter address or workflow id is invented here.

## What a run does

1. Cron fires every 12 hours (`0 0 */12 * * *`).
2. One Multicall3 read at the **latest** block of `TestnetKeeper.preview()` and, when `adapter` is set, the adapter nonce cursor (`lastNonce`, `highestSeenNonce`, `maxNonceGap`, `paused`, `CHAIN_SELECTOR`, `KEEPER`). Finalized Base Sepolia blocks trail by about 23 minutes and would give a stale nonce.
3. Encode the action-4 poke with the existing `cre/peg-rate-verification/creKeeperReport.ts` helpers. Report expiry uses DON time (`runtime.now()`), never `Date.now()`.
4. If the poke is due and deliverable, ABI-encode the payload, `runtime.report(prepareReportRequest(encoded)).result()`, then `EVMClient.writeReport` to the adapter with `gasLimit: "950000"` (a uint64 decimal string). Throw unless `txStatus` is SUCCESS, a `txHash` is present, and `receiverContractExecutionStatus` is not a revert.

If `adapter` is null, or the adapter read fails because the contract is missing, the run returns **SKIP** and does not call `writeReport`. That is what lets `cre workflow simulate` exit 0 before the adapter exists.

## Simulate (no broadcast)

From `cre/`:

```bash
cd keeper-write && npm ci && cd ..
cre workflow simulate keeper-write --target sepolia-settings --non-interactive --trigger-index 0
```

Do **not** pass `--broadcast`. This repo does not deploy contracts or send transactions.

## Deploy

Deploy needs CRE deploy access **and Kevin's approval**. Nothing in this directory runs `cre workflow deploy` or `cre workflow activate`. See [docs/cre-deploy-access.md](../../docs/cre-deploy-access.md).
