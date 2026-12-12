# Agent 1: Risk & Depeg Sentinel

The first M1 Chainlink agent. It watches the Chainlink USDC/USD Data Feed, the L2 sequencer uptime feed and the
Base Sepolia v2 vault, sorts what it sees into a risk tier, and writes **unsigned** GuardianModule de-risk calls for a
person to review. It never holds a key, never signs and never sends a transaction.

| | |
| --- | --- |
| Engine | `cre/peg-rate-verification/sentinel.ts` (pure, deterministic, no I/O) |
| CRE integration | `v2.ts` (snapshot adapter + `sentinel` key on the v2 report), `main.ts` (logs the tier and proposals) |
| Off-chain runner | `sentinelCli.ts` + `cre/scripts/sentinel-run.ts` (`npm run sentinel:run`) |
| Config | `sentinel` block in `config.sepolia-v2.json` |
| Tests | `sentinel.test.ts` (85 tests) plus the existing v2 / handler parity suites |

## Architecture

```
            one Multicall3 aggregate3 eth_call (1 of CRE's 15 reads; same call as before, +2 sub-calls)
 CRE cron ─┐        │
           ├──> v2.ts buildV2Report ──> 33 existing checks (unchanged verdict / alerting)
 sentinel: │        └──> sentinelSnapshotV2 ──> sentinel.ts evaluateSentinel(snapshot, policy)
 run (RPC  │                                        │
 or fixture)┘                                       └──> { tier, alerts[], proposals[] (unsigned), skipped[], metrics }
```

- **No new CRE workflow.** The sentinel runs inside the existing `peg-rate-verification` workflow on the
  `sepolia-v2-settings` target, so the 3-workflow limit is untouched. The only new reads are two extra sub-calls
  inside the same multicall: `strategy.isShutdown()` and `strategy.emergencyAdmin()` (IStrategyControl).
- The sentinel **never changes** the monitor's `ok` / `severity` / `alert`, the check list, or alert delivery. It is
  an extra `sentinel` key on the report (absent when the config has no `sentinel` block).
- `evaluateSentinel` uses only its inputs (no clock, no randomness): every CRE node and every test gets the same
  tier and byte-identical calldata from the same snapshot.

## Tiers and triggers

Tier = the highest alert. Thresholds come from the `sentinel` block and the profile's own feed settings
(drift-tested against `BaseConstants.sol`).

| Trigger (alert code) | WATCH | WARNING | CRITICAL |
| --- | --- | --- | --- |
| USDC/USD depeg (`DEPEG`), bps from $1, inclusive | ≥ 50 | ≥ 100 | ≥ 200 (= hook DEPEG_MIN/MAX) or outside the hook band |
| Feed age (`FEED_PAST_HEARTBEAT` / `FEED_LATE` / `FEED_NEAR_CUTOFF` / `FEED_STALE`) | > heartbeat 86,400 s | > heartbeat + 300 s | ≤ 900 s before the hook's 90,000 s cutoff, or past it |
| Invalid round (`FEED_INVALID`): answer ≤ 0, updatedAt 0 / future, answeredInRound < roundId | | | always |
| Feed unreadable (`FEED_UNREADABLE`) | | always | |
| Sequencer (`SEQUENCER_GRACE` / `SEQUENCER_DOWN` / `SEQUENCER_INVALID`), as `_sequencerOk` | | up ≤ 3,600 s | down, or invalid round |
| Deposit cap utilization (`CAP_UTILIZATION`) | ≥ 80% | ≥ 95% | |
| Idle vs AllocatorGuard floor (`IDLE_BELOW_FLOOR` / `IDLE_CRITICAL`) | | below floor | below 50% of floor |
| Debt above allocator cap / max_debt (`DEBT_OVER_*`) | | always | |
| Unrealised strategy loss (`STRATEGY_LOSS`) | | ≥ 10 bps | ≥ 100 bps |
| Strategy shut down with debt | | always | |
| Reporter freshness (`REPORT_STALE`), only with debt | > 12 h (REPORT_INTERVAL) | > 48 h | |
| Deposits paused / never opened (`DEPOSITS_PAUSED`) | always | | |
| Vault shut down (`VAULT_SHUTDOWN`) | | | always (nothing proposed) |
| Some inputs unreadable (`DATA_UNAVAILABLE`) / whole read failed (`READ_FAILED`) | partial | whole read | |

