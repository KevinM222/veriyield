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
| `manifestPath` | string | Path of the per-chain manifest, relative to `contracts/`. Every non-empty path is a committed file. The gitignored `deployments/base-sepolia.v1.json` snapshot is not listed. |
| `rpcUrls` | string array | Public RPC URLs for that EVM chain. Absent on the Solana placeholder. |
| `forkOnly` | bool | True when a required protocol is missing on that chain. |
| `note` | string | Short reason, including why a chain is fork-only. |
| `coverage` | object | Honest protocol coverage for the dashboard. See below. |

CRE reads `chainId`, `vault`, `guard`, `strategy`, `keeper`, `usdc`, and `manifestPath`. Extra keys on a per-chain file are ignored.

Launch order for a CRE adapter on any EVM chain: deploy the adapter with the workflow id, write the chain config from this manifest, then register on the public workflow registry owned by the Safe. A workflow update changes its id and needs the 72h timelock plus the guardian on that chain. Mainnet rows stay blocked while `vault` is empty. Before any mainnet deploy, run the mainnet readiness gate (`VERIYIELD_MAINNET_READY=1` and `VERIYIELD_MAINNET_APPROVED=1`, or `predeploy-check.mjs --mainnet-ready`). That gate fails when any mainnet row has an empty vault, a placeholder address, or no explicit approval. Testnet CI keeps the ordinary multichain gate, which reports empty vaults without treating them as a deploy approval. Solana has no CRE write path.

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
- `coverage`

## `coverage`

Every `index.json` chain row and every per-chain manifest carries:

```json
"coverage": {
  "mode": "live",
  "aave": true,
  "uniswap": true,
  "feeds": true,
  "yearn": true,
  "notes": "..."
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `mode` | `live`, `partial`, or `fork-only` | `live` means the protocols that stack needs are present. `partial` means some paths can run and some cannot. `fork-only` means a required protocol is missing, so the path is fork-only. |
| `aave` | bool | Aave v3 USDC pool and aUSDC have code. |
| `uniswap` | bool | Uniswap v3 `SwapRouter02` has code. |
| `feeds` | bool | Chainlink USDC/USD and ETH/USD have code. |
| `yearn` | bool | Yearn V3.1.1 factory has code. Testnet stacks do not use Yearn, so this is false on every testnet. |
| `notes` | string | Why a flag is false, or why `mode` is not `live`. |

Current values, checked 2026-12-30:

| Chain | mode | aave | uniswap | feeds | yearn | notes |
| --- | --- | --- | --- | --- | --- | --- |
| Ethereum, Base, Arbitrum, Avalanche | live | true | true | true | true | Protocols present. Vault not deployed yet. |
| Optimism, Polygon | partial | true | true | true | false | Yearn V3.1.1 is not on chain yet. The launch package deploys Yearn's published bytecode. Right after that Yearn deploy, set `coverage.yearn` to true. After the vault deploy, fill `vault` and `strategy`. |
| Base Sepolia, Arbitrum Sepolia, OP Sepolia | live | true | true | true | false | Testnet stack. Yearn is not used. |
| Ethereum Sepolia | partial | true | true | true | false | Aave USDC supply cap is full, so allocation reverts. |
| Avalanche Fuji | partial | true | false | true | false | No Uniswap, so trading is fork-only. |
| Polygon Amoy | fork-only | false | false | true | false | No Aave or Uniswap. |
| Solana | placeholder | false | false | false | false | PLACEHOLDER for the Solana bot. |

`contracts/test/DeploymentManifest.t.sol` fails if any index row or listed manifest is missing `coverage`, or if the index row disagrees with its manifest.

Base Sepolia keeps the existing live file shape so the current app keeps working. The index points at that path for the live v1 row.

## Base Sepolia rows

| version | status | abiVersion | manifest |
| --- | --- | --- | --- |
| v1 | deployed | legacy | `deployments/base-sepolia.json` |
| v2 | retired | v3 | `deployments/base-sepolia.v2.json` |

v2 is retired. The live dashboard file is still v1.

## Solana

The index may contain `type: "svm"` rows. This branch does not fill them. The Solana bot writes those entries.
