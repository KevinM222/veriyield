# Agent 2: Keeper / Reporter

Agent 2 decides when the vault's permissionless **Reporter** calls are due and writes them out as **unsigned** transactions. It reads the chain. It holds no key, signs nothing, and sends nothing. Every due action has `broadcast: false` and `requiresSignature: true`. A person, or a signer Kevin approves later, has to send it.

Agent 1 (the [Risk & Depeg Sentinel](agent-1-sentinel.md)) comes first. Agent 2 sits on top of it and follows its tier.

## What it decides

`contracts/src/Reporter.sol` has three permissionless entry points. The engine (`cre/peg-rate-verification/keeper.ts`) follows the contract's own rules for each one.

| Call | Selector | Due when | Rate limit |
| --- | --- | --- | --- |
| `reportStrategy(address strategy)` | `0xd9aba111` | the pace has elapsed (`block.timestamp >= lastReport[strategy] + REPORT_INTERVAL`) and there is something to book, **or at once** if the strategy is impaired | `BaseConstants.REPORT_INTERVAL` = 12 h. An impaired strategy skips the pace. |
| `reportVaultIdle()` | `0x9b269662` | its own 12 h pace has elapsed and `asset.balanceOf(vault) != vault.totalIdle()`: above is unbooked profit (`IDLE_UNBOOKED`), below is a loss (`IDLE_SHORTFALL`). Supported by TestnetVault since #133. | 12 h on `lastVaultReport` |
| `tend(address strategy)` | `0xd6d2dcf9` | **only** when `strategy.tendTrigger()` returns true | none in Reporter |

The selectors are keccak256 of the canonical signatures in `Reporter.sol` and are drift-tested; #133 did not change them.

The engine uses the same tests as the contracts:

- **Impaired** means booked debt is more than 1 unit above `strategy.estimatedAssets()`. That is `Reporter._impaired` and `TestnetKeeper._impaired`. If `estimatedAssets()` can't be read, the strategy counts as not impaired, the same fallback Reporter's `staticcall` uses.
- **Inactive** means `vault.strategies(strategy).activation == 0`. Reporter reverts `Inactive()`.
- **Reporter role:** `TestnetVault.process_report` requires the reporter to hold `REPORTING_MANAGER` (32). Without it the call reverts `NotAllowed()`, so the engine skips it as `REPORTER_LACKS_ROLE`.
- **Wiring:** if `Reporter.VAULT()` isn't the vault, every action is skipped as `REPORTER_MISWIRED`.
- **Nothing to book:** a strategy with no debt and no assets gives a 0/0 report, so the engine skips it as `NOTHING_TO_BOOK` even when the pace allows it. The same applies to `reportVaultIdle` when the vault's asset balance equals its booked idle.

### Shutdown, pause, and the sentinel

A report only re-books accounting. The caller can't choose amounts or recipients, and the report moves no funds. So reports stay allowed at **every** sentinel tier, CRITICAL included, and through a strategy or vault shutdown. An impaired strategy should book its loss at once, so the share price stops overstating what the strategy holds. That is the de-risk-neutral exception to "nothing at CRITICAL".

`tend` can move funds, so it is held:

- when the strategy or the vault is shut down (`STRATEGY_SHUTDOWN`, `VAULT_SHUTDOWN`)
- when the sentinel tier is `keeper.tendBlockedFromTier` (WARNING) or higher (`SENTINEL_HOLD`)

A deposit pause on the hook doesn't block reports, since `process_report` doesn't read the hook. `TestnetVault` has no other pause. The v1 vault has no sentinel, so its tier is `null` and nothing is gated by it.

### Preflight

The keeper read ends with an `eth_call` simulation of each Reporter call. This is the same `aggregate3` `eth_call` that does the reads. It is not a transaction, and no state persists. If the engine thinks a call is due but the simulation reverts, the call moves to `skipped` as `PREFLIGHT_REVERTED`, with the revert decoded against the Reporter, TestnetVault and OpenZeppelin errors. The simulations run last, in the order tend, reportVaultIdle, reportStrategy. A successful simulation therefore can't change what the reads saw, and the debt that `reportStrategy` re-books can't change the other two simulations.

### What #133 changed (read from Reporter.sol, TestnetVault.sol and both strategies on main at 7fc0a54)

| | Before #133 (the contracts deployed on Base Sepolia on 9 Dec) | After #133 (source on main) |
| --- | --- | --- |
| `Reporter.tend`, trigger false | reverts `TendNotReady()` | **returns, does nothing, does not revert** (`TendNotReady` was removed) |
| `TestnetDirectAaveStrategy.tendTrigger()` | does not exist, so `Reporter.tend` reverts without data | exists and returns `(false, "")`; `tend()` is empty |
| `VeriYieldBoundedTradingStrategy.tendTrigger()` | n/a | `(false, "")`, empty `tend()`; `report()` is a view, `estimatedAssets()` is its NAV |
| `TestnetVault.process_report(vault)` | reverts `BadAmount()` (only its one strategy) | books idle from the token balance (profit if above, loss if below), like Yearn |
| `TestnetVault.process_report(strategy)` | one strategy | any active strategy; unknown address reverts `BadAmount()` |
| `update_debt` while shut down | n/a to the keeper | a debt increase reverts `Closed()`; a decrease withdraws everything. The keeper never calls it. |

