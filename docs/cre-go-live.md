# CRE go-live: the exact path to a real DON run (Base Sepolia, read-only)

Status on 5 Dec 2026: **nothing runs on a CRE DON.** The deploy-ready path is in this repo (`npm run cre:ready`, `npm run cre:deploy`). `cre whoami` shows `Deploy Access: Not enabled` for the VeriYield organization (`kmandracchia@bnl.gov`, CLI v1.42.0).
What does run today is an **off-chain runner**: `GET /api/chainlink-status` on the VeriYield server runs the same check code as the CRE workflow over public RPCs
(see "What is live now"). It is not a CRE DON run, and the dashboard says so.

Everything below is verified against the CLI's own `--help` (v1.42.0) and Chainlink's CRE docs
([Requesting Deploy Access](https://docs.chain.link/cre/guides/operations/deploy-access), [Deploying Workflows](https://docs.chain.link/cre/guides/operations/deploying-workflows),
[Deploying to the Private Registry](https://docs.chain.link/cre/guides/operations/deploying-to-private-registry-ts), [Service Quotas](https://docs.chain.link/cre/service-quotas)).
Flags that are not in the CLI help are not used here.

## What is live now (this repo)

| Piece | What it is | Real? |
| --- | --- | --- |
| `GET /api/chainlink-status` | Runs the Base mainnet profile (USDC/USD, ETH/USD, L2 sequencer, Aave rate: 6 checks) and the Base Sepolia vault profile (26 checks) with `cre/peg-rate-verification` code, public RPCs only, no secrets; cached 120 s | Real read-only checks, **off-chain**, not CRE |
| SI Agent panel | Shows `Chainlink checks: N/M pass`, failed check names, age, "off-chain runner, not a CRE DON run" | Real status |
| `npm run monitor:live` + `cre-live-monitor.yml` | Same checks every ~30 min in GitHub Actions; opens one deduped issue per profile (#80 is the current Sepolia one) | Real, off-chain |
| `cre workflow simulate` | Local simulation of all three targets (`npm run predeploy`) | Local only |
| `"CRE Verified"` badge | Preview. Stays preview until a DON deploy has run and its executions can be read | **Preview** |

## Step 0: what blocks it

Only `Deploy Access`. Per the docs it is required for `cre workflow deploy` and nothing else: simulation, the live harness and everything above keep working without it.
The private registry is already available to the organization (`cre registry list` shows `Private (Chainlink-hosted)`, `Type: off-chain`, plus `ethereum-mainnet`, `Type: on-chain`).

## Step 1: request Early Access (Kevin approves and runs it; nothing here has run it)

Two ways, both from the docs:

1. CLI: `cre account access`. Interactive; it checks status, then asks "Request deployment access?", the purpose (Hackathon, Evaluation or Production Integration) and a short use case, then submits. The CLI help describes it as "Check or request deployment access".
2. Web: https://app.chain.link/cre/request-access.

Suggested answers: purpose **Evaluation**; use case: "VeriYield: read-only cron workflows that monitor Chainlink Data Feeds, the L2 sequencer feed and a Base Sepolia vault (no writes, no secrets); a mainnet multi-chain monitor and a Solana feed monitor follow."

Chainlink follows up by email. Check with `cre whoami`: it must show `Deploy Access: Enabled`. (The docs also say the CLI prompts for access by itself after a successful `cre workflow simulate` or on a deploy attempt.)

## Step 2: which workflow first

**`sepolia-settings` in `cre/peg-rate-verification/workflow.yaml`**: the Base Sepolia vault check. Why this one:

- Testnet only (chain 84532): no mainnet exposure, no funds.
- Read-only: EVM reads through Multicall3 only. `config.sepolia.json` has `alerting.enabled: false` and an empty `relayUrl`, so the workflow makes **no HTTP calls at all**.
- Needs no secrets (`secrets-path: ""`) and no wallet. The private registry authorizes with the CRE login session: no `cre account link-key`, no `CRE_ETH_PRIVATE_KEY`, no ETH, no Ethereum RPC.
- It already runs under `cre workflow simulate` (predeploy gate `sims: sepolia-settings`), and it is the profile that carries real alerts today (#80).
- Private registry quota is 3 workflows per organization: Sepolia first, mainnet monitor second, Solana third.

### The one command (after Kevin says yes)

The go-live PR makes `sepolia-settings` the deploy candidate: workflow name **`veriyield-sepolia-vault-monitor`** (the `-sim` name is gone), private registry (`deployment-registry: "private"`), no secrets file, alerting off. The other two targets keep "Do not deploy".

Run from `cre/peg-rate-verification` with the CLI on the PATH (`/home/box/.cre/cre` on the box) and `cre login` done:

```bash
npm run cre:ready        # read-only readiness check; exits 2 while Deploy Access is not enabled
VERIYIELD_CRE_DEPLOY_OK=sepolia-settings npm run cre:deploy
```

`npm run cre:ready` checks, in order: the CLI is signed in; **Deploy Access** (parsed from `cre whoami`); the explicit opt-in; static predeploy gates (secrets scan, no deploy commands in CI or package scripts, `workflow.yaml` deploy-candidate rules, alerting off); `config.sepolia.json` equals `contracts/deployments/base-sepolia.json` (14 addresses) and the shared launch numbers in `contracts/src/libraries/BaseConstants.sol` (peg band, heartbeat, seed). The v1 testnet `allocatorExpected` pin is checked against `testnet-allocator-limits.json` (live 10000/0), and the writer defaults are checked against the BaseConstants mainnet limits; the read budget (3 EVM reads per run, CRE's limit is 15); tsc, vitest, bun handler tests and the official-source address check (skipped by `-- --quick`); and a real `cre workflow simulate` of `sepolia-settings` (production limits on, never `--broadcast`).
A known on-chain warning such as `reporter-freshness` (issue #80) is reported as vault health but does not block a deploy; add `-- --require-healthy` to block on it.
Exit codes: `0` ready, `1` something is wrong, `2` the only blockers are Deploy Access and the opt-in.

`npm run cre:deploy` refuses (exit 3) unless `VERIYIELD_CRE_DEPLOY_OK` equals exactly `sepolia-settings` (no lists, no other target), then re-runs the full `cre:ready` and refuses if it fails, then runs exactly:

```bash
cre workflow deploy peg-rate-verification --target sepolia-settings
```

(from `cre/`; the CLI asks its own confirmation if a workflow of that name already exists). `npm run cre:deploy -- --dry-run` prints that command and stops. Nothing in CI or in any bot runs `cre:deploy`; the repo's package-script scan and `no-deploy-commands` gate would fail on a literal `cre workflow deploy` in a script or workflow file.

The private-registry doc says deploy compiles, uploads the artifacts to the CRE Storage Service and registers the workflow with the login session: no transaction prompt, no gas, and the workflow is **`Active` immediately** (the first cron run happens on the next 15-minute mark). The cron is `0 */15 * * * *` (every 15 minutes, six-field); CRE's fastest allowed cron interval is 30 seconds.

### Observe it (read-only; every flag below is in `cre ... --help` v1.42.0 and the CLI reference at docs.chain.link/cre/reference/cli)

Run from `cre/`, signed in as a user in the VeriYield org (or with `CRE_API_KEY` set):

```bash
cre workflow list --registry private
cre workflow get peg-rate-verification --target sepolia-settings --output json
cre execution list veriyield-sepolia-vault-monitor --limit 5
cre execution status <execution-uuid>
cre execution logs <execution-uuid>
cre execution events <execution-uuid>
```

- `workflow list` shows the workflow, its status and its 64-hex workflow ID (also accepted by `execution list`). `workflow get` prints deployment health and the most recent execution for the workflow configured for the target.
- `execution list` takes `--status TRIGGERED|IN_PROGRESS|SUCCESS|FAILURE`, `--start`/`--end` (ISO 8601), `--limit` (max 100) and `--output json`. A top-level `SUCCESS` can read `SUCCESS (completed with errors)` if a capability call failed.
- `execution logs` prints the workflow's own `[USER LOG]` lines: the one-line verdict (`... checks passed (failed: ...)`) and each `[FAIL]` check, i.e. the same text the simulator prints.
- The same data is in the CRE platform UI: app.chain.link/cre/workflows (Activity chart, Execution tab with status and **Credits Used**, Events and Logs tabs). Check Credits Used after the first few runs: a 15-minute cron is 96 runs a day.
- **No documented HTTP API for the website.** The documented ways to read executions are the CLI (login session or `CRE_API_KEY`) and the platform UI, so the app cannot show DON executions by itself. See the decision below.

### Pause, resume, update, delete

```bash
cre workflow pause peg-rate-verification --target sepolia-settings     # stops triggers; keeps the registration
cre workflow activate peg-rate-verification --target sepolia-settings  # resumes it
cre workflow delete peg-rate-verification --target sepolia-settings    # permanent; the CLI makes you type the name
```

`pause`, `activate` and `delete` use the registry of the target automatically (private here), need no wallet and cost no gas. Pause is the "stop it now" button: the dashboard shows the status as `PAUSED`. To update, deploy again with the same workflow name (the CLI asks before replacing; `--yes` skips that prompt and is deliberately not used by `cre:deploy`).

What does **not** happen in this step: no `--broadcast`, no onchain write, no secrets, no linked key, no mainnet registry transaction.

## Step 2b: what the go-live PR already proves (no deploy needed)

- `cre workflow simulate peg-rate-verification --target sepolia-settings --non-interactive --trigger-index 0` runs the compiled workflow in Chainlink's local simulator against live Base Sepolia with production limits on: 3 `CallContract` reads (three Multicall3 batches, 15 allowed), 26/26 checks, alert delivery `disabled`, no HTTP. The one failing check is `reporter-freshness` (issue #80), a real on-chain finding.
- `vitest` covers `cre:ready` and `cre:deploy` against a fake `cre` binary that only logs its arguments, so the exit codes, the opt-in refusal and the exact deploy command are tested without the real CLI, a login or a deploy.

## Step 3: what changes in the panel

| Moment | SI Agent panel | Why |
| --- | --- | --- |
| Today | `Chainlink checks: 31/32 pass`, "warning: reporter-freshness", "off-chain runner, not a CRE DON run". `"CRE Verified" is preview only` stays | Honest: real checks, no DON |
| Access granted, workflow deployed, first executions `SUCCESS` (seen in `cre execution list`) | Add one line: "CRE DON: Base Sepolia vault check running every 15 min, last run N min ago". `"CRE Verified"` stays preview | A DON run exists, but the panel can only claim what it can read |
| A fresh DON execution can be read programmatically and the Sepolia profile is healthy | `"CRE Verified"` becomes a real, dated badge ("verified by CRE DON run N min ago") and disappears when the last run is older than 30 minutes | The word "verified" must be backed by a recent run |

**Decision needed before the second and third rows:** how the app learns about DON executions. The docs describe `cre execution list/status/logs` (CLI) and the CRE platform UI (app.chain.link/cre), and the CLI accepts `CRE_API_KEY`. I did not find a documented HTTP API for the website to call, so do not assume one. Options:
(a) the workflow's existing alert relay (`alerting.relayUrl`, an HTTP POST from the DON) posts reports to a VeriYield route; that turns on outbound HTTP and needs a shared secret and storage, so it is its own reviewed change;
(b) a manual badge updated by a person after `cre execution list`; (c) keep the panel on the off-chain runner and use the DON only as a second opinion in the Actions monitor. Recommended: (c) first, then (a).

## Other things to remember

- `deployment-registry` is per target; the other two targets stay `private` and undeployed until their turn (the `workflow-yaml-do-not-deploy` predeploy gate requires their "Do not deploy" note and allows exactly one deploy candidate, `sepolia-settings`).
- Mainnet and Solana targets stay "Do not deploy" until Sepolia has run for a few days with healthy executions.
- Sepolia vault checks include `reporter-freshness`, which is a real warning today (see below). A DON run would report the same warning.

## Issue #80: a real Sepolia warning (needs a transaction, not a CRE fix)

`reporter-freshness`: the strategy has not reported for more than 48 hours (`max 172800s`; the live read at 18:57 ET on 5 Dec showed 253,918 s, about 70 hours). The check detail says
"Aave interest is not being booked; call Reporter.reportStrategy". That is a transaction for Kevin or the Vault bot (a role holder calling `Reporter.reportStrategy`). The monitor, the status route and
the panel will keep showing the warning until someone does. Nothing in this PR sends it.
