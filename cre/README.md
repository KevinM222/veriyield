# VeriYield CRE peg/rate verification (simulation only)

A [Chainlink Runtime Environment](https://docs.chain.link/cre) workflow that, on a cron trigger, reads:

- the official **Base USDC/USD Data Feed** (`0x7e860098F58bBFC8648a4311b374B1D669a2bc6B`, 8 decimals, 86400s heartbeat)
- the official **Aave V3 Base** USDC supply rate (`getReserveData` → `liquidityRate`, compounded with ray math)

It then builds a verification report: USDC peg deviation against a 0.98–1.02 band, feed freshness (heartbeat + 1 hour), and a sanity bound on the Aave supply APY (0–25%). This is **not** a vault earnings figure, and it does **not** change the dashboard “CRE Verified” preview label.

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

## Layout

- `project.yaml` — simulation target and public Base RPC
- `peg-rate-verification/main.ts` — CRE cron workflow (EVM reads + report)
- `peg-rate-verification/report.ts` — pure peg / APY / freshness checks
- `peg-rate-verification/config.simulation.json` — official Base feed and Aave V3 addresses