What this means for the engine:

- **tend: `tendTrigger` is the gate.** A successful `eth_call` of `Reporter.tend` no longer proves any work, because a not-ready strategy just returns. The engine therefore never treats a clean simulation as a reason to tend. `tendTrigger() == true` is required (`TEND_TRIGGER`). False is `TEND_NOT_READY` (the detail says a call would return, not revert). A strategy with no `tendTrigger`, which is everything deployed before #133, is `TEND_UNSUPPORTED` (the call reverts without data). The preflight text on a skipped tend says it "proves no work".
- **reportVaultIdle is supported.** It is due on a #133 vault when cash differs from booked idle. On a vault deployed before #133 the simulation reverts `BadAmount()`, the call is skipped as `PREFLIGHT_REVERTED`, and the reason says the vault predates #133 and needs a redeploy.
- **Legacy errors.** The deployed Reporters still return `TendNotReady()`, so the decoder keeps it as `Reporter (pre-#133).TendNotReady`. A test asserts it is absent from the current `Reporter.sol`.
- **The sentinel rule is unchanged.** Reports (including `reportVaultIdle`) are allowed at every tier. `tend` is held from WARNING upward.
- **Multi-strategy.** #133 makes the vault multi-strategy and adds the bounded trading strategy. The keeper still watches the one strategy in `config.sepolia-v2.json`. Reporter works for any active strategy, so a trading-strategy target can be added once one is deployed (the fresh-stack deploy script is on main, nothing is deployed yet). This PR does not guess an address.
- **The deployed Base Sepolia v2 contracts are still the pre-#133 builds** unless Vault redeploys, so live runs show `reportVaultIdle` and `tend` the old way. The fixture scenarios `post133-live`, `post133-idle-unbooked` and `post133-idle-shortfall` show the new behavior.

## Output

Each deployment gives a `veriyield.keeper/v1` result:

- `due[]`: one entry per call that is due. Each entry has:
  - `action`, `code` (`IMPAIRED | PACE_ELAPSED | IDLE_UNBOOKED | IDLE_SHORTFALL | TEND_TRIGGER`) and `detail`
  - the Reporter address (`to`), `signature`, `selector`, `args` and exact `calldata`
  - `dueSince` and `nextDueAfterCall`
  - `accountingOnly` and `preflight` (`ok | not-run`)
  - `tx`: the unsigned transaction below
- `skipped[]`: `action`, `code`, `detail`, `nextDueAt` when known (for example the exact `TooSoon` time), and what the preflight said
- `facts`, `errors`, `sentinelTier`, and `broadcast: false`

### Unsigned transaction and the future signer

```json
{ "chainId": 84532, "from": null, "to": "<Reporter>", "data": "<calldata>", "value": "0",
  "gas": null, "nonce": null, "requiresSignature": true, "broadcast": false }
```

Reporter is permissionless, so any EOA can send this and no role grant is needed. `planExecution(results)` collects every due tx into a dry-run `ExecutionPlan`. Its `validUntil` is the read time plus 15 minutes. After that, re-read and re-plan rather than send. `KeeperSigner` (`address`, `submit(tx)`) is the interface a future signer would implement.

**Nothing implements it.** `executePlan(plan)` returns the txs untouched. `executePlan(plan, signer)` throws. Before any keeper transaction is sent, Kevin has to approve three things: the signer, how its key is held, and its gas funding.

## Where it runs

### CRE workflow

The keeper runs inside the existing `peg-rate-verification` workflow, target `sepolia-v2-settings`. No workflow was added, so we stay inside the 3-workflow limit.

When `config.sepolia-v2.json` has a `keeper` block, `main.ts` makes one **second, isolated** Multicall3 read, so the profile now uses 2 of CRE's 15 reads. The read is 13 views plus 3 preflights, laid out in `keeperRead.ts`. The report then gains a `keeper` key. The checks, verdict, alerting and sentinel are unchanged. If the keeper read fails, the result is "read failed, nothing due" and the checks are unaffected. `live.ts` makes the same read for `monitor:live`, and `handler_spec.ts` parity-tests the two paths.

| Setting | Value | Source |
| --- | --- | --- |
| `chainId` | 84532 | `contracts/deployments/base-sepolia.v2.json` |
| `reportIntervalSeconds` | 43200 | `BaseConstants.REPORT_INTERVAL` |
| `impairedDustUnits` | 1 | `Reporter._impaired` |
| `reportingManagerRole` | 32 | `VaultRoles.REPORTING_MANAGER` |
| `tendBlockedFromTier` | WARNING | policy |
| `preflight` | true | policy |

`keeper.test.ts` drift-tests every sourced value against the Solidity and the manifest.

