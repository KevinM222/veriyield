# Deployment manifests

`contracts/deployments/index.json` lists every planned or deployed chain. CRE and the dashboard read this file. They do not need to know which bot wrote a row.

The live Base Sepolia dashboard file stays at `contracts/deployments/base-sepolia.json`. Scripts that rehearse a new stack write a candidate file and do not replace that live file.

## `index.json`

```json
{
  "schema": "veriyield.deployments.index.v1",
  "updated": "2026-12-30",
  "chains": []
}
```

Each `chains[]` entry:

| Field | Type | Meaning |
| --- | --- | --- |
| `chainId` | number or string | EVM chain id. Solana rows use a cluster name string until the Solana bot fills a numeric id. |
| `name` | string | Human name, for example `base-sepolia`. |
| `type` | `evm` or `svm` | `svm` rows are reserved for Solana. |
| `status` | `planned`, `deployed`, or `retired` | `planned` means no live vault yet. |
| `version` | string | Stack version, for example `v1`, `v2`, `v3`. |
| `abiVersion` | string | `legacy` for the older single-strategy build. `v3` for the current ABI set. |
| `vault` | address or empty | Vault address. Empty while planned. |
| `guard` | address or empty | `AllocatorGuard`. |
| `strategy` | address or empty | Aave strategy. |
| `keeper` | address or empty | Keeper, when one is enabled. |
| `deployBlock` | number or 0 | Block of the vault creation. 0 while planned. |
| `explorerBaseUrl` | string | Explorer origin, no trailing slash. |
| `usdc` | address | USDC used by that stack. |
| `manifestPath` | string | Path of the per-chain manifest, relative to `contracts/`. |
| `forkOnly` | bool | True when a required protocol is missing on that chain. |
| `note` | string | Short reason, including why a chain is fork-only. |

CRE reads `chainId`, `vault`, `guard`, `strategy`, `keeper`, `usdc`, and `manifestPath`. Extra keys on a per-chain file are ignored.

## Per-chain files

EVM files live under `contracts/deployments/`. A planned file records ChainConfig addresses and leaves vault addresses empty. A deployed file adds the stack addresses.

Required keys on an EVM manifest:

- `chainId`, `name`, `type`, `status`, `version`, `abiVersion`
- `usdc`, `aavePool`, `aUsdc`, `usdcUsdFeed`, `ethUsdFeed`
- `sequencerMode` (`REAL` or `NONE`), `sequencerFeed`
- `creForwarder`, `ccipChainSelector`
- `swapRouter02`, `weth`
- `vault`, `guard`, `strategy`, `keeper`
- `explorerBaseUrl`, `forkOnly`

Base Sepolia keeps the existing live file shape so the current app keeps working. The index points at that path for the live v1 row.

## Base Sepolia rows

| version | status | abiVersion | manifest |
| --- | --- | --- | --- |
| v1 | deployed | legacy | `deployments/base-sepolia.json` |
| v2 | retired | v3 | `deployments/base-sepolia.v2.json` |

v2 is retired. The live dashboard file is still v1.

## Solana

The index may contain `type: "svm"` rows. This branch does not fill them. The Solana bot writes those entries.
