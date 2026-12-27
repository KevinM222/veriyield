# Go-ahead commands (NOT YET RUN)

Nothing in this file has been broadcast. Do not start a section until Kevin says to. Run every command from `contracts/`. Do not set `VERIYIELD_ALLOW_MAINNET`. Every script reverts on chain 8453. No private key is written into the repo. A broadcasting script reads `VERIYIELD_TESTNET_PRIVATE_KEY` only, and never logs it. `PRIVATE_KEY` is not read.

v2 is a new system. It does not move shares or Aave funds off the vault at `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`. Holders redeem those shares on v1. The dashboard follows v1 until `deployments/base-sepolia.json` is replaced. `TestnetVault` has no holder index. Before a switch, the read-only remainder script prints `totalAssets`, `totalSupply`, `idle`, `debt`, the burn balance, and `otherShares` (supply minus the burn address).

```bash
forge script script/ReportV1Remainder.s.sol --tc ReportV1Remainder -vv
```

## Inputs

Keeper on the live vault:

| Variable | Value |
| --- | --- |
| `VERIYIELD_TESTNET_PRIVATE_KEY` | timelock proposer `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5` |
| `VERIYIELD_ENABLE_KEEPER` | `true` only for a broadcast |
| `VERIYIELD_KEEPER_PHASE` | `schedule`, then `execute` |
| `VERIYIELD_KEEPER` | address printed by the schedule step |

The keeper script reads vault, strategy, reporter, guard, and timelock 72 from `deployments/base-sepolia.json` unless `VERIYIELD_MANIFEST` points at another file.

v2 redeploy, all non-zero and different from each other and from the deployer:

| Variable | Who |
| --- | --- |
| `VERIYIELD_TESTNET_PRIVATE_KEY` | deployer. Not the owner. Must hold at least `VERIYIELD_SEED` faucet USDC (default `10000000`). |
| `VERIYIELD_OWNER` | proposer and executor on both timelocks |
| `VERIYIELD_GUARDIAN` | guardian EOA |
| `VERIYIELD_ALLOCATOR` | allocator EOA |
| `VERIYIELD_PROPOSER2` | second proposer and executor. Not an admin. |
| `VERIYIELD_SEED` | optional |

Switch and rollback also use:

| Variable | Who |
| --- | --- |
| `VERIYIELD_BROADCAST_ARTIFACT` | `broadcast/DeployTestnet.s.sol/84532/run-latest.json` |
| `VERIYIELD_V2_MANIFEST` | `deployments/base-sepolia.next.json` |
| `VERIYIELD_WRITE_MANIFEST` | `true` only to replace `deployments/base-sepolia.json` |
| `VERIYIELD_ROLLBACK` | `true` only for a rollback |

## Enable keeper on v1 (NOT YET RUN)

Dry-run. No flag and no `--broadcast`. Forks Sepolia, warps the 60-second delay, and does not write the manifest. A second `schedule` with `VERIYIELD_KEEPER` unset reverts if that grant is still pending, or if the guard already has a keeper bound to this vault. Set `VERIYIELD_KEEPER` to the address the first run printed instead of deploying another keeper.

```bash
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper -vv
```

Broadcast the schedule. `--broadcast` without `VERIYIELD_ENABLE_KEEPER=true` reverts.

```bash
export VERIYIELD_ENABLE_KEEPER=true
export VERIYIELD_KEEPER_PHASE=schedule
unset VERIYIELD_MANIFEST
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper \
  --rpc-url https://sepolia.base.org --broadcast
```

Copy `keeper` and wait until `readyAt` (60 seconds). Early execute reverts `DelayPending` and sends nothing.

```bash
export VERIYIELD_KEEPER=0x...
export VERIYIELD_KEEPER_PHASE=execute
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper \
  --rpc-url https://sepolia.base.org --broadcast
```

Read-only check:

```bash
forge script script/VerifyKeeperAndV2.s.sol --tc VerifyKeeperAndV2 -vv
./script/verify-keeper-v2.sh
```

Record the keeper on a candidate file. This does not replace the live manifest.

```bash
unset VERIYIELD_BROADCAST_ARTIFACT
unset VERIYIELD_WRITE_MANIFEST
forge script script/WriteSepoliaManifest.s.sol --tc WriteSepoliaManifest -vv
```

## v2 redeploy (NOT YET RUN)

Dry-run. Does not write the manifest.

```bash
forge script script/DeployTestnet.s.sol --tc DeployTestnet -vv
```

Broadcast. Do not set `VERIYIELD_WRITE_MANIFEST`. Foundry writes the artifact. The live manifest stays.

```bash
forge script script/DeployTestnet.s.sol --tc DeployTestnet \
  --rpc-url https://sepolia.base.org --broadcast
```

