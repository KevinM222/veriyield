# Test coverage summary

Measured on this branch from `main` at `9907132`. Commands, from `contracts/`:

```bash
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org forge coverage --report summary
```

```bash
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org BASE_RPC_URL=https://mainnet.base.org forge test
```

`forge coverage` compiles and runs the full suite, including `test/LiveSepolia.t.sol`. The LiveSepolia helpers were split so the coverage compiler, which disables the optimizer, no longer hits stack-too-deep. `--ir-minimum` is not required.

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
| `src/AllocatorGuard.sol` | 97.98% (97/99) | 54.29% (19/35) | 100.00% (99/99) | 97.14% (34/35) |
| `src/VeriYieldRoleManager.sol` | 86.21% (75/87) | 43.33% (13/30) | 100.00% (87/87) | 100.00% (30/30) |
| `src/testnet/TestnetKeeper.sol` | 97.50% (117/120) | 60.00% (24/40) | 100.00% (120/120) | 95.00% (38/40) |
| `src/VeriYieldCreKeeperAdapter.sol` | 100.00% (201/201) | 66.15% (43/65) | 100.00% (214/214) | 97.10% (67/69) |
| `src/StrategyManagerLock.sol` | 83.87% (26/31) | 0.00% (0/11) | 100.00% (31/31) | 100.00% (11/11) |

Before numbers are the earlier summary on `98c0eba`, measured without `LiveSepolia.t.sol`. After numbers are this branch's full-suite run. `TestnetVault` counts rose because `maxRedeem` gained NatSpec. `VeriYieldCreKeeperAdapter` counts rose because #154 added constructor checks.

## Summary after (full suite, src)

