# VeriYield CRE peg/rate verification (simulation only)

A [Chainlink Runtime Environment](https://docs.chain.link/cre) workflow that, on a cron trigger, reads:

- the official **Base USDC/USD Data Feed** (`0x7e860098F58bBFC8648a4311b374B1D669a2bc6B`, 8 decimals, 86400s heartbeat)
- the official **Aave V3 Base** USDC supply rate (`getReserveData` → `liquidityRate`, compounded with ray math)

It also reads the official **Base ETH/USD Data Feed** (`0x50015f8b17fb2C290Dde41fDc246ed0dcEE93a8b`, 8 decimals, 1200s heartbeat — the Standard Proxy listed on the Shared SVR row) and the **Base L2 sequencer uptime feed** (`0xBCF85224fc0756B9Fa45aA7892530B47e10b6433`; answer 0 = up, 1 = down).

It then builds a verification report with five named checks: USDC peg deviation against a 0.98–1.02 band, USDC feed freshness (heartbeat + 1 hour), a sanity bound on the Aave supply APY (0–25%), ETH/USD freshness and positivity (heartbeat + 1 hour), and the sequencer being up with a 1 hour grace period after `startedAt`. The result has per-check `checks[]` entries and a plain `summary` line such as `PASS: 5/5 checks passed`. This is **not** a vault earnings figure, and it does **not** change the dashboard “CRE Verified” preview label.

**Do not deploy this workflow to a DON. Do not broadcast transactions. This directory is for `cre workflow simulate` and unit tests only.**

Docs used (1 Dec 2026): [What is CRE](https://docs.chain.link/cre), [CLI installation](https://docs.chain.link/cre/getting-started/cli-installation), [Simulating workflows](https://docs.chain.link/cre/guides/operations/simulating-workflows), [Onchain read (TypeScript)](https://docs.chain.link/cre/guides/workflow/using-evm-client/onchain-read-ts), [Project configuration](https://docs.chain.link/cre/reference/project-configuration).

## Unit tests (no CRE account)

Pure report logic lives in `peg-rate-verification/report.ts` and does not need the CLI:

```bash
cd cre/peg-rate-verification
npm install
npm test
```

## Install the CRE CLI

Official install (macOS/Linux):

```bash
curl -sSL https://app.chain.link/cre/install.sh | bash
cre version
```

If the installer cannot reach GitHub, download `cre_linux_amd64.tar.gz` (or the matching OS/arch asset) from the [CRE CLI releases](https://github.com/smartcontractkit/cre-cli/releases), verify the SHA-256 in `checksums.txt`, and place the `cre` binary on your `PATH` (docs also use `$HOME/.cre`). This repo was developed against **v1.42.0**.

TypeScript simulation also expects [Bun](https://bun.sh) for workflow compilation.

## Simulate (requires a CRE login)

Official docs: `cre workflow simulate` requires a CRE account and a logged-in CLI. A private key is **not** required for this read-only workflow (no onchain writes; do not pass `--broadcast`).

1. Create an account at [app.chain.link/cre/discover](https://app.chain.link/cre/discover) if you do not have one.
2. Authenticate on this machine:

   ```bash
   cre login
   cre whoami
   ```

   For non-interactive use the CLI also accepts `CRE_API_KEY`. Do not commit that key or a `.env` with secrets. Do not set `CRE_ETH_PRIVATE_KEY` unless you are intentionally testing writes (this project does not).

3. Install workflow dependencies, then run the simulator from the **`cre/` project root** (the directory that contains `project.yaml`):

   ```bash
   cd cre/peg-rate-verification && npm install && cd ..
   cre workflow simulate peg-rate-verification \
     --target simulation-settings \
     --non-interactive \
     --trigger-index 0
   ```

   The public Base RPC in `project.yaml` is HTTP, so you may also need `--allow-insecure-rpc` if the CLI requires it for non-localhost HTTP RPCs.

The `simulation-settings` target uses `https://mainnet.base.org` (no API key). The cron schedule in `config.simulation.json` is every 15 minutes; during simulation the trigger fires once.

## Base Sepolia testnet vault check

A second target, `sepolia-settings`, runs read-only checks against the live Base Sepolia (84532) testnet vault using `peg-rate-verification/config.sepolia.json` and the public RPC `https://sepolia.base.org` (chain name `ethereum-testnet-sepolia-base-1`). The same workflow code runs both targets: a config with a `vault` block takes the Sepolia path, a config without one takes the original Base mainnet path.

```bash
cd cre
cre workflow simulate peg-rate-verification \
  --target sepolia-settings \
  --non-interactive \
  --trigger-index 0
```

Six checks, all read-only:

| Check | Severity if it fails |
| --- | --- |
| `sepolia-usdc-feed-positive`: Sepolia USDC/USD feed `0xd30e…5165` answers > 0 | critical |
| `sepolia-usdc-feed-freshness`: updated within heartbeat (86400s) + 1h | warning |
| `sepolia-usdc-peg`: price inside the 0.98–1.02 band | critical |
| `vault-asset`: vault `asset()` equals the expected Aave mock USDC | critical |
| `vault-totals-share-price`: `totalAssets()` and `totalSupply()` readable, share price (assets / shares) between 0.99 and 2 (an empty vault passes at 1.0) | critical |
| `vault-not-shutdown`: vault `isShutdown()` is false | critical |

There is no sequencer check on Sepolia because no sequencer feed exists there.

**Where the addresses come from.** The vault, strategy, hook, asset and aUSDC addresses in `config.sepolia.json` are taken from the Vault bot's report. The Vault bot's manifest is not committed yet, and this is **not** the same set as the simulation addresses in `contracts/deployments/base-sepolia.json` (that file is marked "simulation addresses, not a live broadcast"). Each address was confirmed to have contract code on `https://sepolia.base.org` before use. To point at a different vault, edit only the `vault` block in `config.sepolia.json`. The strategy, hook and aUSDC entries are listed for reference and are not read yet. The functions used (`asset`, `totalAssets`, `totalSupply`, `isShutdown`) all exist in `contracts/src/testnet/TestnetVault.sol` (`totalSupply` comes from the OpenZeppelin ERC20 base).

## Alert-style output

Every report (mainnet and Sepolia) carries per-check `severity` (what a failure of that check means: `critical` or `warning`) plus report-level `severity` (`ok`, `warning` or `critical` — the worst failed check), `failedChecks` (names), and `alert` (`null` when all pass, otherwise one line such as `[CRITICAL] 2 of 6 checks failed: ...`). The existing `ok`, `verdict`, `summary`, `checks[]`, `peg`, `rate`, `freshness`, `ethUsd` and `sequencer` fields are unchanged.

## Deploy access

See [docs/cre-deploy-access.md](../docs/cre-deploy-access.md) for how to check and request CRE deploy access, plus the remaining steps for Kevin when he is ready. Nothing here deploys until Kevin says so.

## Layout

- `project.yaml` — `simulation-settings` (Base mainnet) and `sepolia-settings` (Base Sepolia) targets with public RPCs
- `peg-rate-verification/main.ts` — CRE cron workflow (EVM reads + report)
- `peg-rate-verification/report.ts` — pure peg / APY / freshness / sequencer checks and the severity roll-up
- `peg-rate-verification/vaultReport.ts` — pure Sepolia vault checks
- `peg-rate-verification/config.sepolia.json` — Base Sepolia feed and vault addresses (from the Vault bot's report)
- `peg-rate-verification/config.simulation.json` — official Base feed (USDC/USD, ETH/USD, sequencer uptime) and Aave V3 addresses