Build the candidate and read the diff. `manifest diff` prints every key. `live manifest not replaced` means the live file was not written. Replacing the live file also requires a successful receipt for every transaction in the artifact, and code on Base Sepolia at every contract address that file would name. A dry-run artifact cannot point the dashboard at an address with no code.

```bash
export VERIYIELD_BROADCAST_ARTIFACT=broadcast/DeployTestnet.s.sol/84532/run-latest.json
unset VERIYIELD_WRITE_MANIFEST
unset VERIYIELD_KEEPER
forge script script/WriteSepoliaManifest.s.sol --tc WriteSepoliaManifest -vv
```

Check the candidate. It must not be the live path.

```bash
export VERIYIELD_V2_MANIFEST=deployments/base-sepolia.next.json
forge script script/VerifyKeeperAndV2.s.sol --tc VerifyKeeperAndV2 -vv
./script/verify-keeper-v2.sh
```

A keeper for v2 is granted only after the manifest points at v2, in the next section. A keeper granted on v1 does not move the v2 vault.

## Migrate v1 shares into v2 (NOT YET RUN)

The holder signs this. v1 (`0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`) is ERC20, not EIP-2612, so there is no permit. The migrator is constructed with that v1 vault, the v2 vault, and their shared asset. Those three addresses are immutables. `migrate` and `quote` do not take vault addresses, so a caller cannot point this contract at fake vaults and pull tokens that were sent to it. The script approves the migrator for the signer's shares, then redeems them and deposits the USDC that came back into the pinned v2 for that same signer. `type(uint256).max` shares means the full balance. The migrator has no owner and no sweep. It reverts before the redeem when v2 `maxDeposit` is short (cap, pause, or a stale feed). Deployment is allowed only on chain 84532 and chain 31337. A gift of USDC or shares already on the migrator does not block the next call and stays there. The call reverts if it would leave the migrator holding more than it held at the start.

Dry-run. No flag and no `--broadcast`. Forks Sepolia, deploys a simulated v2, migrates a fresh 1,000 USDC position, and does not write the live manifest. A private key is not read.

```bash
forge script script/MigrateV1ToV2.s.sol --tc MigrateV1ToV2 -vv
```

Broadcast only after the candidate manifest exists and both addresses are the ones in the files. `VERIYIELD_V1_VAULT` must be the vault in `deployments/base-sepolia.json`. `VERIYIELD_V2_VAULT` must be the vault in `VERIYIELD_V2_MANIFEST` (default `deployments/base-sepolia.next.json`). Any other address reverts. `--broadcast` without `VERIYIELD_MIGRATE=true` reverts. The key is `VERIYIELD_TESTNET_PRIVATE_KEY` and is never logged. `PRIVATE_KEY` is not read.

Unset `VERIYIELD_MIGRATOR` to deploy a new migrator pinned to `VERIYIELD_V1_VAULT` and `VERIYIELD_V2_VAULT`. Set it only to a migrator deployed from this contract with those same vaults. Before the approval, the script reads the immutables and reverts unless v1 is `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`, v2 is `VERIYIELD_V2_VAULT`, and the asset is that vault's asset. It also reverts unless the runtime code hash matches this build deployed with those immutables. Unset `VERIYIELD_MIGRATE_SHARES` to move the full balance. Unset `VERIYIELD_MIN_SHARES_OUT` to require 99% of the quoted v2 shares, which must be at least 1. `VERIYIELD_MAX_LOSS_BPS` defaults to 10 and cannot be above 100. That covers an Aave 1-wei shortfall on a normal balance.

```bash
export VERIYIELD_MIGRATE=true
export VERIYIELD_V1_VAULT=0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2
export VERIYIELD_V2_VAULT=0x...
export VERIYIELD_V2_MANIFEST=deployments/base-sepolia.next.json
unset VERIYIELD_MIGRATOR
unset VERIYIELD_MIGRATE_SHARES
unset VERIYIELD_MIN_SHARES_OUT
forge script script/MigrateV1ToV2.s.sol --tc MigrateV1ToV2 \
  --rpc-url https://sepolia.base.org --broadcast
```

A second holder uses the logged migrator address and their own key:

```bash
export VERIYIELD_MIGRATOR=0x...
forge script script/MigrateV1ToV2.s.sol --tc MigrateV1ToV2 \
  --rpc-url https://sepolia.base.org --broadcast
```

## Switch manifest (NOT YET RUN)

Run the v1 remainder script first and keep the numbers. Save the live file, then replace it. The writer prints the full old-to-new diff before the write. Set the flag only after that diff is the change you want. This is the step that points the dashboard at v2.

