# CRE monitor: alert runbook

What each failing check means and what to do. Check names come from the workflow's `failedChecks` / `alert` output (simulation log, returned JSON, or the alert relay once alerting is turned on). Check definitions and thresholds are in [cre/README.md](../cre/README.md); addresses and sources in [cre-feeds.md](cre-feeds.md).

The workflow only reads. It never pauses, withdraws or sends a transaction. Every action below is a human decision.

## How to read an alert

```
[CRITICAL] 2 of 39 checks failed: arbitrum:sequencer: ...; cross:usdc-usd:spread: ...
```

- **Severity** is the worst failed check. `critical` = money or correctness may be at risk; act now. `warning` = data quality or drift; look within the day.
- **Up to five** failed checks are listed with details, critical ones first; the rest are counted as `+N more`. The full list is always in `failedChecks` and the `markdown` table.
- **One bad read is reported once.** A broken or stale feed fails its own `:price`/`:freshness` check and is left out of the cross-chain comparison, so you do not get a second, misleading divergence alert from it.
- If **every check on one chain** fails with the same detail (RPC timeout, `multicall failed`), that is our read path, not the protocol: see "Read failures" below.

First step for any alert: re-run the simulation for that target (see [cre-deploy-access.md](cre-deploy-access.md), step 3). A failure that clears on the next run 15 minutes later was usually transient; one that repeats is real.

## Alerts from the scheduled live monitor

The scheduled GitHub workflow opens one issue per profile titled `CRE monitor alert: <profile> [cre-monitor:<profile>]` (labels
`cre-monitor` and `critical` or `warning`) and closes it when healthy. The tables below apply unchanged: the issue lists check names.
Confirm with `npm run monitor:live` (exit 0/1/2). Details, limits and how to silence it: [cre-live-monitor.md](cre-live-monitor.md).
`<profile>:runner` means the harness itself crashed (a bug, not the chain). An issue whose reads all say `all N RPC endpoint(s) failed`
is a public-RPC outage: check the endpoint list in `live.rpcs.json`.

## Mainnet monitor (`simulation-settings`)

| Check | Severity | What it means | What to do |
| --- | --- | --- | --- |
| `<chain>:usdc-usd:price` | critical | USDC/USD on that chain is outside 0.98–1.02, non-positive, or the feed's `decimals()` changed | Check the same pair on [data.chain.link](https://data.chain.link) and on the other chains in the same report. If it is a real de-peg, decide whether to stop taking new deposits and tell users first; a USDC de-peg hits every VeriYield position. (Nothing pauses automatically; this workflow never acts.) If only one chain disagrees, treat it as a feed problem on that chain (next row). |
| `<chain>:<pair>:price` (ETH, POL, AVAX) | warning | Price outside a wide sanity band, or decimals changed | Almost always a feed migration or a config error. Compare with data.chain.link; if Chainlink moved the feed, update the address from the official page, run `npm run verify:sources`, and open a PR. |
| `<chain>:<pair>:freshness` | warning | `updatedAt` is older than heartbeat + 1h (or in the future) | Look at the feed page on data.chain.link. A feed that stops updating is usually a Chainlink-side incident or a deprecated feed; do not rely on that chain's price until it updates. Recurring short misses on fast-heartbeat feeds (Arbitrum USDC 255s, Polygon 27s) at finalized-block lag are expected noise; raise the margin only with a PR that says why. |
| `<chain>:sequencer` | critical | The L2 sequencer (Base, Arbitrum, OP) is down, or came back up less than 1h ago | Do not act on that L2's prices; liquidations and oracle-based logic there are unsafe until the grace period passes. Check the chain's status page. Hold rebalancing into or out of that chain. Clears on its own 1h after the sequencer is back. |
| `<chain>:aave-usdc-apy` | warning | Aave V3 USDC supply APY on that chain is outside 0–25% or unreadable | A spike usually means USDC utilization is near 100% (withdrawals from Aave may be temporarily stuck). Check the reserve on app.aave.com. Hold new allocation to that market until it normalizes. |
| `cross:usdc-usd:spread` | warning > 50 bps, critical > 200 bps | Healthy USDC/USD readings disagree across chains, even if each is inside its own band | Compare the `low`/`high` chains in the detail against data.chain.link. A real cross-chain gap means bridged or native USDC is trading apart on one chain: stop routing deposits to the low chain. A gap from a single chain's lagging feed usually closes on the next run. |
| `cross:eth-usd:spread` | warning > 200 bps | ETH/USD disagrees across chains | Usually a fast ETH move: Ethereum/Arbitrum/OP are read at the finalized block (15–20 min behind) while Polygon/Avalanche are seconds behind. If it persists across several runs in a calm market, one feed is wrong: compare with data.chain.link. |

