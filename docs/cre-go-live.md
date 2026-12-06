# CRE go-live: the exact path to a real DON run (Base Sepolia, read-only)

Status on 5 Dec 2026: **nothing runs on a CRE DON.** `cre whoami` shows `Deploy Access: Not enabled` for the VeriYield organization (`kmandracchia@bnl.gov`, CLI v1.42.0).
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

Run order once access is enabled (every command is from the CLI help; run from `cre/`):

```bash
cre whoami                                   # Deploy Access: Enabled
cre registry list                            # Private (Chainlink-hosted), Type: off-chain
(cd peg-rate-verification && npm run predeploy)   # all gates, includes simulate; no --broadcast anywhere
cre workflow simulate ./peg-rate-verification --target sepolia-settings   # one last local run, no --broadcast

# the go-live PR (separate, after approval) edits workflow.yaml for sepolia-settings only:
#   workflow-name: "veriyield-sepolia-vault-monitor"    (the "-sim" name is for simulation)
#   remove the "Not used in simulation. Do not deploy" comment; keep deployment-registry: "private"
#   and updates the predeploy `workflow-yaml-do-not-deploy` gate to allow exactly that one target.

cre workflow deploy ./peg-rate-verification --target sepolia-settings
```

The private-registry doc says deploy compiles, uploads the artifacts to the CRE Storage Service and registers the workflow with the login session: no transaction prompt, and the workflow is `Active` immediately. The cron is `0 */15 * * * *` (every 15 minutes, six-field); CRE's fastest allowed cron interval is 30 seconds.

Verify, still read-only:

```bash
cre workflow list --registry private
cre workflow get ./peg-rate-verification --target sepolia-settings --output json
cre execution list veriyield-sepolia-vault-monitor --limit 5 --json
cre execution logs <execution-uuid>
```

Stop it any time: `cre workflow pause ./peg-rate-verification --target sepolia-settings`. `cre workflow delete` removes all versions.

What does **not** happen in this step: no `--broadcast`, no onchain write, no secrets, no linked key, no mainnet registry transaction.

## Step 3: what changes in the panel

| Moment | SI Agent panel | Why |
| --- | --- | --- |
| Today | `Chainlink checks: 31/32 pass`, "warning: reporter-freshness", "off-chain runner, not a CRE DON run". `"CRE Verified" is preview only` stays | Honest: real checks, no DON |
| Access granted, workflow deployed, first executions `SUCCESS` (seen in `cre execution list`) | Add one line: "CRE DON: Base Sepolia vault check running every 15 min, last run N min ago". `"CRE Verified"` stays preview | A DON run exists, but the panel can only claim what it can read |
| A fresh DON execution can be read programmatically and the Sepolia profile is healthy | `"CRE Verified"` becomes a real, dated badge ("verified by CRE DON run N min ago") and disappears when the last run is older than 30 minutes | The word "verified" must be backed by a recent run |

**Decision needed before the second and third rows:** how the app learns about DON executions. The docs describe `cre execution list/status/logs` (CLI) and the CRE platform UI (app.chain.link/cre), and the CLI accepts `CRE_API_KEY`. I did not find a documented HTTP API for the website to call, so do not assume one. Options:
(a) the workflow's existing alert relay (`alerting.relayUrl`, an HTTP POST from the DON) posts reports to a VeriYield route; that turns on outbound HTTP and needs a shared secret and storage, so it is its own reviewed change;
(b) a manual badge updated by a person after `cre execution list`; (c) keep the panel on the off-chain runner and use the DON only as a second opinion in the Actions monitor. Recommended: (c) first, then (a).

## Other things the go-live PR must not forget

- `deployment-registry` is per target; leave the other two targets `private` and undeployed until their turn.
- Mainnet and Solana targets stay "Do not deploy" until Sepolia has run for a few days with healthy executions.
- Sepolia vault checks include `reporter-freshness`, which is a real warning today (see below). A DON run would report the same warning.

## Issue #80: a real Sepolia warning (needs a transaction, not a CRE fix)

`reporter-freshness`: the strategy has not reported for more than 48 hours (`max 172800s`; the live read at 18:57 ET on 5 Dec showed 253,918 s, about 70 hours). The check detail says
"Aave interest is not being booked; call Reporter.reportStrategy". That is a transaction for Kevin or the Vault bot (a role holder calling `Reporter.reportStrategy`). The monitor, the status route and
the panel will keep showing the warning until someone does. Nothing in this PR sends it.
