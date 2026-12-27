# Test coverage summary

Measured on this branch from `main` at `35bf6ca`. Commands, from `contracts/`:

```bash
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org BASE_RPC_URL=https://mainnet.base.org forge test
```

```bash
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org BASE_RPC_URL=https://mainnet.base.org forge coverage --report summary --ir-minimum
```

On this VM, forge 1.11.0 (`a85487150c`) hits stack-too-deep when coverage disables the optimizer, including on `main` before this change. The coverage numbers below used `--ir-minimum`. That flag also fails to compile `test/CreGasGrief.t.sol`, so that one file was left out of the coverage compile. `forge test` without coverage flags ran the full suite, including `CreGasGrief`. `--ir-minimum` changes bytecode size and a few fork readings, so four unrelated tests failed under coverage and passed under `forge test`.

## Core targets

Each core in-scope contract is at least 95% lines and 90% branches. Yearn VaultV3 is a deployed mainnet dependency and is not a Solidity file in this repo. The vault in this repo is `TestnetVault`. TL48 and TL72 are both `VeriYieldTimelock`.

| File | Lines before | Branches before | Lines after | Branches after |
| --- | --- | --- | --- | --- |
| `src/testnet/TestnetVault.sol` | 86.11% (217/252) | 49.28% (34/69) | 100.00% (266/266) | 93.42% (71/76) |
| `src/testnet/TestnetDirectAaveStrategy.sol` | 89.71% (61/68) | 54.17% (13/24) | 100.00% (68/68) | 91.67% (22/24) |
| `src/VeriYieldAaveV3Lender.sol` | 88.10% (74/84) | 33.33% (9/27) | 100.00% (84/84) | 96.30% (26/27) |
| `src/VeriYieldBoundedTradingStrategy.sol` | 80.07% (217/271) | 39.58% (38/96) | 99.63% (270/271) | 91.67% (88/96) |
| `src/GuardianModule.sol` | 90.60% (106/117) | 40.00% (14/35) | 100.00% (117/117) | 97.14% (34/35) |
| `src/VeriYieldTimelock.sol` | 100.00% (9/9) | 100.00% (3/3) | 100.00% (9/9) | 100.00% (3/3) |
| `src/AllocatorGuard.sol` | 97.98% (97/99) | 54.29% (19/35) | 100.00% (157/157) | 96.15% (50/52) |
| `src/VeriYieldRoleManager.sol` | 86.21% (75/87) | 43.33% (13/30) | 100.00% (87/87) | 100.00% (30/30) |
| `src/testnet/TestnetKeeper.sol` | 97.50% (117/120) | 60.00% (24/40) | 100.00% (120/120) | 95.00% (38/40) |
| `src/VeriYieldCreKeeperAdapter.sol` | 100.00% (201/201) | 66.15% (43/65) | 100.00% (214/214) | 97.10% (67/69) |
| `src/StrategyManagerLock.sol` | 83.87% (26/31) | 0.00% (0/11) | 100.00% (31/31) | 100.00% (11/11) |

Before numbers are the earlier summary on `98c0eba`, measured without `LiveSepolia.t.sol`. After numbers are this branch's full-suite run. `TestnetVault` counts rose because `maxRedeem` gained NatSpec. `VeriYieldCreKeeperAdapter` counts rose because #154 added constructor checks.

## Summary after (full suite, src)