Missing data never produces a proposal: a check whose inputs are unreadable is skipped and reported.

## Guardian proposals

Only the de-risk functions of `contracts/src/GuardianModule.sol` (all `onlyGuardian`). Signatures, selectors and
hand-built calldata are tested against the Solidity source.

| Proposed for | Call | Notes |
| --- | --- | --- |
| Depeg WARNING/CRITICAL, stale/near-cutoff/invalid feed, sequencer down/invalid | `pauseDeposits()` | 14-day pause from the hook's one PAUSE_MAX budget. Skipped if already paused that far or never opened; if the budget would be exceeded (`PauseBudget` revert) `lowerCap(totalAssets)` is proposed instead |
| Strategy loss CRITICAL, pause-budget fallback | `lowerCap(totalAssets)` | Removes deposit room; skipped if assets already fill the cap |
| Depeg / feed / sequencer CRITICAL (freeze at current debt), loss WARNING (freeze), loss CRITICAL (0) | `lowerMaxDebt(strategy, newMax)` | Lowest target wins; skipped if max_debt is already at or below it |
| Depeg CRITICAL (to 0), idle floor (restore floor), debt over cap / max_debt, loss CRITICAL, strategy shut down with debt | `deallocate(strategy, targetDebt, 10)` | maxLossBps = MAX_LOSS_BPS; lowest target wins; `expectedRevert` set when the unrealised loss exceeds it |
| Strategy loss CRITICAL | `shutdownStrategy(strategy)` | Only if the guardian module is the strategy's emergencyAdmin and it is not already shut down |

Order: stop inflow, freeze allocation, unwind, shut down. Each proposal has `target` (the GuardianModule),
`chainId` 84532, `value: "0"`, `calldata`, `selector`, decoded `args`, `signer` (`GuardianModule.guardian()` at read
time), `tier`, `triggers`, `summary`, `expectedRevert`, **`requiresHumanSignature: true`** and **`broadcast: false`**. What
was considered and dropped is in `skipped` with the reason. Nothing executes these: a guardian signer reviews and
sends them by hand (and only with Kevin's say-so).

## Run it

```bash
cd cre/peg-rate-verification && npm ci
npm run sentinel:run                                  # live: one eth_call to https://sepolia.base.org, JSON to stdout
npm run sentinel:run -- --markdown                    # human-readable
npm run sentinel:run -- --mode fixture --scenario depeg-critical --out /tmp/sentinel.json
npm run sentinel:run -- --help                        # scenarios: live-9dec allocated depeg-watch depeg-warning
                                                      #   depeg-critical feed-stale sequencer-down idle-floor strategy-loss
```

Exit code: 0 NORMAL/WATCH, 1 WARNING, 2 CRITICAL, 3 runner error. Output schema `veriyield.sentinel.run/v1`:
`generatedAt`, `mode` (`live-rpc` | `fixture`), `scenario`, `chain`, `monitor` {severity, summary}, `sentinel`
(schema `veriyield.sentinel/v1`), `requiresHumanSignature: true`, `broadcast: false`.

### Through the CRE simulator

```bash
cd cre && ~/.cre/cre workflow simulate peg-rate-verification --target sepolia-v2-settings --non-interactive --trigger-index 0
```

The log shows `sentinel <TIER>: ...` and one `proposal [...] ... (unsigned, broadcast false)` line per proposal; the full
verdict is under `sentinel` in the returned JSON. To see proposals on a healthy chain, simulate with a
failure-injection copy of the config (e.g. depeg bands `0/1/2` bps) via `--config <file>`. This is the local
simulator: no DON, no deploy, `--broadcast` never passed.

## Not in this change

- No hosted CRE deploy (still needs Chainlink's terms and Kevin's OK), no on-chain writes (a CRE write would need a
  receiver contract), no role grants, no keys.
- `/api/chainlink-status` and `cre-sim-record.mjs` are untouched: PR #127 is open on those files. Surfacing the sentinel
  tier on the status API is a follow-up once #127 merges.
- Alert delivery is unchanged (still driven by the monitor's severity; alerting is off in every committed config).