### Off-chain runner

From `cre/peg-rate-verification`:

```bash
npm run keeper:run                                   # live: v2 (with its sentinel tier) and v1, public RPC eth_calls only
npm run keeper:run -- --target v1 --markdown         # issue #80: the v1 reporter
npm run keeper:run -- --mode fixture --scenario impaired
npm run keeper:run -- --out /tmp/keeper.json
npm run keeper:run -- --help
```

`--dry-run` is the default and the only mode. The runner refuses `--execute`, `--broadcast`, `--send`, `--sign` and `--private-key` with exit 3. Exit 0 means the run completed, whether or not something is due. Exit 3 means a runner error.

Fixture scenarios (v2, no network):

- `live-9dec`
- `report-due`, `too-soon`, `impaired`
- `depeg-critical`
- `tend-ready`, `tend-held`
- `strategy-shutdown`
- `vault-idle-unbooked` (a vault deployed before #133: the simulation reverts, so it is skipped)
- `post133-live`, `post133-idle-unbooked`, `post133-idle-shortfall` (contracts as built by #133)
- `inactive`, `reporter-no-role`, `rpc-down`

The v1 target is `config.sepolia.json`, the v1 manifest addresses. It is in the runner but not in the CRE v1 profile, which is unchanged.

## Live Base Sepolia (read-only, 14 Dec 2026, 5:45 PM ET, block 71832186)

Run on main after #133 merged. The deployed v1 and v2 contracts are still the pre-#133 builds, so the output below is the old on-chain behavior.

| Deployment | Due | Skipped |
| --- | --- | --- |
| v2 (`0xf12b…40D0`, sentinel NORMAL) | nothing | `reportStrategy` NOTHING_TO_BOOK (no debt, preflight ok); `reportVaultIdle` NOTHING_TO_BOOK (cash 60.000000 = booked idle 60.000000; the preflight still reverts `TestnetVault.BadAmount()`, so the vault predates #133); `tend` TEND_UNSUPPORTED (no `tendTrigger`) |
| v1 (`0x1c32…d5c2`) | `reportStrategy` PACE_ELAPSED to Reporter `0x57be0545518ea564dee1e359719e7541fd701c3a`, data `0xd9aba111000000000000000000000000901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd` (last report Dec 2, 2026 8:25 PM ET; +0.000058 USDC unbooked on 3.999999 debt; preflight ok) | `reportVaultIdle` NOTHING_TO_BOOK (6.000001 = 6.000001); `tend` TEND_UNSUPPORTED |

The v1 row is the call that clears issue #80 (v1 `reporter-freshness`). Any EOA can send it, but sending is a transaction, and that is Kevin's call.

## Chainlink Automation on Base Sepolia

**Verified** from the official docs: [Supported Networks](https://docs.chain.link/chainlink-automation/overview/supported-networks) and the changelog entry ["Automation on Base Sepolia"](https://docs.chain.link/changelog/automation-on-base-sepolia) (Jun 28, 2024).

| Item | Value |
| --- | --- |
| Registry | `0x91D4a4C3D448c7f3CB477332B1c7D420a5810aC3` |
| Registrar | `0xf28D56F3A707E25B71Ce529a21AF388751E1CF2A` |
| Payment premium | 50% |
| Check gas limit | 10,000,000 |
| Perform gas limit | 5,000,000 |
| Max perform data size | 1,000 bytes |
| Minimum upkeep spend | 0.1 LINK |

A read-only `eth_call` on 14 Dec 2026 confirmed that both addresses have code. `typeAndVersion()` returns `AutomationRegistry 2.3.0` for the registry and `AutomationRegistrar 2.3.0` for the registrar.

Using Automation would need more than these addresses:

- **An upkeep contract.** Reporter doesn't implement `checkUpkeep` / `performUpkeep`. A small wrapper could mirror this engine on-chain, or a custom-logic upkeep could call `TestnetKeeper.poke()`. Either one is a Vault-bot contract change.
- **LINK funding** for the upkeep, which means moving funds.

Both need Kevin's approval. Until then, the M1 path is this CRE and off-chain dry run plus a human sending the unsigned tx.

## Files

- `cre/peg-rate-verification/keeper.ts`: the engine, Reporter ABI and errors, unsigned tx, and execution interface
- `cre/peg-rate-verification/keeperRead.ts`: the multicall layout and decoding, plus the v2 and v1 targets
- `cre/peg-rate-verification/keeperCli.ts` and `cre/scripts/keeper-run.ts`: the runner
- `cre/peg-rate-verification/keeper.test.ts`: tests for:
  - drift against the Solidity and manifests
  - every due/not-due boundary, the rate limits, tendTrigger, shutdown and the sentinel tiers
  - calldata, revert decoding and the read layout
  - the CLI, including error handling
- `fixtures.v2.ts`: Reporter preflight semantics rewritten from the Solidity; `main.ts`, `live.ts`, `v2.ts`, `config.ts`, `config.sepolia-v2.json`: the integration