## Solana SOL / USD feed (`solana-settings`)

Read-only monitor of Chainlink's SOL / USD feed on Solana mainnet. Details: [chainlink-solana-feeds.md](chainlink-solana-feeds.md).

| Check | Severity | What it means | What to do |
| --- | --- | --- | --- |
| `solana:sol-usd:account` | critical | The Transmissions account is missing, not owned by the Data Feeds Store program, or its layout/version changed | Do not trust any Solana price from this feed. Compare the account on a Solana explorer with the address in `config.solana.json`; check https://docs.chain.link/data-feeds/price-feeds/addresses?network=solana for a feed migration, run `npm run verify:sources`, and open a PR. A RPC outage also lands here: re-run `npm run solana:live`. |
| `solana:sol-usd:identity` | critical | On-chain description or decimals differ from the config | The address points at a different feed or Chainlink replaced it. Same steps as above. |
| `solana:sol-usd:price` | warning | Answer non-positive or outside the 10–1000 USD band | A real SOL move beyond the band (then widen the band in a PR that says why) or a bad feed. Compare with the Ethereum SOL / USD feed and an exchange. |
| `solana:sol-usd:freshness` | warning | Last transmission older than 180 s heartbeat + 120 s margin | Public Solana RPC lag, or Chainlink's feed stopped updating. Re-run; if it persists past two runs, check the feed on data.chain.link. |
| `cross:sol-usd:solana-vs-ethereum-mainnet` | warning > 300 bps, critical > 1000 bps | The Solana and Ethereum SOL / USD feeds disagree, or the Ethereum SOL / USD round is older than 86,400 s heartbeat + 3,600 s margin | The Ethereum feed updates every 86,400 s or on its deviation threshold, so gaps of ~100 bps are normal. Heartbeat updates can land a few minutes after 24 h (issue #145: 87,299 s vs the old 86,520 s limit). A larger, persistent gap means one feed is wrong or stale: check both on data.chain.link. |

## Base Sepolia v2 vault (`sepolia-v2-settings`)

Testnet only, one Multicall3 read. The v1 vault checks above are reused with a `v2-` prefix (asset, totals and share price, wiring, backing, governance, flow). The extra checks read the v2 contracts' real ABI. `informational` rows show in the report but never raise an alert, open an issue or change the exit code.

| Check | Severity | What it means | What to do |
| --- | --- | --- | --- |
| `v2-hook-feed-wiring` | critical | The deposit hook's price or sequencer feed is not the one this monitor reads, or `TESTNET_PROFILE` is not what the config expects | The hook was redeployed or the config drifted. Re-read `OracleDepositHook` on the v2 vault, update `contracts/deployments/base-sepolia.v2.json` and `config.sepolia-v2.json` together (a test fails if they differ). |
| `v2-hook-price-ok` | critical | The hook would reject the USDC/USD feed: non-positive, `updatedAt` 0 or in the future, older than 90000 s (86400 heartbeat + 3600 margin, same arithmetic as `_priceOk`), `answeredInRound < roundId`, or outside 0.98 to 1.02 | Deposits into the v2 vault are blocked until the feed recovers. Check the feed on data.chain.link; nothing here can fix a stalled feed. The detail says how many seconds were left before the cutoff. |
| `v2-hook-feed-late` | warning | The feed is more than 5 minutes past its 86400 s heartbeat | Early warning before the 90000 s cutoff: deposits stop in the time the detail names. |
| `v2-hook-sequencer-ok` | critical | The (testnet bypass) sequencer feed is down or was restored less than 1 h ago | Hook rejects deposits during the grace period. On testnet the bypass contract answers "up", so a failure means it was swapped or broken. |
| `v2-hook-deposit-verdict` | critical | `hook.available_deposit_limit()` disagrees with the replica of the hook's price, sequencer, pause and cap rules | Either the hook code differs from `OracleDepositHook.sol` (a redeploy) or the replica is out of date. Compare against the contract before trusting the other hook checks. |
| `v2-role-manager-wiring` | critical | The role manager does not point at this vault, TL48, TL72, guardian module, allocator guard and reporter, or is not accepted and closed | Roles may be re-assignable. Treat as a governance incident: compare with the v2 manifest. |
| `v2-vault-roles` | critical | A vault role mask differs from `VaultRoles.sol` (TL72 3207, TL48 256, guardian module 8384, allocator guard 64, reporter 32) or an EOA holds roles | Someone changed vault roles. Identify the transaction, then confirm it was a timelocked governance action. |
| `v2-timelock-min-delay` | informational | A timelock's `getMinDelay()` is below the 48 h / 72 h its name implies | Expected on testnet (60 s for testing). Raise before anything like this goes near mainnet; then remove `informational: true` from this check in `v2.ts` so a regression pages. |
| `v2-timelock-roles` | critical | A timelock role (admin, proposer, executor, canceller) is held by an unexpected address, or the guardian module cannot cancel | Governance drift. Compare against the config's `holders.timelockRoles`. |
| `v2-temp-signers` | informational | Temporary testnet keys still hold timelock roles | Expected until Kevin's wallets replace them (REVOKE_TEMP_SIGNERS_RUNBOOK). |
| `v2-reporter-freshness` | warning | The strategy holds debt but has not reported for over 48 h | Call `Reporter.reportStrategy`. With zero debt there is nothing to report, so the check passes and says so. |

## Base Sepolia vault (`sepolia-settings`)

Testnet only: no real funds. These alerts are a rehearsal for the mainnet vault.

| Check | Severity | What it means | What to do |
| --- | --- | --- | --- |
| `sepolia-usdc-feed-positive` / `sepolia-usdc-peg` | critical | Sepolia USDC/USD feed is non-positive or outside 0.98–1.02 | The deposit hook prices with this feed. Check the feed on data.chain.link (Base Sepolia). Testnet feeds are occasionally broken; note it and wait. |
| `sepolia-usdc-feed-freshness` | warning, then critical | Early warning on the Sepolia USDC/USD feed the deposit hook reads. **Warning**: the round is older than the heartbeat + 300 s (`feedLateGraceSeconds`), so the feed is late but deposits are still open. **Critical**: the round is within 900 s (`feedCriticalHeadroomSeconds`) of the hook's cutoff, or past it. The cutoff is `feedHeartbeatSeconds + stalenessMarginSeconds` = 86,400 + 3,600 = 90,000 s, which equals `BaseConstants.STALENESS` (a test compares them). Past the cutoff `available_deposit_limit` returns 0: **deposits stop, withdrawals are not affected.** | The feed updates on its 24 h heartbeat (the round stamped 06:57:35 ET on 3 Dec 2026 was 23.9 h old at 06:51 ET on 4 Dec: normal). 1) Read it: `cast call 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165 'latestRoundData()(uint80,int256,uint256,uint256,uint80)' --rpc-url https://sepolia.base.org`, field 4 is `updatedAt`. 2) Compare with data.chain.link (Base Sepolia USDC/USD). 3) If it is late but inside the cutoff, wait: the heartbeat usually lands within 100 s of 24 h (observed max 86,490 s). 4) If it is past the cutoff the feed itself is stalled: this is a testnet-feed outage, not a vault bug. The hook thresholds are constants and there is no fallback feed or setter, so the only fixes are a Chainlink-side update or replacing the hook through the timelock (a Vault-bot decision, not a CRE one). Tell testers deposits are paused. Withdrawals keep working. |
| `vault-asset` | critical | `vault.asset()` is not the manifest's mock USDC | The manifest and the chain disagree: the vault was redeployed, or the config points at the wrong vault. Update `contracts/deployments/base-sepolia.json` (Vault bot), then copy the addresses into `config.sepolia.json`. |
| `vault-totals-share-price` | critical | Share price outside 0.99–2, assets with no shares, or unreadable totals | A share price below 0.99 means booked loss. Read `totalAssets`, `totalSupply`, `totalIdle`, `totalDebt` on a block explorer and find the last `process_report` call. |
| `vault-not-shutdown` | critical | `isShutdown()` is true | Someone called `shutdown_vault()`. Confirm it was intended (role holder). Deposits are closed. |
| `vault-strategy-wiring` | critical | `vault.strategy()`, `strategy.vault()` or `strategy.aToken()` does not match the manifest | The vault points at a different strategy, or the strategy at a different vault/aToken. If unintended, this is the most serious Sepolia alert: funds may be flowing to an unknown contract. Freeze further `update_debt` calls and check recent role-holder transactions. If intended (new strategy), update the manifest and config. |
| `vault-backing` | critical | Vault cash + `strategy.totalAssets()` is below the booked `totalAssets()` by more than 1 bps | Depositors are owed more than exists. Possible causes: Aave loss, a strategy accounting bug, or funds moved out. Do not add more debt to the strategy. Compare `aUSDC.balanceOf(strategy)` with `totalDebt` in the detail. The vault's `process_report(strategy)` books the loss so the share price is honest; that is a role-holder transaction to decide on deliberately, not automatically. |
| `vault-unreported-yield` | warning | Real backing is more than 100 bps above booked `totalAssets` | Aave interest has accrued but `process_report` has not been called, so the share price is stale (new depositors get it cheaply, leavers get too little). Call `process_report(strategy)` from the role holder when convenient. The detail's "aUSDC accrued over booked debt" is the amount waiting to be booked. |

### Governance checks (Sepolia)

| Check | Severity | What it means | What to do |
| --- | --- | --- | --- |
| `hook-wiring` / `guardian-wiring` / `allocator-wiring` / `reporter-roles-wiring` | critical | A contract no longer points at its counterpart as the manifest says (wrong vault, hook, guardian, timelock, role manager), the guardian module is not closed, or the allocator/strategy is not active | Treat as serious until explained. The detail names the exact field. If a redeploy or deliberate change happened, update the manifest and config in a PR; if not, check recent role-holder and timelock transactions before anything else. |
| `deposits-paused` | critical | Deposits are blocked: the guardian paused them (`pausedUntil` in the future) or the timelock never opened them (`launchUnpaused` false) | Confirm the guardian meant it. An expected pause: note it and let it expire. Unexpected: find who called `pauseFor`. Deposits resume when the pause expires. |
| `shutdown-flags` | critical | `shutdownAt` or `shutdownConfirmed` is set on the guardian module | A shutdown was recorded. Confirm it was intended; it is not reversible by this monitor. Also see `vault-not-shutdown`. |
| `deposit-capacity` | warning | Utilization is at or above 8000 bps of the cap, or the hook's `available_deposit_limit` is zero | Zero limit with no pause usually means the hook's own price or sequencer check is failing (check `sepolia-usdc-*`), or the cap is reached. Raising the cap is a timelock decision, not an emergency. |
| `allocator-params` | critical | The strategy is unapproved, or an allocator-guard limit is **looser** than the pinned `governance.allocatorExpected` (bigger cap or epoch move, shorter cooldown, lower idle floor) | Someone changed the guard (or the config pin is stale). Check the timelock's executed operations. If the change was approved, raise the pin in `config.sepolia.json` in a PR; if not, escalate to the owner Safe/guardian. |
| `allocator-caps` | critical | The strategy's debt is above `capAbs`, above `capBps` of `totalAssets`, or above the vault's `max_debt` | The allocation is outside its limits. Do not allocate more; decide whether to deallocate. Compare with `allocator-params` (a loosened cap would show there first). |
| `allocator-idle-floor` | warning | Idle cash is below the allocator guard's `minIdleBps` of `totalAssets` | Withdrawals may be constrained. Normal after a large deposit that was allocated, or after yield; rebalance within the guard's limits. |
| `reporter-freshness` | warning | The strategy has not been reported on the vault for more than 48h | Aave interest is accruing but not booked. Anyone can call `Reporter.reportStrategy(strategy)` (rate-limited by contract; healthy reports are paced to 12h). A keeper bot would automate this; none exists on testnet. |

### Flow reconciliation checks (Sepolia)

These check that deposits and withdrawals leave the books, the real balances and the share maths consistent. `TestnetVault` emits no Deposit/Withdraw events, so they look at state (ERC20 `Transfer` logs on the share token and USDC are the only on-chain trace of a flow). The config reads the **latest** block (`sepolia.readBlock`); finalized blocks on Base Sepolia trail the head by about 23 minutes.

| Check | Severity | What it means | What to do |
| --- | --- | --- | --- |
| `vault-idle-cash-shortfall` | critical | The vault's booked `totalIdle()` is more than `usdc.balanceOf(vault)` by more than `flow.cashShortfallToleranceUnits` (1) | USDC left the vault without being booked: a bug, a stray transfer out, or a rounding issue larger than 1 unit. Compare the detail's two numbers, then look at the vault's recent USDC `Transfer` logs (from the vault) and the last `update_debt` / `process_report` calls. Stop allocating until explained. Also expect `vault-backing` and `withdraw-liquidity` to fail with it. |
| `vault-idle-cash-surplus` | warning | The vault holds more than `flow.cashSurplusWarnUnits` (1 USDC) of USDC that it does not book as idle | Someone sent USDC straight to the vault (donation) or a booking step is behind. Harmless to depositors, but find the sender in the vault's USDC `Transfer` logs. |
| `vault-conversion-consistency` | critical | `pricePerShare()`, `convertToAssets(1 share)` or `convertToShares(1 unit)` differ from what `totalAssets()`/`totalSupply()` imply by more than `flow.conversionToleranceUnits` (1), vault `decimals()` is not 6, or dead-address shares exceed `totalSupply` | The share maths and the totals disagree: do not deposit or withdraw until explained (a mispriced share mints or burns the wrong amount). Likely a contract change or a bad upgrade; compare with the manifest and `vault-totals-share-price`. |
| `seed-shares-locked` | warning | Shares held by `0x…dEaD` are below `flow.seedSharesMin` (10 USDC worth) | The launch seed that protects against first-depositor price games is smaller than configured: someone burned/moved it, or the vault was redeployed. If intended, update `seedSharesMin` in a PR. |
| `withdraw-liquidity` | warning | One withdrawal of `flow.maxSingleWithdrawalUnits` (5,000 USDC, capped at `totalAssets`) cannot be paid from idle cash plus what the strategy can pull (`min(strategy.totalAssets, usdc.balanceOf(aUSDC))`), after a dust tolerance of `max(1 USDC unit, 0.01% of the required amount)` | A large exit could revert or be partial. Compare the detail's idle, strategy and Aave-liquidity numbers; deallocate within the allocator guard's limits or raise idle. A tiny testnet vault passes automatically (the target is capped at `totalAssets`). Aave rounding of a few units (for example 0.03 USDC on a 3,010 USDC vault) is inside the dust tolerance and does not warn. |
| `read-lag` | warning | The block this run read is older than `flow.maxReadLagSeconds` (300s) | With `readBlock` set to `finalized` this fires every run (about 20+ minutes on Base Sepolia): a deposit that opens and closes inside that window is never seen. Set `readBlock` to `latest` (the committed value) or accept the delay. |

## Read failures

| Symptom | Meaning | What to do |
| --- | --- | --- |
| All checks for one chain fail with the same RPC or `multicall failed` detail | The public RPC for that chain (in `cre/project.yaml`) failed or timed out | Re-run. If it repeats, switch that chain's RPC in `project.yaml` to another public endpoint in a PR. Other chains are unaffected. |
| A check says `empty return data (no contract at address?)` | The address has no code on that chain | Config error or a deprecated contract. Re-check against [cre-feeds.md](cre-feeds.md) and `npm run verify:sources`. |
| A check says `... reverted` | That one call reverted inside the multicall | Usually a contract upgrade or a wrong address for that function; only the checks using that read fail. |
| `cre api returned HTTP 520` during simulate | CRE's API had a transient error | Re-run; nothing in the repo is wrong. |

## Alert delivery

Delivery is off in every committed config (`"alerting": { "enabled": false, ... }`), so today nothing is sent anywhere; alerts only appear in the simulation output. When it is turned on (a deliberate PR, after a relay exists):

- `alertDelivery.status = sent`: the relay acknowledged it (2xx).
- `failed` with `relay rejected:<code>`: the relay answered with an error. Check the relay's logs.
- `failed` with a transport error (connection refused, timeout): the relay is down. The monitor's report is still complete; only the notification was lost.
- `below-threshold`: the run failed, but only with warnings while `minSeverity` is `critical`. Visible in the report, not pushed.
- The same failure set inside one `dedupeWindowSeconds` window (default 1h) carries the same `dedupeKey`, so a relay that drops repeated keys sends you one message per hour per distinct problem, not one every 15 minutes.
