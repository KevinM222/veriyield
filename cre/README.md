# VeriYield CRE monitor (simulation only)

A [Chainlink Runtime Environment](https://docs.chain.link/cre) workflow that, on a cron trigger, runs read-only health checks and returns a structured report with per-check severity, an alert line and a markdown table.

**Do not deploy this workflow to a DON. Do not broadcast transactions. This directory is for `cre workflow simulate` and unit tests only.** See [docs/cre-deploy-access.md](../docs/cre-deploy-access.md); nothing deploys until Kevin says so.

One workflow (`peg-rate-verification/`), two targets:

| Target | Config | What it checks |
| --- | --- | --- |
| `simulation-settings` | `config.simulation.json` (`monitor` profile) | 37 checks on six mainnets: Chainlink USDC/USD, ETH/USD and native-token feeds; L2 sequencer uptime on Base, Arbitrum and OP Mainnet; Aave V3 USDC supply APY |
| `sepolia-settings` | `config.sepolia.json` (`sepolia` profile) | 6 checks on the live Base Sepolia testnet vault and its USDC/USD feed |

Every address and its source is listed in [docs/cre-feeds.md](../docs/cre-feeds.md).

## Mainnet monitor: checks per chain

| Chain (CRE chain name) | Feeds (price + freshness check each) | Sequencer | Aave V3 USDC APY | Checks |
| --- | --- | --- | --- | --- |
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

All six chains are on the tenant's supported list (`cre workflow supported-chains`) and use public RPCs in `project.yaml` (no API keys).

### Robustness

- **One EVM read per chain.** CRE allows 15 EVM reads per execution (`cre workflow limits export` → `ChainRead.CallLimit: 15`). Each chain's 5–8 reads are batched into one Multicall3 `aggregate3` call, so the monitor uses 6 reads.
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

The addresses in `config.sepolia.json` are copied from `contracts/deployments/base-sepolia.json`, the Vault bot's committed live manifest (PR #40). `config.test.ts` fails if they drift apart, so when the vault is redeployed, update the manifest and copy the new addresses. The functions read (`asset`, `totalAssets`, `totalSupply`, `isShutdown`) all exist in `contracts/src/testnet/TestnetVault.sol` (`totalSupply` comes from the OpenZeppelin ERC20 base). There is no sequencer check on Sepolia because no sequencer feed exists there. Each vault read is isolated too: a failed read fails its own check with the error.

## Report format

The workflow returns a JSON string:

- `ok`, `verdict` (`pass`/`fail`), `summary` (e.g. `PASS: 37/37 checks passed`)
- `severity` (`ok`, `warning`, `critical`: the worst failed check), `failedChecks` (names), `alert` (`null`, or one line such as `[CRITICAL] 2 of 37 checks failed: ...`, critical failures first, details for up to five)
- `checks[]`: `{ name, status, severity, detail }` per check
- `markdown`: a headline plus a table with one row per check
- Mainnet only: `chains[]` (per-chain `passed`/`total`/`severity`), plus the legacy `peg`, `rate`, `freshness`, `ethUsd` and `sequencer` objects for the primary chain (Base), kept so older consumers keep working
- Sepolia only: `feed` and `vault` detail objects

Log output: the Sepolia run logs every check. The mainnet run logs one line per chain, the summary, any failed checks and the alert; the full table is in `checks`/`markdown`.

## Unit tests (no CRE account)

```bash
cd cre/peg-rate-verification
npm ci          # or: bun install
npx tsc --noEmit -p .
npm test        # vitest: report, monitor, vault, config tests
npm run verify:sources   # optional, needs network: re-checks every address against its source
```

CI runs the typecheck and tests on pull requests that touch `cre/` (`.github/workflows/cre-tests.yml`).

## Simulate (requires a CRE login)

```bash
cre login      # browser sign-in on the machine running the CLI, or set CRE_API_KEY
cre whoami
cd cre
cre workflow simulate peg-rate-verification --target simulation-settings --non-interactive --trigger-index 0
cre workflow simulate peg-rate-verification --target sepolia-settings   --non-interactive --trigger-index 0
```

No private key is needed; never pass `--broadcast`. To try a failure locally, copy a config to `/tmp`, break an address or band, and add `--config /tmp/your-copy.json`. Do not commit it.

Install the CLI with `curl -sSL https://app.chain.link/cre/install.sh | bash` (developed against v1.42.0). TypeScript compilation also needs [Bun](https://bun.sh).

## Layout

- `project.yaml`: `simulation-settings` (six mainnet RPCs) and `sepolia-settings` (Base Sepolia RPC)
- `scripts/verify-sources.mjs`: re-verifies config addresses against Chainlink and Aave sources
- `peg-rate-verification/main.ts`: CRE cron workflow (reads + logging)
- `peg-rate-verification/config.ts`: zod config schema for both profiles
- `peg-rate-verification/multicall.ts`: Multicall3 encode/decode and fail-closed decoders
- `peg-rate-verification/monitor.ts`: per-chain checks and the mainnet report
- `peg-rate-verification/report.ts`: shared checks (peg, freshness, APY, sequencer), severity roll-up, markdown
- `peg-rate-verification/vaultReport.ts`: Sepolia vault checks
- `peg-rate-verification/config.simulation.json`, `config.sepolia.json`: target configs
