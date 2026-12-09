# Base Sepolia v2 deployment

Record of the v2 system deployed on Base Sepolia (chain id 84532). The live dashboard manifest is still `contracts/deployments/base-sepolia.json` and still points at v1. This deployment is the candidate file `contracts/deployments/base-sepolia.next.json` (`broadcast: true`). Nothing in that candidate is a mainnet address.

The v2 keeper is not set. `v1Keeper` in the candidate is the v1-only keeper. It is an allocator on the v1 guard and it is not a v2 keeper. Do not fill the v2 keeper field with a placeholder.

Checked against `https://sepolia.base.org`. Every contract below has code. The owner, proposer2, guardian, allocator, and deployer are EOAs, so their code size is 0.

## v2 contracts

| Field | Address | Code size |
| --- | --- | --- |
| vault | `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` | 8838 |
| strategy | `0xF601913951B09889067BaDC2ebD582ec9366db46` | 4475 |
| hook | `0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7` | 3534 |
| sequencer bypass | `0xB8fa33ab616c825AE7aeC069dD2A8b9d0df6bd88` | 479 |
| guardian module | `0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD` | 7532 |
| allocator guard | `0xad43fbe4e03a87db6f4e741eb7a89b0b8ece2aae` | 4657 |
| reporter | `0x0d0eed81ade020a29eb483d660d73162f5ba550f` | 2732 |
| role manager | `0x8D81219A877117A613F2Ce6aF68EF843cF1de325` | 5487 |
| timelock 48 | `0xf0039755b96FC96351C2C8e6637d0De0958fFeCa` | 6778 |
| timelock 72 | `0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2` | 6778 |
| migrator | `0xDe26205a831414cd11e2d94FE58daff629c1b848` | 3654 |
| USDC (asset) | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` | 3981 |
| USDC / USD feed | `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` | 9571 |
| Aave pool | `0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27` | 1853 |
| aUSDC | `0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC` | 1853 |

## Signers

These are temporary and testnet-only. Replacing them is `docs/REVOKE_TEMP_SIGNERS.md`.

| Field | Address | Code size |
| --- | --- | --- |
| owner (VeriYield Security) | `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2` | 0 |
| proposer2 (VeriYield Chainlink) | `0x76360B6e54132e35F009BA5C9467221093b33f75` | 0 |
| guardian | `0xb1d573Af3cD813530858E675a977DC9D29E51d89` | 0 |
| allocator | `0x269fF19bF193aF132cE31f906C94FeBb25383A4c` | 0 |
| deployer | `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5` | 0 |

`getMinDelay` on both v2 timelocks is 60. On each of them, the owner and proposer2 hold `PROPOSER_ROLE`, `EXECUTOR_ROLE`, and `CANCELLER_ROLE`. The deployer holds no role. The timelock itself holds `DEFAULT_ADMIN_ROLE`.

The guardian module's immutable `OWNER_SAFE` is the owner above. `guardian()` is the guardian above. `DEPLOYER()` is the deployer above. The strategy's `emergencyAdmin` is the guardian module. The vault's role mask for timelock 72 is 3207. The deployer's vault roles are 0. The strategy is not shut down. The migrator's `v1`, `v2`, and `asset` are the v1 vault, the v2 vault, and USDC.

## v1 contracts referenced by the candidate

| Field | Address | Code size |
| --- | --- | --- |
| v1 vault | `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2` | 8646 |
| v1 keeper | `0x50fbcf3d2BF63C923b8f710A82AA919714B06513` | 6165 |

The v1 keeper's `vault()` is the v1 vault and its `guard()` is the v1 allocator guard `0xc0ce57d45B5028fa982ddd9683069F5830b711E5`. `allocators(v1 keeper)` on that guard is true. That grant was executed by timelock 72 on December 5, 2026.

## Transactions

All five receipts have status 1. The sender of each is the deployer `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5`.

| Step | Hash | Block |
| --- | --- | --- |
| USDC approve | [`0xc5af5a637432d2ed4d14da3d6453911380b21a7ae3a237d4a3e90f136c7a6103`](https://sepolia.basescan.org/tx/0xc5af5a637432d2ed4d14da3d6453911380b21a7ae3a237d4a3e90f136c7a6103) | 68038753 |
| v1 deposit of 50 test USDC | [`0x8eb84391b47245c4553e99e8f85d0328a3a5a4a75faefc94f92bc22285eed0c1`](https://sepolia.basescan.org/tx/0x8eb84391b47245c4553e99e8f85d0328a3a5a4a75faefc94f92bc22285eed0c1) | 68038764 |
| Migrator deploy (`0xDe26205a831414cd11e2d94FE58daff629c1b848`) | [`0x5e332f98f4df1232f6a47973464f01f04e3f44db100fa0ad6d350528b94b6b70`](https://sepolia.basescan.org/tx/0x5e332f98f4df1232f6a47973464f01f04e3f44db100fa0ad6d350528b94b6b70) | 68038840 |
| Migrate 50 test USDC from v1 to v2 | [`0x696728ad69ad5b89fb28debe7a7fdf2e0eceee3b60118cdcb4fbc87dbce6a70f`](https://sepolia.basescan.org/tx/0x696728ad69ad5b89fb28debe7a7fdf2e0eceee3b60118cdcb4fbc87dbce6a70f) | 68038840 |
| v1 keeper execute on v1 timelock 72 | [`0xefcddd5171c363625090753cc785e57dcf1daed9fb93cf18553759a486cf2b05`](https://sepolia.basescan.org/tx/0xefcddd5171c363625090753cc785e57dcf1daed9fb93cf18553759a486cf2b05) | 68038106 |

The keeper execute calls v1 timelock 72 `0xebfa105406cf8856a2a7147Cf4e1F13350261c8e`. It is the transaction that enabled `0x50fbcf3d2BF63C923b8f710A82AA919714B06513` as an allocator on the v1 guard.