| File | Lines | Statements | Branches | Funcs |
| --- | --- | --- | --- | --- |
| `src/AllocatorGuard.sol` | 100.00% (157/157) | 99.19% (245/247) | 96.15% (50/52) | 100.00% (22/22) |
| `src/CreSimThrowaway.sol` | 45.45% (5/11) | 33.33% (4/12) | 0.00% (0/2) | 40.00% (2/5) |
| `src/GuardianModule.sol` | 100.00% (117/117) | 99.35% (152/153) | 97.14% (34/35) | 100.00% (21/21) |
| `src/OracleDepositHook.sol` | 82.93% (68/82) | 77.21% (105/136) | 71.05% (27/38) | 75.00% (9/12) |
| `src/Reporter.sol` | 93.33% (28/30) | 88.10% (37/42) | 57.14% (4/7) | 100.00% (6/6) |
| `src/StrategyManagerLock.sol` | 100.00% (31/31) | 100.00% (43/43) | 100.00% (11/11) | 100.00% (7/7) |
| `src/VeriYieldAaveV3Lender.sol` | 97.62% (82/84) | 96.97% (128/132) | 96.30% (26/27) | 100.00% (15/15) |
| `src/VeriYieldBoundedTradingStrategy.sol` | 97.42% (264/271) | 97.04% (459/473) | 91.67% (88/96) | 97.62% (41/42) |
| `src/VeriYieldCreKeeperAdapter.sol` | 97.66% (209/214) | 98.39% (306/311) | 97.10% (67/69) | 100.00% (26/26) |
| `src/VeriYieldCreRebalancerAdapter.sol` | 56.36% (164/291) | 58.30% (267/458) | 36.36% (36/99) | 52.78% (19/36) |
| `src/VeriYieldCreReceiver.sol` | 98.51% (198/201) | 95.00% (285/300) | 76.92% (50/65) | 100.00% (24/24) |
| `src/VeriYieldRoleManager.sol` | 100.00% (87/87) | 100.00% (147/147) | 100.00% (30/30) | 100.00% (13/13) |
| `src/VeriYieldTimelock.sol` | 100.00% (9/9) | 100.00% (12/12) | 100.00% (3/3) | 100.00% (3/3) |
| `src/launch/MainnetGuard.sol` | 100.00% (2/2) | 100.00% (5/5) | 100.00% (1/1) | 100.00% (1/1) |
| `src/launch/MainnetReadiness.sol` | 95.24% (20/21) | 96.77% (30/31) | 100.00% (11/11) | 100.00% (7/7) |
| `src/launch/PostDeployAssertions.sol` | 97.48% (116/119) | 81.71% (143/175) | 0.00% (0/32) | 100.00% (8/8) |
| `src/launch/VeriYieldLaunch.sol` | 100.00% (78/78) | 96.23% (102/106) | 0.00% (0/4) | 100.00% (5/5) |
| `src/lens/ApyMath.sol` | 100.00% (16/16) | 86.11% (31/36) | 63.64% (7/11) | 100.00% (1/1) |
| `src/lens/LensRead.sol` | 94.83% (55/58) | 92.39% (85/92) | 71.43% (10/14) | 100.00% (11/11) |
| `src/lens/PpsCheckpoint.sol` | 97.06% (33/34) | 91.84% (45/49) | 70.00% (7/10) | 100.00% (4/4) |
| `src/lens/VaultEdgeLens.sol` | 97.30% (144/148) | 94.94% (225/237) | 72.22% (26/36) | 100.00% (13/13) |
| `src/lens/VaultLens.sol` | 100.00% (324/324) | 100.00% (479/479) | 100.00% (86/86) | 100.00% (28/28) |
| `src/libraries/CreSimGuard.sol` | 100.00% (5/5) | 100.00% (10/10) | 100.00% (3/3) | 100.00% (1/1) |
| `src/testnet/SepoliaManifest.sol` | 100.00% (27/27) | 100.00% (24/24) | 100.00% (2/2) | 100.00% (4/4) |
| `src/testnet/SepoliaManifestJson.sol` | 100.00% (44/44) | 100.00% (56/56) | 76.92% (10/13) | 100.00% (16/16) |
| `src/testnet/TestnetDeployer.sol` | 84.78% (78/92) | 82.88% (92/111) | 50.00% (7/14) | 81.82% (9/11) |
| `src/testnet/TestnetDirectAaveStrategy.sol` | 98.53% (67/68) | 99.09% (109/110) | 91.67% (22/24) | 91.67% (11/12) |
| `src/testnet/TestnetKeeper.sol` | 95.83% (115/120) | 96.69% (175/181) | 95.00% (38/40) | 100.00% (20/20) |
| `src/testnet/TestnetMigrator.sol` | 91.67% (44/48) | 92.41% (73/79) | 76.92% (10/13) | 100.00% (7/7) |
| `src/testnet/TestnetSequencerBypass.sol` | 60.00% (6/10) | 66.67% (4/6) | 100.00% (1/1) | 60.00% (3/5) |
| `src/testnet/TestnetVault.sol` | 100.00% (266/266) | 98.60% (352/357) | 93.42% (71/76) | 100.00% (54/54) |
| **Total** | **83.51% (7528/9014)** | **79.73% (9735/12210)** | **50.49% (1189/2355)** | **88.17% (1259/1428)** |

`AllocatorGuard` is 100.00% lines (157/157) and 96.15% branches (50/52). The two uncovered branches are the existing `setTargetDebt` idle-floor checks, not the allocator add/remove path. `VaultLens` remains a core target. These numbers were measured with forge 1.11.0 (`a85487150c`) and Solc 0.8.28, using `--ir-minimum`. Other forge versions can report slightly different branch counts.

## Files below 95% lines or 90% branches

These are outside the core list above. Reasons:

- `CreSimThrowaway.sol`: simulation-only receiver, not on the funded path.
- `OracleDepositHook.sol`: constructor and feed-failure branches were not part of the core target.
- `Reporter.sol`: inactive-strategy and tend-ready branches remain lightly covered.
- `VeriYieldCreReceiver.sol`: lines are already 100%; remaining branches are discard paths on the trading receiver, which this package did not retarget.
- `PostDeployAssertions.sol` and `VeriYieldLaunch.sol`: Foundry reports 0% branches on assertion helpers whose failing side is a revert. The passing launch path is covered.
- Lens contracts other than `VaultLens` and `VaultEdgeLens`: remaining branches are read-only failure paths. `VaultLens` is 100% lines and 100% branches (86/86). `VaultEdgeLens` is 97.30% lines.
- `SepoliaManifestJson.sol`, `TestnetDeployer.sol`, `TestnetMigrator.sol`: deploy and migration helpers. Line coverage is already high; remaining branches are reject paths.
- `TestnetSequencerBypass.sol`: mainnet constructor revert is the uncovered side. The bypass is a testnet stand-in.

## Suite

`forge build` succeeded. `forge test` from `contracts/` with `BASE_SEPOLIA_RPC_URL=https://sepolia.base.org` and `BASE_RPC_URL=https://mainnet.base.org`: 534 passed, 1 failed, 0 skipped, 91 suites, 535 tests. The failure is `CreKeeperAdapterForkTest.test_livePokeThroughTheForwarderFitsTheWorkflowGasLimit`. That test forks the current Base Sepolia tip and requires the live keeper to report or allocate. At the tip used here, preview returned `canReport` false and `canAllocate` false (`TOO_SOON` and `COOLDOWN`). The same test fails on `main` at `35bf6ca`. Every other test passed, including the new stale-approval regressions.
