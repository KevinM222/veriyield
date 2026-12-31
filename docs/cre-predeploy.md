# CRE pre-deploy check

`npm run predeploy` (in `cre/peg-rate-verification`) answers one question: is the CRE monitor in a state worth asking Kevin to deploy? It never deploys, never runs `cre account access`, never passes `--broadcast`, and touches no secrets. A pass only means "ready for Kevin's go / no-go".

```bash
cd cre/peg-rate-verification
npm ci
npm run predeploy             # all gates; needs network and `cre login`; about 25s
npm run predeploy -- --offline   # static gates only; no network, no login (CI runs this)
npm run predeploy -- --skip-sims # everything except the two simulations
```

## Gates

| Group | Gate | Fails when |
| --- | --- | --- |
| static | `secrets-scan` | any tracked file under `cre/` has a private-key-shaped 64-hex value, a PEM key, a key assigned a value (`CRE_API_KEY=...`), a token-shaped string, a Slack/Discord webhook URL, or a real `.env` / `secrets.yaml` / `.pem` file (`.env.example` is fine) |
| static | `no-deploy-commands` | `package.json` or any CI workflow contains `cre workflow deploy/activate/delete`, `cre account access`, `cre account link-key`, `cre secrets create` or `--broadcast` |
| static | `workflow-yaml-do-not-deploy` | a target other than `sepolia-settings` lacks its "Do not deploy" note, or `sepolia-settings` (the one deploy candidate) still says "Do not deploy", lacks its "Deploy candidate" marker, has a `-sim` name, is not on the private registry, has a secrets file, or does not use `config.sepolia.json`. This gate is static: it does not allow a deploy by itself |
| static | `alerting-off` | alerting is enabled or carries a relay URL in a committed config (monitor, sepolia and solana) |
| static | `addresses-match-manifest` | any of 14 config addresses (vault, strategy, hook, aUSDC, feed, guardian, guardian module, allocator, allocator guard, reporter, role manager, both timelocks) differs from `contracts/deployments/base-sepolia.json`, or the manifest is not chain 84532 |
| static | `config-sanity` | a feed source is not a docs.chain.link page, the Aave source is not the Aave address book, a cron is not six fields, or the chain count exceeds CRE's 15 reads |
| static | `solana-config` | `config.solana.json` has a source that is not a docs.chain.link RDD reference, a stablecoin-kind feed (no official USDC/USD on Solana), more than 10 accounts in one read, a bad cron, or `project.yaml` lacks the `solana-settings` RPCs |
| static | `sepolia-allocator-pin` | `config.sepolia.json` `allocatorExpected` differs from `testnet-allocator-limits.json`, the live v1 testnet pin (10000/0, capAbs 40000). This is not compared with the BaseConstants mainnet defaults |
| static | `sepolia-v2-allocator-pin` | the v2 config pin differs from `testnet-allocator-limits.v2.json`, the live v2 testnet pin (8000/2000, capAbs 40000) |
| static | `mainnet-defaults` | writer `targetDebtBps` or `idleBufferBps` differs from `BaseConstants.AAVE_CAP_BPS` / `MIN_IDLE_BPS`, or those Solidity constants cannot be read |
| static | `writer-simulation-only` | the writer workflow loses its "Do not deploy" note or private registry, a cron is not six fields, an adapter is not the placeholder, or vault/strategy/guard drift from `config.sepolia-v2.json`. A pass does not approve a deploy: before any deploy the writer must be repointed at the fresh v2 stack |
| static | `live-monitor-workflow` | `.github/workflows/cre-live-monitor.yml` loses `contents: read`, gains a write permission other than job-level `issues`, uses `pull_request_target`, references a secret other than `GITHUB_TOKEN`, has an unpinned action, no timeout / concurrency / cron / `workflow_dispatch` / fork guard, or calls the `cre` CLI (see [cre-live-monitor.md](cre-live-monitor.md)) |
| build | `typecheck (tsc)` | `npx tsc --noEmit -p .` reports errors |
| build | `unit tests (vitest)` | any vitest test fails |
| build | `handler tests (bun)` | `bun test ./handler_spec.ts` fails (the real handler on the CRE SDK test runtime) |
| sources | `addresses vs official docs` | any feed, sequencer or Aave address no longer matches Chainlink's reference data directory, the L2 sequencer page or the Aave address book (`npm run verify:sources`) |
| cre | `cre whoami` | the CLI is missing or not signed in (it also prints the Deploy Access state; "Not enabled" is expected and does not fail) |
| sims | `simulation-settings`, `sepolia-settings` | a real simulation does not return a clean pass with the expected check count (39 and 26) and alert delivery `disabled` |
| sims | `solana live read (no CRE sim)` | `npm run solana:live -- --json` is not a clean 5/5 pass. CRE cannot simulate a Solana workflow without a funded `CRE_SOLANA_PRIVATE_KEY`, which this repo forbids, so the same pure code is run against live public RPCs instead (see [chainlink-solana-feeds.md](chainlink-solana-feeds.md)) |

The script ends with `ALL 16 GATES PASSED.` (8 when `--offline`) or `NOT READY: ... gate(s) failed: <names>` and exits 1. CI runs the offline gates on every PR that touches `cre/`.

## What this does not decide

Passing does not mean deploying is a good idea. Still Kevin's decisions (see [cre-deploy-access.md](cre-deploy-access.md)): whether to request Deploy Access, which registry, who runs the alert relay, and the go/no-go. For a plain-English picture of the current state, run `npm run monitor:report`.

## Go-live (deploy readiness)

`npm run cre:ready` and `npm run cre:deploy` (same folder) are the only path to a deploy, and a deploy stays blocked until `VERIYIELD_CRE_DEPLOY_OK=sepolia-settings` is set on purpose. See [cre-go-live.md](cre-go-live.md).
