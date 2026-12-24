# Continuous monitoring without CRE deploy access: `monitor:live` + a scheduled workflow

CRE deploy access is gated (see [cre-deploy-access.md](cre-deploy-access.md)), so nothing runs continuously on a DON today.
This gives the same checks continuous coverage now, with no CRE login, no keys and no secrets.

## What it is

`npm run monitor:live` (from `cre/peg-rate-verification`, needs [bun](https://bun.sh)) runs **the same check code the CRE
workflow runs** for all four profiles, reading public RPCs over plain JSON-RPC:

| Profile | Config | Checks |
| --- | --- | --- |
| `monitor` | `config.simulation.json` | 39: six-chain USDC/ETH/native feeds, sequencers, Aave APY, cross-chain spreads |
| `sepolia` | `config.sepolia.json` | 26: Base Sepolia vault, wiring, backing, governance, flow reconciliation |
| `sepoliaV2` | `config.sepolia-v2.json` | 31 counted + 2 informational: the v2 vault on Base Sepolia, the feed as the deposit hook sees it, vault health, role holders, timelock `minDelay`, reporter freshness, in **one** Multicall3 read |
| `solana` | `config.solana.json` | 5: SOL / USD Solana feed + Ethereum cross-check ([chainlink-solana-feeds.md](chainlink-solana-feeds.md)) |

It signs nothing, sends nothing and holds nothing. It is **not a CRE run**: no CRE capability, no DON consensus. The
read plan and the report builders are the CRE workflow's (`live.ts` mirrors `main.ts`), and a bun parity test
(`handler_spec.ts`, "parity: ...") feeds the same fake chain to the real CRE handler (SDK test runtime) and to the live
runner and requires **identical report JSON** and the same reads and block tags for healthy, critical, chain-down and
Solana cases. If someone changes one path and not the other, that test fails.

```bash
cd cre/peg-rate-verification
npm run monitor:live                                   # human summary
npm run monitor:live -- --json                         # report JSON (schema veriyield.monitor.live/v1)
npm run monitor:live -- --markdown                     # markdown tables
npm run monitor:live -- --profile solana --out /tmp/r  # one profile; writes report.json, report.md, issues.json
npm run monitor:live -- --config-monitor /tmp/x.json   # failure injection with a local config copy
npm run monitor:live -- --issues dry-run               # show the GitHub issue requests it WOULD make; sends none
npm run monitor:live -- --help
```

The v2 profile loads watched addresses from the candidate manifest named by **`V2_CANDIDATE_MANIFEST`** in `cre/peg-rate-verification/v2CandidateManifest.ts` (the same path is `sepoliaV2.candidateManifest` in `config.sepolia-v2.json`): `contracts/deployments/base-sepolia.v2.redeploy.json`. That file is written by the fresh redeploy and is gitignored. `/api/chainlink-status` and `/api/agent-activity` load it through `loadCandidateManifestFromDisk`. If it is missing, or `"broadcast"` is not true, checks still run against the current v2 deployment in `contracts/deployments/base-sepolia.v2.json`, and the report adds an informational `v2-candidate-pending` note. `expectShutdown` is `true` for that current vault: it was deliberately shut down on 16 Dec 2026 (first shut block 72,539,597). The shutdown checks pass only while it stays shut, and fail if it is unexpectedly open. When the candidate is a live broadcast, loaders overlay those addresses and set `expectShutdown` to `false`, so the fresh vault must be open.

`--profile sepoliaV2` (config flag `--config-sepoliaV2`) runs only the v2 vault profile. Its two **informational** checks
(`v2-timelock-min-delay`, `v2-temp-signers`) describe known testnet state: they are printed and listed in the report, but do not
count in passed/total, severity, the exit code or the GitHub issue, so a healthy testnet v2 vault exits 0. Once the delays are raised and the temporary keys revoked they pass; to make a regression page, drop the
`informational: true` marker on those two checks in `cre/peg-rate-verification/v2.ts` (a one-line change each). The same checks feed
`/api/chainlink-status` (`profiles.sepoliaV2`, top-level `informational[]`).

**Exit codes** (same as `monitor:report` and `solana:live`): `0` healthy, `1` warning, `2` critical, `3` the harness could not
run (bad flag or config). The JSON has one report per profile (the same fields the CRE workflow returns, including
`markdown`) inside an envelope with `severity`, `exitCode`, `summary` and `transient`.

`--confirm-delay <s>` re-reads an unhealthy profile once after a pause and reports the second result; a profile that was bad
once and healthy on the re-read is listed in `transient` and counts as healthy. The scheduled workflow uses 60 s to filter RPC blips.

## RPC endpoints, rate limits and fallback

Endpoints live in `cre/peg-rate-verification/live.rpcs.json`: public, keyless, tried in order, the first being the one
`cre/project.yaml` uses (a test enforces that). Probed 3 Dec 2026 for `eth_call` and the `finalized` tag:

| Chain | Endpoints (in order) |
| --- | --- |
| Ethereum | ethereum-rpc.publicnode.com, eth.drpc.org, 1rpc.io/eth |
| Base | mainnet.base.org, base-rpc.publicnode.com, 1rpc.io/base |
| Arbitrum | arb1.arbitrum.io/rpc, arbitrum.gateway.tenderly.co, 1rpc.io/arb (Tenderly and 1RPC are in Arbitrum's provider list, docs.arbitrum.io; publicnode was removed: it answers `finalized` eth_calls with HTTP 403 "archive requests require a personal token", 4 Dec 2026) |
| OP Mainnet | mainnet.optimism.io, optimism-rpc.publicnode.com |
| Polygon | polygon-bor-rpc.publicnode.com, polygon.drpc.org, 1rpc.io/matic, tenderly.rpc.polygon.community, rpc-mainnet.matic.quiknode.pro (all five are in Polygon's own RPC docs, docs.polygon.technology/pos/reference/rpc-endpoints) |
| Avalanche | api.avax.network/ext/bc/C/rpc, avalanche-c-chain-rpc.publicnode.com |
| Base Sepolia | sepolia.base.org, base-sepolia-rpc.publicnode.com |
| Solana | solana-rpc.publicnode.com, api.mainnet-beta.solana.com |

A run makes 12 requests (6 mainnet multicalls, 3 Sepolia v1, 1 Sepolia v2, 1 Solana, 1 Ethereum cross-check), twice an hour. A 429 or 5xx is
retried once on the same endpoint (0.5 s backoff), then the next endpoint is tried; the one that worked is preferred for the
rest of the run. If every endpoint fails, the affected checks fail (critical for feeds/peg) and the error names each host and reason.
Re-check the list any time with `npm run probe:rpcs` (read-only: `eth_chainId`, one `eth_call` at `finalized`, Solana `getHealth`; exit 0/1/2; flags an endpoint whose finalized round is more than 300 s away from the primary's as "not comparable"). The workflow runs it on manual dispatches and puts the table in the job summary. Probed and rejected: llamarpc, cloudflare-eth, ankr (need keys or block), polygon-rpc.com (disabled), base.drpc.org (rate limited).
Public endpoints change without notice: edit the JSON, never put a key in it. `finalized` can lag differently per endpoint
(about 20 min on Ethereum), which the existing runbook already treats as expected noise for cross-chain spreads.

## Aligned re-check for cross-chain spreads

Chains finalize on different clocks (Polygon and Avalanche within seconds, Ethereum and the L2s 15 to 30 minutes), so in a fast market the six
finalized prices can disagree by more than the 200 bps ETH/USD limit while every feed is correct (3 Dec 2026: 217 bps; ETH moved about 2% in a
few hours). When a `cross:*:spread` check fails, the harness reads the six chains once more at `latest` (all within a second) and re-evaluates
only that check on those aligned prices:

| Aligned reads | Result |
| --- | --- |
| agree (spread within the limit) | the check is reported as a **pass** with both numbers in its detail ("... finalization lag, not a feed mismatch"); the run is listed under `rechecks` as `explained` |
| still disagree | the check is left exactly as the CRE workflow would report it; `rechecks` records `confirmed` with the aligned numbers |
| too few chains answer | check unchanged; `rechecks` records `unavailable` |

It costs 6 extra requests, only when a spread check already failed. Per-feed checks are never re-evaluated. `--aligned-recheck off` disables it. The CRE
workflow (`main.ts`) does not do this, so the parity tests cover every case in which the aligned read equals the finalized read. `rechecks` and
`transientDetails` (what a profile looked like on its first read when the confirmation re-read recovered it) are new optional envelope fields; the per-profile
report JSON is unchanged.

## Sepolia feed early warning

`sepolia-usdc-feed-freshness` is graded, not binary: warning once the round is older than the heartbeat + `feedLateGraceSeconds` (300), critical once it is within
`feedCriticalHeadroomSeconds` (900) of the vault hook's cutoff (`feedHeartbeatSeconds + stalenessMarginSeconds` = 90,000 s, equal to `BaseConstants.STALENESS`; a test compares them).
Past the cutoff deposits stop (withdrawals do not). See the runbook row.

## The scheduled workflow: `.github/workflows/cre-live-monitor.yml`

| Trigger | Issue mode | Notes |
| --- | --- | --- |
| `schedule` `11,41 * * * *` (every 30 min) | `apply` | GitHub cron drifts by minutes and can skip runs under load; treat it as "about every 30 minutes" |
| `workflow_dispatch` | input, default `dry-run` | `off`, `dry-run` or `apply` |
| `pull_request` (only when the workflow or the harness changes) | `off` | report-only, `continue-on-error`, same-repo branches only |

Safety: top-level `permissions: contents: read`; only the job adds `issues: write`; no secrets except the built-in
`GITHUB_TOKEN`; no `pull_request_target`; `github.event.repository.fork == false` and a same-repo check for PRs; concurrency group
`cre-live-monitor` (no overlap, no cancel); `timeout-minutes: 10`; actions pinned to the same major tags as the other
workflows (`checkout@v4`, `setup-node@v4`, `setup-bun@v2`, `upload-artifact@v4`). It never calls the `cre` CLI. A predeploy gate
(`live-monitor-workflow`) fails if any of that is loosened. The job fails only for a harness error (exit 3) or a failed issue update
in apply mode; findings (exit 1/2) do **not** fail it, so it can never block a required check. Every run uploads
`report.json`, `report.md` and `issues.json` as the `cre-live-monitor-report` artifact (14 days) and writes the markdown to the job summary.

### Issues (one per profile, deduped)

Alert key `cre-monitor:<profile>`; title `CRE monitor alert: <profile> [cre-monitor:<profile>]`; hidden markers in the body.

| State | Action |
| --- | --- |
| warning or critical, no open issue | create it, labels `cre-monitor` + `critical` or `warning` |
| same severity and failed checks as the open issue | nothing (no edit, no comment) |
| failed set or severity changed | update the body and labels, add one comment |
| healthy and an open issue exists | comment and close |
| profile not run this time | untouched |

At most 3 open issues, ever. `--issues-min critical` makes warnings count as healthy. Labels are created by GitHub on first use.
Text from checks is sanitized (no `@mentions`, no issue refs). To stop alerts, disable the workflow in the Actions tab or set the
schedule's mode to `off`; to try it safely, run it by hand with `dry-run` and read the job summary and `issues.json`.

`--issues apply` refuses to run outside GitHub Actions (`GITHUB_ACTIONS=true`) and needs `GITHUB_TOKEN` and `GITHUB_REPOSITORY`.
Locally use `--issues dry-run`: with a read-only token it lists existing issues (GET only), without one it makes no HTTP call.

## What to do when an issue opens

Open the issue: the failed checks are listed with their detail. [cre-alert-runbook.md](cre-alert-runbook.md) has a row per check.
Re-run `npm run monitor:live`. Warnings on `cross:*` and `*:freshness` during fast markets are usually finalized-block lag.
An issue that closes itself within an hour was transient.

## Limits (be honest about them)

- Not CRE: it proves the checks and the data, not CRE connectivity or consensus.
- GitHub cron is best effort, can skip or delay runs, and is disabled by GitHub in public repositories after 60 days without repository activity.
- A public-RPC outage looks like a critical alert (a blind spot is an alert); the 60 s re-read and the fallback list reduce but do not remove that.
- It watches the committed configs (testnet vault, Sepolia addresses, the six-chain list). When contracts or feeds change, change the configs.
- Public endpoints see GitHub runner IPs; if one starts blocking them, move it down the list.
