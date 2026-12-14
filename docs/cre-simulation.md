# Scheduled CRE simulation ("CRE simulation")

A GitHub Actions job runs the real CRE CLI's local simulator on a schedule and publishes the result, so `GET /api/chainlink-status` can show a **CRE simulation** next to its live off-chain checks.

**What it is:** the output of `cre workflow simulate` (Chainlink's local simulator) for the read-only `peg-rate-verification` workflow, once per target:

| Target | What it checks | Checks |
| --- | --- | --- |
| `sepolia-settings` | Base Sepolia vault (public RPC `https://sepolia.base.org`) | 26 |
| `simulation-settings` | Mainnet monitor, six chains (public RPCs in `cre/project.yaml`) | 39 |
| `sepolia-v2-settings` | Base Sepolia **v2** vault, only with `--with-v2` (the scheduled job passes it); published under the new `records` key, not in `targets` | 31 counted + 2 informational |

**What it is not:** a CRE DON run. Nothing is deployed, registered or activated, there is no DON consensus, `--broadcast` is never passed (nothing is written onchain, no wallet key is used) and `creDonRun` stays `false`. The published file and the API answer both say so in their own fields (`mode: "cre-workflow-simulate"`, `creDonRun: false`, `broadcast: false`, plus a notice), and the site and the publisher refuse any file that does not carry those labels.

## What `cre workflow simulate` needs in CI

From `cre workflow simulate --help`, `cre login --help` and the CRE docs (docs.chain.link/cre/reference/cli/authentication, checked 9 Dec 2026, CLI v1.42.0):

- **A signed-in CLI.** With no credentials it stops at once: `Authentication required: not logged in and no CRE_API_KEY set` (reproduced with an empty HOME). Simulation needs login but not deploy access (this is how it runs on a laptop today).
- **`cre login` needs a browser**, so it is not usable in CI. The documented headless path is the **`CRE_API_KEY`** environment variable (create it at https://app.chain.link, Org settings, API Keys). The docs also say *"API key authentication requires your account to have deploy access approval"*. VeriYield's `cre whoami` reads "Deploy Access: Not enabled", so **an API key may be refused for this account until Chainlink enables deploy access**. This could not be tested without a key. If the key is refused, the job fails with a clear error and publishes nothing; it never publishes a result it did not get.
- `--non-interactive --trigger-index 0` (no prompts; the workflow has one cron trigger).
- `bun` on PATH (the CLI compiles the TypeScript workflow with it) and `npm ci` in `cre/peg-rate-verification`.
- Public RPCs only (from `cre/project.yaml`); no RPC secret and no private key. The CLI prints "Using default private key for chain write simulation" (its built-in key for simulated writes); this workflow only reads, and with `--broadcast` never passed nothing is sent to any chain.
- Add `--engine-logs` to get the per-read log lines; the job uses it to report how many EVM reads each run made (CRE's limit is 15 per run).

## The one secret

Add a repository secret named **`CRE_API_KEY`** (Settings, Secrets and variables, Actions). Nothing else is needed.

- **Secret not set:** the workflow skips cleanly. It stays green, prints a `::warning::` annotation ("CRE simulation SKIPPED") and a job summary headed "CRE simulation SKIPPED", runs no CLI and publishes nothing. The site keeps showing its last published simulation (marked stale after 13 hours) or none.
- The secret is only referenced by the `simulate` job, which has `contents: read`. The `publish` job has `contents: write` and never sees it. Pull-request runs use no secret at all.

## Moving parts

- `.github/workflows/cre-simulate.yml`: every 6 hours (`23 */6 * * *`), manual `workflow_dispatch` (with a `publish` toggle), and an offline PR preflight. The CLI is pinned to v1.42.0 and its archive is checksum-verified.
- `cre/scripts/cre-sim-record.mjs`: runs `cre workflow simulate peg-rate-verification --target <t> --non-interactive --trigger-index 0 --engine-logs` per target and writes one record (`veriyield.cre-simulation/v1`). Retries only a CRE API HTTP 5xx. A target that cannot run is listed with its error and counted as not run; if none ran, nothing is written and the job fails. `--from-logs <dir>` builds a record from saved output with no CLI (used by tests and the PR preflight).
- `cre/scripts/cre-sim-publish.mjs`: validates the record, then adds one commit to the orphan branch **`cre-sim-data`** (only `latest.json` and a README). It never force-pushes (a rejected push is re-based onto the remote tip and retried) and refuses any branch name that does not start with `cre-sim`.
- `app/api/chainlink-status/_lib/simulation.js`: reads `https://raw.githubusercontent.com/KevinM222/veriyield/cre-sim-data/latest.json` (public repo, no token), validates it, caches it for 5 minutes with a 4 second timeout, and the route adds it as a new top-level key.

## What the API adds

`GET /api/chainlink-status` keeps every existing key. It adds one: `creSimulation`, `null` when nothing valid is published, otherwise

```json
{
  "label": "CRE simulation", "mode": "cre-workflow-simulate", "creDonRun": false, "broadcast": false,
  "notice": "Result of `cre workflow simulate` ... not a CRE DON run ...",
  "at": "2026-12-09T13:22:28.910Z", "ageSeconds": 540, "stale": false, "cliVersion": "v1.42.0",
  "runUrl": "https://github.com/KevinM222/veriyield/actions/runs/...",
  "severity": "warning", "passed": 64, "total": 65, "targetsRan": 2, "targetsTotal": 2,
  "targets": [ { "target": "sepolia-settings", "label": "Base Sepolia vault", "ran": true, "severity": "warning", "passed": 25, "total": 26, "reads": 3, "failedChecks": ["reporter-freshness"] }, "..." ]
}
```

## The v2 vault record (`records`)

With `--with-v2`, `cre-sim-record.mjs` also runs `cre workflow simulate ... --target sepolia-v2-settings` and writes that result under a **new top-level key `records`**, keyed by target name. The two v1 targets, `targets`, `passed`, `total` and `targetsRan`/`targetsTotal` stay exactly as before, so old consumers of `latest.json` see no change. The publisher writes the file as it is (one commit to `cre-sim-data`, never forced), so no publisher change was needed.

`GET /api/chainlink-status` returns it as `creSimulation.records`, `{}` when the published file has none:

```json
"creSimulation": {
  "...": "all existing keys unchanged",
  "records": {
    "sepolia-v2-settings": { "target": "sepolia-v2-settings", "label": "Base Sepolia v2 vault", "ran": true, "severity": "ok", "passed": 31, "total": 31, "reads": 1, "failedChecks": [], "informational": [ { "name": "v2-timelock-min-delay", "status": "fail" }, { "name": "v2-temp-signers", "status": "fail" } ] }
  }
}
```

The v2 target makes two Multicall3 reads: the checks read plus the Agent 2 keeper's separate read (its result is logged as a "keeper v2:" line and is not counted in the checks). Its two **informational** checks (60 s timelock delays, temporary signers on testnet) are listed under `informational` and are not counted in `passed`/`total`/`failedChecks`, the same rule the v2 monitor and the live status use. If the v2 target cannot run, its record says `ran: false` with an error and the v1 record is still written and published. A malformed `records` map in the published file is dropped by the site; it never makes the v1 record invalid.

## Run it by hand

```bash
# from the repo root, signed in with `cre login` (or CRE_API_KEY set)
cd cre/peg-rate-verification && npm ci && cd ../..
node cre/scripts/cre-sim-record.mjs --out /tmp/sim.json
node cre/scripts/cre-sim-publish.mjs --in /tmp/sim.json --dry-run   # validates, pushes nothing
```

Alerting is unaffected: this job sends nothing anywhere. See [cre-live-monitor.md](cre-live-monitor.md) for the separate no-login live monitor.