```bash
forge script script/ReportV1Remainder.s.sol --tc ReportV1Remainder -vv
cp deployments/base-sepolia.json deployments/base-sepolia.v1.json
export VERIYIELD_BROADCAST_ARTIFACT=broadcast/DeployTestnet.s.sol/84532/run-latest.json
export VERIYIELD_WRITE_MANIFEST=true
forge script script/WriteSepoliaManifest.s.sol --tc WriteSepoliaManifest -vv
```

Grant the v2 keeper against the file that is now live. Unset `VERIYIELD_KEEPER` so this deploys a new keeper. If a grant for that vault is already pending, or a keeper is already an allocator, the script reverts until `VERIYIELD_KEEPER` is set to that address.

```bash
unset VERIYIELD_KEEPER
unset VERIYIELD_MANIFEST
export VERIYIELD_ENABLE_KEEPER=true
export VERIYIELD_KEEPER_PHASE=schedule
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper \
  --rpc-url https://sepolia.base.org --broadcast
```

Wait until `readyAt`, then:

```bash
export VERIYIELD_KEEPER=0x...
export VERIYIELD_KEEPER_PHASE=execute
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper \
  --rpc-url https://sepolia.base.org --broadcast
```

## Rollback (NOT YET RUN)

Two parts. Restoring the manifest does not move funds and does not clear the keeper. Clearing the keeper does not restore the manifest.

Point the manifest back at the v1 copy. The script prints the diff of the current live file against `deployments/base-sepolia.v1.json` and does not write unless both flags are set. The snapshot vault must be `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2` and `"broadcast"` must be true. Any other snapshot reverts and leaves the live file in place.

```bash
forge script script/RestoreSepoliaV1.s.sol --tc RestoreSepoliaV1 -vv
export VERIYIELD_ROLLBACK=true
export VERIYIELD_WRITE_MANIFEST=true
forge script script/RestoreSepoliaV1.s.sol --tc RestoreSepoliaV1 -vv
```

Remove the keeper on the vault it was granted on. If the keeper is on v2, set `VERIYIELD_MANIFEST` to the v2 file before restoring the live manifest, or leave the live file on v2 until this revoke is done. `revoke` on a broadcast also requires `VERIYIELD_ENABLE_KEEPER=true` and `VERIYIELD_ROLLBACK=true`.

```bash
export VERIYIELD_KEEPER=0x...
export VERIYIELD_ENABLE_KEEPER=true
export VERIYIELD_ROLLBACK=true
export VERIYIELD_KEEPER_PHASE=revoke
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper \
  --rpc-url https://sepolia.base.org --broadcast
```

Wait until `readyAt`, then:

```bash
export VERIYIELD_KEEPER_PHASE=revoke-execute
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper \
  --rpc-url https://sepolia.base.org --broadcast
```

That calls `setAllocator(keeper, false)` through timelock 72. It does not touch USDC.

## CRE keeper adapter (NOT YET RUN)

Dry-run only. Forks Base Sepolia, deploys `VeriYieldCreKeeperAdapter` bound to the live v1 keeper `0x50fbcf3d2BF63C923b8f710A82AA919714B06513`, and allow-lists only the production forwarder. `--broadcast` reverts. No key is read. The manifest is not read or written. The workflow is not registered. That waits for Kevin. The encoding is in [../docs/CRE_KEEPER_ADAPTER.md](../docs/CRE_KEEPER_ADAPTER.md).

Before any later grant of trader or allocator, that contract's `isForwarder` for the simulation forwarder returns an exact false inside the 50,000 gas probe. The live v1 guard still grants with one-key `setAllocator`. A freshly deployed guard needs `proposeAllocator` and `confirmAllocator` to add, and one key to remove. A Safe guardian arms receiver or adapter loosenings by calling that contract's `confirm*` functions directly. `GuardianModule.confirmOperation` does not arm them. The mainnet profile sets `requiresLooseningConfirm()` true. This testnet profile leaves it false.

The adapter constructor rejects the script's placeholder tuple. The go-ahead dry-run sets a test-only `CRE_KEEPER_WORKFLOW_ID` / `NAME` / `OWNER`. A later real deploy uses the tuple `cre workflow deploy` prints.

```bash
forge script script/DeployCreKeeperAdapter.s.sol --tc DeployCreKeeperAdapter -vv
```

## VaultLens (NOT YET RUN)

Read-only. Deploys `PpsCheckpoint` and `VaultLens`. Does not write the manifest and does not read a private key. Chain 8453 reverts. `--broadcast` alone does not send: `VERIYIELD_DEPLOY_LENS` must be true, and the only key read is `VERIYIELD_TESTNET_PRIVATE_KEY`, which is never logged. Do not broadcast this until Kevin says to.

```bash
forge script script/DeployVaultLens.s.sol --tc DeployVaultLens -vv
```

Do not point any of these commands at chain 8453.
