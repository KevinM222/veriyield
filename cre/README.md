# VeriYield CRE monitor (simulation only)

A [Chainlink Runtime Environment](https://docs.chain.link/cre) workflow that, on a cron trigger, runs read-only health checks and returns a structured report with per-check severity, an alert line and a markdown table.

**Do not deploy this workflow to a DON. Do not broadcast transactions. This directory is for `cre workflow simulate` and unit tests only.** See [docs/cre-deploy-access.md](../docs/cre-deploy-access.md); nothing deploys until Kevin says so.

The read-only monitor lives in `peg-rate-verification/`. The combined writer lives in `veriyield-writer/`: one workflow, two cron handlers (keeper poke and rebalance), Base Sepolia only. Simulation of both trigger indices returns SKIP while the adapter addresses are placeholders.

One workflow (`peg-rate-verification/`), three targets:

| Target | Config | What it checks |
| --- | --- | --- |
| `simulation-settings` | `config.simulation.json` (`monitor` profile) | 39 checks on six mainnets: Chainlink USDC/USD, ETH/USD and native-token feeds; L2 sequencer uptime on Base, Arbitrum and OP Mainnet; Aave V3 USDC supply APY; cross-chain USDC/USD and ETH/USD divergence |
| `sepolia-settings` | `config.sepolia.json` (`sepolia` profile) | 26 checks on the live Base Sepolia testnet vault: its USDC/USD feed, vault state, vault -> strategy -> aUSDC wiring, backing, read-only coverage of the deposit hook, guardian module, allocator guard and reporter, and flow reconciliation (idle vs cash, share maths, seed shares, withdraw liquidity, read lag) |
| `solana-settings` | `config.solana.json` (`solana` profile) | 5 checks on Chainlink's SOL / USD feed on Solana mainnet (one `SolanaClient` read): Store-program owner and layout, identity (description + decimals), price band, freshness, and a Solana-vs-Ethereum SOL / USD cross-check. **Cannot be simulated here:** `cre workflow simulate` needs a funded `CRE_SOLANA_PRIVATE_KEY` even for reads; use `npm run solana:live` (same pure code, live public RPC). There is no USDC / USD feed on Solana mainnet. See [docs/chainlink-solana-feeds.md](../docs/chainlink-solana-feeds.md) |

Every address and its source is listed in [docs/cre-feeds.md](../docs/cre-feeds.md). What each failing check means and what to do about it: [docs/cre-alert-runbook.md](../docs/cre-alert-runbook.md).

The monitor and Sepolia targets (and the Solana one, if it is ever simulated) run on the cron `0 */15 * * * *` (every 15 minutes, six fields with seconds first). That is far above CRE's fastest allowed interval (30s, `cre workflow limits export`), matches the slowest-moving signals (Aave rates, vault backing, 20-60 min feed heartbeats on L2s), and keeps a deployed run to 96 executions a day. The config schema rejects a five-field cron.

## Mainnet monitor: checks per chain

| Chain (CRE chain name) | Feeds (price + freshness check each) | Sequencer | Aave V3 USDC APY | Checks |
| --- | --- | --- | --- | --- |
Per-chain writer configs live in `cre/veriyield-writer/config.<chain>.json` and `cre/chains.json`. Base Sepolia keeps gasLimit `950000`. Ethereum configs use a higher gasLimit under CRE's 10,000,000 cap. A chain with an empty vault stays blocked. Mainnet writes stay blocked. Solana stays peg-monitor-only.

| Ethereum (`ethereum-mainnet`) | USDC/USD, ETH/USD | — | yes | 5 |
| Base (`ethereum-mainnet-base-1`) | USDC/USD, ETH/USD | yes | yes | 6 |
| Arbitrum (`ethereum-mainnet-arbitrum-1`) | USDC/USD, ETH/USD | yes | yes | 6 |
| OP Mainnet (`ethereum-mainnet-optimism-1`) | USDC/USD, ETH/USD | yes | yes | 6 |
| Polygon (`polygon-mainnet`) | USDC/USD, ETH/USD, POL/USD | — | yes | 7 |
| Avalanche (`avalanche-mainnet`) | USDC/USD, ETH/USD, AVAX/USD | — | yes | 7 |

Check names are `<chain>:<pair>:price`, `<chain>:<pair>:freshness`, `<chain>:sequencer` and `<chain>:aave-usdc-apy`.

- **Price** (`critical` for USDC/USD, `warning` otherwise): the read succeeded, `decimals()` equals the documented decimals, the answer is positive, and the price is inside the configured band (the peg band 0.98–1.02 for USDC; a broad sanity band for ETH, POL, AVAX).
- **Freshness** (`warning`): `updatedAt` is within heartbeat + 3600s and not in the future.
- **Sequencer** (`critical`): answer 0 (up) and up for more than the 3600s grace period after `startedAt`; 1 = down; any other answer or an empty round is invalid.
- **Aave APY** (`warning`): `liquidityRate` (ray) compounds to an APY between 0% and 25%.

### Cross-chain checks

| Check | Fails as | Meaning |
| --- | --- | --- |
| `cross:usdc-usd:spread` | warning above 50 bps, critical above 200 bps | the six chains' USDC/USD answers disagree |
| `cross:eth-usd:spread` | warning above 200 bps | the six chains' ETH/USD answers disagree |

Spread is (highest − lowest) / median, in basis points. Only readings whose own price and freshness checks passed are compared, so a broken or stale feed is reported once (by its own check) and cannot cause a false divergence. Fewer than two healthy readings fails the check as a warning. Why it matters: each chain's USDC can sit inside its own 0.98–1.02 band while chains drift 300 bps apart (1.015 vs 0.985), which only a cross-check catches. ETH is warning-only with a wide threshold because the reads are at each chain's last *finalized* block, which lags 15–20 minutes on Ethereum, Arbitrum and OP but only seconds on Polygon and Avalanche; a fast ETH move shows up as spread. A live run measured 3 bps (USDC) and 87–91 bps (ETH).

All six chains are on the tenant's supported list (`cre workflow supported-chains`) and use public RPCs in `project.yaml` (no API keys).

### Robustness

- **One EVM read per chain.** CRE allows 15 EVM reads per execution (`cre workflow limits export` → `ChainRead.CallLimit: 15`). Each chain's 5–8 reads are batched into one Multicall3 `aggregate3` call, so the monitor uses 6 reads and the Sepolia profile uses 1.
- **Per-check isolation.** `allowFailure: true` means one reverting feed fails only its own checks. If a whole chain read fails (RPC error, bad address), that chain's checks fail with the error in their detail and every other chain is still reported. A failed read never aborts the run.
- **Fail closed and bounded.** Decimals must match the docs, prices must be positive and in band, timestamps cannot be zero or in the future, the sequencer answer must be 0 or 1, the APY must be in 0–25%, and the vault share price must be in 0.99–2.

## Base Sepolia vault check

| Check | Severity if it fails |
| --- | --- |
| `sepolia-usdc-feed-positive`: Sepolia USDC/USD feed answers > 0 | critical |
| `sepolia-usdc-feed-freshness`: updated within heartbeat (86400s) + 1h | warning |
| `sepolia-usdc-peg`: price inside 0.98–1.02 | critical |
| `vault-asset`: vault `asset()` equals the expected Aave mock USDC | critical |
| `vault-totals-share-price`: `totalAssets()` / `totalSupply()` readable, share price between 0.99 and 2 (an empty vault passes at 1.0) | critical |
| `vault-not-shutdown`: vault `isShutdown()` is false | critical |
| `vault-strategy-wiring`: `vault.strategy()`, `strategy.vault()` and `strategy.aToken()` match the manifest | critical |
| `vault-backing`: vault cash (`usdc.balanceOf(vault)`) + `strategy.totalAssets()` covers the booked `vault.totalAssets()` (1 bps tolerance) | critical |
| `vault-unreported-yield`: backing exceeds booked assets by at most 100 bps (the share price is not lagging Aave accrual); also reports aUSDC accrued over `vault.totalDebt()` | warning |

### Governance coverage (guardian, allocator guard, reporter, hook)

Eleven more checks read the contracts that guard the vault. They use a second Multicall3 call (31 sub-calls), so with the vault multicall that is 2 of CRE's 15 reads (3 with flow reconciliation below). If that call fails, only these 11 checks fail. Every function exists in `contracts/src` and was confirmed live with `eth_call` on `https://sepolia.base.org`.

| Check | Severity if it fails | What it verifies |
| --- | --- | --- |
| `hook-wiring` | critical | `hook.VAULT()`, `hook.GUARDIAN_MODULE()`, `hook.TIMELOCK()` (48h) and `vault.deposit_hook()` match the manifest |
| `guardian-wiring` | critical | guardian module's `VAULT`, `guardian`, `hook`, `TIMELOCK_48/72` match; `hookSet()` and `closed()` are true |
| `allocator-wiring` | critical | allocator guard's `VAULT`, `GUARDIAN_MODULE`, `TIMELOCK` (72h) match; `allocators(allocator)` is true; the strategy is active on the vault |
| `reporter-roles-wiring` | critical | `reporter.VAULT()` and `vault.role_manager()` match |
| `deposits-paused` | critical | `launchUnpaused` is true and no guardian pause (`pausedUntil`) is active |
| `shutdown-flags` | critical | `shutdownAt` is 0 and `shutdownConfirmed` is false (reports whether two-key mode is on) |
| `deposit-capacity` | warning | cap utilization (`totalAssets`/`cap`) below 8000 bps and `available_deposit_limit` above zero |
| `allocator-params` | critical | the strategy is approved and no allocator-guard limit is **looser** than the pinned values in `governance.allocatorExpected` (`capAbs`, `capBps`, `epochMoveBps`, `cooldown`, `minIdleBps`); this is how a loosened guard gets noticed |
| `allocator-caps` | critical | the strategy's debt is within `capAbs`, `capBps` of `totalAssets` and the vault's `max_debt` |
| `allocator-idle-floor` | warning | idle cash is at least `minIdleBps` of `totalAssets` |
| `reporter-freshness` | warning | the vault's `last_report` for the strategy is under 48h old |

The pinned `allocatorExpected` values are the live limits; raising them in `config.sepolia.json` and `config.sepolia-v2.json` is the deliberate way to accept a governance change. Live v1 is `capBps` 10000 and `minIdleBps` 0 after the 31 Dec 2026 setParams. Live v2 is still `capBps` 8000 and `minIdleBps` 2000. A pin mismatch fails that check. It does not raise the sentinel tier, so it does not by itself block the writer. The sentinel measures strategy debt against the on-chain allocator cap and stays NORMAL at 100% of a 100% cap. Addresses (`governance` block) are copied from the manifest and `config.test.ts` fails on drift.

### Flow reconciliation (deposits and withdrawals)

Six more checks (`flow` block in `config.sepolia.json`, `flow.ts`) confirm a deposit/withdraw cycle leaves the books and the real balances consistent. They use a third isolated Multicall3 call (13 sub-calls), so the Sepolia profile uses 3 of CRE's 15 reads. Every function (`pricePerShare`, `convertToAssets`, `convertToShares`, `decimals`, `balanceOf`, `totalIdle`, Multicall3 `getBlockNumber` / `getCurrentBlockTimestamp`) was confirmed live with `eth_call` on `https://sepolia.base.org`.

| Check | Severity | What it verifies |
| --- | --- | --- |
| `vault-idle-cash-shortfall` | critical | booked `totalIdle()` is covered by `usdc.balanceOf(vault)` (1 unit tolerance) |
| `vault-idle-cash-surplus` | warning | the vault holds no more than 1 USDC beyond booked idle (a direct transfer / donation) |
| `vault-conversion-consistency` | critical | `pricePerShare()`, `convertToAssets(1 share)` and `convertToShares(1 unit)` match `totalAssets()`/`totalSupply()` within 1 unit; `decimals()` is 6; dead-address shares do not exceed supply; the detail also reports shares held by everyone except the seed |
| `seed-shares-locked` | warning | at least `seedSharesMin` (10 USDC worth) of shares still sit at `0x…dEaD` |
| `withdraw-liquidity` | warning | one `maxSingleWithdrawalUnits` (5,000 USDC, capped at `totalAssets`) exit is payable from idle cash plus `min(strategy.totalAssets, usdc.balanceOf(aUSDC))`, the USDC Aave can return right now. Aave rounding dust up to `max(1 unit, 0.01% of the required amount)` still passes; a larger shortfall warns |
| `read-lag` | warning | the block the run read is at most `maxReadLagSeconds` (300) old, and the detail names the block and tag |

Not repeated here because other checks already cover them: backing vs booked assets (`vault-backing`), the share-price band (`vault-totals-share-price`), cap use (`deposit-capacity`), idle floor (`allocator-idle-floor`). `totalAssets == totalIdle + totalDebt` is true by construction in `TestnetVault`, so it is not checked.

`sepolia.readBlock` (`"latest"` or `"finalized"`, default finalized when omitted) picks the block for all three Sepolia reads. The committed config uses `latest`: on 3 Dec 2026 Base Sepolia's finalized block was 22.8 minutes behind the head, so a 5,000 USDC deposit that was open for 6 min 41 s (19:36:25 to 19:43:06 UTC) was invisible to every finalized-block run. `latest` on a testnet can in principle reorg; the mainnet monitor stays on finalized.

All 14 vault/feed reads (feed, vault, strategy, token balances) go through one Multicall3 `aggregate3` call with `allowFailure`, so a revert fails only the checks that use it. On 3 Dec 2026 the vault held 6,000,001 idle + 4,000,002 in Aave against 10,000,000 booked: backing +0.002 bps, i.e. 2 units of Aave interest not yet reported.

The addresses in `config.sepolia.json` are copied from `contracts/deployments/base-sepolia.json`, the Vault bot's committed live manifest (PR #40). `config.test.ts` fails if they drift apart, so when the vault is redeployed, update the manifest and copy the new addresses. The vault functions read (`asset`, `totalAssets`, `totalSupply`, `isShutdown`, `strategy`, `totalIdle`, `totalDebt`) exist in `contracts/src/testnet/TestnetVault.sol` (`totalSupply` comes from the OpenZeppelin ERC20 base); the strategy functions (`totalAssets`, `aToken`, `vault`) exist in `contracts/src/testnet/TestnetDirectAaveStrategy.sol`; `balanceOf` is standard ERC20. There is no sequencer check on Sepolia because no sequencer feed exists there. Each vault read is isolated too: a failed read fails its own check with the error.

## Report format

The workflow returns a JSON string:

- `ok`, `verdict` (`pass`/`fail`), `summary` (e.g. `PASS: 37/37 checks passed`)
- `severity` (`ok`, `warning`, `critical`: the worst failed check), `failedChecks` (names), `alert` (`null`, or one line such as `[CRITICAL] 2 of 37 checks failed: ...`, critical failures first, details for up to five)
- `checks[]`: `{ name, status, severity, detail }` per check
- `markdown`: a headline plus a table with one row per check
- Mainnet only: `chains[]` (per-chain `passed`/`total`/`severity`), plus the legacy `peg`, `rate`, `freshness`, `ethUsd` and `sequencer` objects for the primary chain (Base), kept so older consumers keep working
- Sepolia only: `feed`, `vault` and `backing` detail objects
- `alertDelivery`: `{ status, detail }`, where status is `disabled` (the committed default), `not-needed`, `below-threshold`, `sent` or `failed`

## Health summary for humans: `npm run monitor:report`

```bash
cd cre/peg-rate-verification
npm run monitor:report
```

Runs both real simulations (read-only) and prints a one-screen plain-English summary: overall status (HEALTHY / NEEDS ATTENTION / ACTION NEEDED), the key numbers (USDC and ETH spread across chains, sequencers, Aave APY range, vault backing, deposits open, cap used, strategy share, last report age), each failing check with a one-line meaning and a pointer to the runbook, and **what changed since the last run**. Exit code 0 = healthy, 1 = warnings, 2 = critical or could not run. Flags: `--json`, `--no-history`, `--monitor-config <file>` / `--sepolia-config <file>` (local failure-injection copies), `--from-logs <dir>` (summarize saved `monitor.log` / `sepolia.log`).

The "since last run" comparison is done by this helper, not by the workflow: CRE callbacks are stateless ("there is no persistent state between executions", [CRE docs](https://docs.chain.link/cre)), and the CRE docs/skill offer no storage capability, so a trend layer inside the workflow would have to call an external store. The helper keeps the last result in `cre/monitor-history/last.json` (git-ignored; never overwritten by runs that use injected configs). Trend inside a deployed workflow would need a relay you own that stores history; that is out of scope here.

## Continuous monitoring without deploy access: `npm run monitor:live`

Runs the same checks for all three profiles against public RPCs (no CRE login, keys or secrets; not a CRE run), prints the same
report JSON / markdown, and exits 0 ok, 1 warning, 2 critical (3 harness error). `.github/workflows/cre-live-monitor.yml` runs it every
~30 minutes with minimal permissions, uploads the report, and opens/updates/closes one deduped issue per profile. A bun parity test
proves the harness and the CRE handler produce identical reports. When a cross-chain spread fails it re-checks it on aligned `latest` reads (finalization lag is not a feed mismatch); `npm run probe:rpcs` re-verifies the RPC list. See [docs/cre-live-monitor.md](../docs/cre-live-monitor.md).

See [docs/cre-go-live.md](../docs/cre-go-live.md) for the exact path from here to a real CRE DON run (request access, deploy the Base Sepolia read-only workflow first, what changes in the dashboard).

## Pre-deploy check: `npm run predeploy`

One command that says whether the monitor is in a state worth asking Kevin about. See [docs/cre-predeploy.md](../docs/cre-predeploy.md). `npm run predeploy -- --offline` runs only the static gates (CI does this). It never deploys.

## Alert delivery (off by default)

All three configs carry:

```json
"alerting": { "enabled": false, "relayUrl": "", "minSeverity": "critical", "dedupeWindowSeconds": 3600 }
```

While `enabled` is false the workflow makes **no HTTP call at all**. When enabled and a run fails at or above `minSeverity`, it POSTs one JSON alert through the CRE HTTP capability (`HTTPClient.sendRequest` with `consensusIdenticalAggregation`, `cacheSettings: { store: false }`):

```json
{ "schema": "veriyield.cre.alert/v1", "profile": "monitor", "severity": "critical",
  "summary": "FAIL: 37/39 checks passed (...)", "failedChecks": ["cross:usdc-usd:spread"],
  "alert": "[CRITICAL] ...", "windowStart": 1796310000, "dedupeKey": "0x..." }
```

`dedupeKey` (also sent as the `Idempotency-Key` header) is keccak256 of the schema, profile, severity, sorted failed checks and the start of the dedupe window, so every DON node and every run in the same window sends the same key. `relayUrl` must be `https://` (or `http://127.0.0.1` / `localhost` for a local test). Point it at a relay you own that authenticates, rate-limits and drops repeated keys, then forwards to email/Slack/phone; do not point it straight at a chat webhook. The relay's reply is reduced to `accepted` (2xx) or `rejected:<code>` before consensus. A delivery failure is reported in `alertDelivery` and never fails the run.

Log output: the Sepolia run logs every check. The mainnet run logs one line per chain, the summary, any failed checks and the alert; the full table is in `checks`/`markdown`.

## Unit tests (no CRE account)

```bash
cd cre/peg-rate-verification
npm ci          # or: bun install
npx tsc --noEmit -p .
npm test        # vitest: pure unit tests (report, monitor, cross-checks, vault, backing, alerting, config)
npm run test:handler     # bun: runs the real handler on the CRE SDK test runtime (EvmMock + SolanaMock + HttpActionsMock)
npm run monitor:live     # bun: all profiles against public RPCs (no CRE); --help for flags
npm run sentinel:run     # bun: Agent 1 Risk & Depeg Sentinel (v2 vault); unsigned guardian proposals, never sends
npm run keeper:run       # bun: Agent 2 Keeper / Reporter (v2 + v1 vaults); dry run, unsigned Reporter calls, never sends
npm run keeper:cre       # bun: action-4 CRE keeper dry run (preview + encoded poke report; never sends)
npm run probe:rpcs       # node: read-only health check of the public RPC fallback list (live.rpcs.json)
npm run solana:live      # bun: live read-only Solana run of the same pure code (CRE cannot simulate Solana without a funded key)
npm run verify:sources   # optional, needs network: re-checks every address against its source
```

CI runs the typecheck and both test suites on pull requests that touch `cre/` (`.github/workflows/cre-tests.yml`).

## Simulate (requires a CRE login)

```bash
cre login      # browser sign-in on the machine running the CLI, or set CRE_API_KEY
cre whoami
cd cre
cre workflow simulate peg-rate-verification --target simulation-settings --non-interactive --trigger-index 0
cre workflow simulate peg-rate-verification --target sepolia-settings   --non-interactive --trigger-index 0
cre workflow simulate peg-rate-verification --target sepolia-v2-settings --non-interactive --trigger-index 0   # v2 vault, 1 read
```

No private key is needed; never pass `--broadcast`. To try a failure locally, copy a config to `/tmp`, break an address or band, and add `--config /tmp/your-copy.json`. Do not commit it.

To watch an alert go out without any external service, run a throwaway local receiver (e.g. a 10-line Python `http.server` on `127.0.0.1:8787` that prints the body and returns 202), set `"alerting": { "enabled": true, "relayUrl": "http://127.0.0.1:8787/alert", ... }` in the `/tmp` copy, and simulate with `--config`. The simulator performs the real POST.

Install the CLI with `curl -sSL https://app.chain.link/cre/install.sh | bash` (developed against v1.42.0). TypeScript compilation also needs [Bun](https://bun.sh).

## Layout

- `project.yaml`: `simulation-settings` (six mainnet RPCs), `sepolia-settings` (Base Sepolia RPC), `sepolia-v2-settings` (same RPC, v2 vault: `config.sepolia-v2.json`, `v2.ts`) and `solana-settings` (Solana mainnet + Ethereum RPCs)
- `scripts/verify-sources.mjs`: re-verifies config addresses against Chainlink and Aave sources
- `peg-rate-verification/main.ts`: CRE cron workflow (reads + logging)
- `peg-rate-verification/config.ts`: zod config schema for both profiles
- `peg-rate-verification/multicall.ts`: Multicall3 encode/decode and fail-closed decoders
- `peg-rate-verification/monitor.ts`: per-chain checks and the mainnet report
- `peg-rate-verification/report.ts`: shared checks (peg, freshness, APY, sequencer), severity roll-up, markdown
- `peg-rate-verification/vaultReport.ts`: Sepolia vault checks, strategy wiring and backing checks
- `peg-rate-verification/sepolia.ts`: the Sepolia Multicall3 batch (14 reads) and its isolated decoding
- `peg-rate-verification/solana.ts`: pure Solana feed decoder (port of `read_feed_v2`), checks, cross-check and report; `fixtures.solana.ts`, `fixtures/real-solana.json`, `solana.test.ts`
- `peg-rate-verification/live.ts`, `liveCli.ts`, `issues.ts`, `live.rpcs.json`, `fakeChain.ts`, `live.test.ts`; `scripts/monitor-live.ts`: `npm run monitor:live` (all profiles, public RPCs, issue dedupe logic); `.github/workflows/cre-live-monitor.yml`
- `peg-rate-verification/sentinel.ts`, `sentinelCli.ts`, `sentinel.test.ts`; `scripts/sentinel-run.ts`: Agent 1, the Risk & Depeg Sentinel (tiers, alerts and UNSIGNED GuardianModule proposals on the `sepolia-v2-settings` report). See [docs/agent-1-sentinel.md](../docs/agent-1-sentinel.md).
- `peg-rate-verification/keeper.ts`, `keeperRead.ts`, `keeperCli.ts`, `keeper.test.ts`; `scripts/keeper-run.ts`: Agent 2, the Keeper / Reporter (which Reporter calls are due, exact calldata and UNSIGNED transactions; a second isolated read on the `sepolia-v2-settings` report adds a `keeper` key). See [docs/agent-2-keeper.md](../docs/agent-2-keeper.md).
- `scripts/solana-live-check.ts`: `npm run solana:live`, live read-only harness for the Solana profile
- `peg-rate-verification/alerting.ts`: alert decision, payload, dedupe key and HTTP request (pure)
- `peg-rate-verification/governance.ts`: the governance multicall (31 reads), isolated decoding and the 11 governance checks
- `scripts/monitor-report.mjs`, `scripts/lib/summary.mjs`, `scripts/lib/runSim.mjs`: `npm run monitor:report`
- `scripts/predeploy-check.mjs`, `scripts/lib/gates.mjs`: `npm run predeploy`
- `peg-rate-verification/scripts.test.mjs`, `fixtures/real-*.json`: tests for the scripts, using real simulation results
- `peg-rate-verification/handler_spec.ts`: bun end-to-end tests on the CRE SDK test runtime
- `peg-rate-verification/fixtures.sepolia.ts`: live Sepolia state as Multicall3 results, shared by tests
- `peg-rate-verification/config.simulation.json`, `config.sepolia.json`: target configs