| File | Lines | Statements | Branches | Funcs |
| --- | --- | --- | --- | --- |
| `src/AllocatorGuard.sol` | 100.00% (99/99) | 99.42% (172/173) | 97.14% (34/35) | 100.00% (11/11) |
| `src/CreSimThrowaway.sol` | 45.45% (5/11) | 33.33% (4/12) | 0.00% (0/2) | 40.00% (2/5) |
| `src/GuardianModule.sol` | 100.00% (117/117) | 99.35% (152/153) | 97.14% (34/35) | 100.00% (21/21) |
| `src/OracleDepositHook.sol` | 82.93% (68/82) | 77.21% (105/136) | 71.05% (27/38) | 83.33% (10/12) |
| `src/Reporter.sol` | 93.33% (28/30) | 88.10% (37/42) | 57.14% (4/7) | 100.00% (6/6) |
| `src/StrategyManagerLock.sol` | 100.00% (31/31) | 100.00% (43/43) | 100.00% (11/11) | 100.00% (7/7) |
| `src/VeriYieldAaveV3Lender.sol` | 100.00% (84/84) | 99.24% (131/132) | 96.30% (26/27) | 100.00% (15/15) |
| `src/VeriYieldBoundedTradingStrategy.sol` | 99.63% (270/271) | 98.10% (464/473) | 91.67% (88/96) | 100.00% (42/42) |
| `src/VeriYieldCreKeeperAdapter.sol` | 100.00% (214/214) | 100.00% (311/311) | 97.10% (67/69) | 100.00% (26/26) |
| `src/VeriYieldCreReceiver.sol` | 100.00% (201/201) | 95.67% (287/300) | 76.92% (50/65) | 100.00% (24/24) |
| `src/VeriYieldRoleManager.sol` | 100.00% (87/87) | 100.00% (147/147) | 100.00% (30/30) | 100.00% (13/13) |
| `src/VeriYieldTimelock.sol` | 100.00% (9/9) | 100.00% (12/12) | 100.00% (3/3) | 100.00% (3/3) |
| `src/launch/MainnetGuard.sol` | 100.00% (2/2) | 100.00% (5/5) | 100.00% (1/1) | 100.00% (1/1) |
| `src/launch/MainnetReadiness.sol` | 100.00% (21/21) | 100.00% (31/31) | 100.00% (11/11) | 100.00% (7/7) |
| `src/launch/PostDeployAssertions.sol` | 97.48% (116/119) | 81.71% (143/175) | 0.00% (0/32) | 100.00% (8/8) |
| `src/launch/VeriYieldLaunch.sol` | 100.00% (78/78) | 96.23% (102/106) | 0.00% (0/4) | 100.00% (5/5) |
| `src/lens/ApyMath.sol` | 100.00% (16/16) | 88.89% (32/36) | 63.64% (7/11) | 100.00% (1/1) |
| `src/lens/LensRead.sol` | 100.00% (58/58) | 95.65% (88/92) | 71.43% (10/14) | 100.00% (11/11) |
| `src/lens/PpsCheckpoint.sol` | 100.00% (34/34) | 93.88% (46/49) | 70.00% (7/10) | 100.00% (4/4) |
| `src/lens/VaultEdgeLens.sol` | 97.30% (144/148) | 94.94% (225/237) | 72.22% (26/36) | 100.00% (13/13) |
| `src/lens/VaultLens.sol` | 100.00% (324/324) | 100.00% (479/479) | 100.00% (86/86) | 100.00% (28/28) |
| `src/libraries/CreSimGuard.sol` | 100.00% (5/5) | 100.00% (10/10) | 100.00% (3/3) | 100.00% (1/1) |
| `src/testnet/SepoliaManifest.sol` | 100.00% (27/27) | 100.00% (24/24) | 100.00% (2/2) | 100.00% (4/4) |
| `src/testnet/SepoliaManifestJson.sol` | 100.00% (44/44) | 100.00% (56/56) | 76.92% (10/13) | 100.00% (16/16) |
| `src/testnet/TestnetDeployer.sol` | 95.65% (88/92) | 95.50% (106/111) | 78.57% (11/14) | 90.91% (10/11) |
| `src/testnet/TestnetDirectAaveStrategy.sol` | 100.00% (68/68) | 99.09% (109/110) | 91.67% (22/24) | 100.00% (12/12) |
| `src/testnet/TestnetKeeper.sol` | 100.00% (120/120) | 99.45% (180/181) | 95.00% (38/40) | 100.00% (20/20) |
| `src/testnet/TestnetMigrator.sol` | 97.92% (47/48) | 96.20% (76/79) | 76.92% (10/13) | 100.00% (7/7) |
| `src/testnet/TestnetSequencerBypass.sol` | 60.00% (6/10) | 66.67% (4/6) | 100.00% (1/1) | 60.00% (3/5) |
| `src/testnet/TestnetVault.sol` | 100.00% (266/266) | 98.60% (352/357) | 93.42% (71/76) | 100.00% (54/54) |
| **Total** | **89.29% (7576/8485)** | **84.76% (9731/11481)** | **54.14–54.19% (1190–1191/2198)** | **91.14% (1224/1343)** |

`VaultLens` is 100.00% lines (324/324) and 100.00% branches (86/86). `VeriYieldRoleManager` branches are 100.00% (30/30). `VaultEdgeLens` is 97.30% lines (144/148). The four uncovered `VaultEdgeLens` lines are overflow guards after a successful share conversion; that combination cannot occur for consistent `totalSupply` and `totalAssets`. These numbers were measured with forge 1.8.6 (`6bad0a66`) and Solc 0.8.28. Other forge versions can report slightly different branch counts; this VM used forge 1.11.0 (`a85487150c`). Reference-box runs agreed on every `src/` row. Branch totals can still move by a unit because fuzz and fork tests take different paths.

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

`forge test` from `contracts/` with `BASE_SEPOLIA_RPC_URL=https://sepolia.base.org` and `BASE_RPC_URL=https://mainnet.base.org`: 492 passed, 0 failed, 0 skipped, 87 suites. The reference-box coverage runs also finished 492 passed, 0 failed, 0 skipped.
