# Test coverage summary

Baseline `96a32cb` plus this package's tests. Command, from `contracts/`:

```bash
forge coverage --report summary
```

## What failed

Default `forge coverage` does not finish. `test/LiveSepolia.t.sol` hits **stack too deep** at line 197 (`vault.strategies(...)`) because coverage disables the optimizer.

`forge coverage --ir-minimum --report summary` also does not finish. After the IR compile it fails with a Yul stack exception (`Variable expr_2 is 1 too deep`). That happened both with and without `LiveSepolia.t.sol`.

The table below is `forge coverage --report summary` with `test/LiveSepolia.t.sol` left out of the compile so the rest of the suite can be measured. `forge test` itself still compiles and runs that file. The suite count is in the Suite section below.

## Summary (src)

| File | Lines | Statements | Branches | Funcs |
| --- | --- | --- | --- | --- |
| `src/AllocatorGuard.sol` | 97.98% (97/99) | 90.17% (156/173) | 54.29% (19/35) | 100.00% (11/11) |
| `src/CreSimThrowaway.sol` | 45.45% (5/11) | 33.33% (4/12) | 0.00% (0/2) | 40.00% (2/5) |
| `src/GuardianModule.sol` | 90.60% (106/117) | 79.74% (122/153) | 40.00% (14/35) | 95.24% (20/21) |
| `src/OracleDepositHook.sol` | 82.93% (68/82) | 77.21% (105/136) | 71.05% (27/38) | 83.33% (10/12) |
| `src/Reporter.sol` | 93.33% (28/30) | 88.10% (37/42) | 57.14% (4/7) | 100.00% (6/6) |
| `src/StrategyManagerLock.sol` | 83.87% (26/31) | 67.44% (29/43) | 0.00% (0/11) | 71.43% (5/7) |
| `src/VeriYieldAaveV3Lender.sol` | 88.10% (74/84) | 82.58% (109/132) | 33.33% (9/27) | 93.33% (14/15) |
| `src/VeriYieldBoundedTradingStrategy.sol` | 80.07% (217/271) | 74.21% (351/473) | 39.58% (38/96) | 73.81% (31/42) |
| `src/VeriYieldCreKeeperAdapter.sol` | 100.00% (201/201) | 93.92% (278/296) | 66.15% (43/65) | 100.00% (24/24) |
| `src/VeriYieldCreReceiver.sol` | 100.00% (201/201) | 95.67% (287/300) | 76.92% (50/65) | 100.00% (24/24) |
| `src/VeriYieldRoleManager.sol` | 86.21% (75/87) | 82.99% (122/147) | 43.33% (13/30) | 76.92% (10/13) |
| `src/VeriYieldTimelock.sol` | 100.00% (9/9) | 100.00% (12/12) | 100.00% (3/3) | 100.00% (3/3) |
| `src/launch/MainnetGuard.sol` | 100.00% (2/2) | 100.00% (5/5) | 100.00% (1/1) | 100.00% (1/1) |
| `src/launch/MainnetReadiness.sol` | 100.00% (21/21) | 100.00% (31/31) | 100.00% (11/11) | 100.00% (7/7) |
| `src/launch/PostDeployAssertions.sol` | 97.48% (116/119) | 81.71% (143/175) | 0.00% (0/32) | 100.00% (8/8) |
| `src/launch/VeriYieldLaunch.sol` | 100.00% (78/78) | 96.23% (102/106) | 0.00% (0/4) | 100.00% (5/5) |
| `src/lens/ApyMath.sol` | 100.00% (16/16) | 88.89% (32/36) | 63.64% (7/11) | 100.00% (1/1) |
| `src/lens/LensRead.sol` | 100.00% (58/58) | 93.48% (86/92) | 57.14% (8/14) | 100.00% (11/11) |
| `src/lens/PpsCheckpoint.sol` | 100.00% (34/34) | 93.88% (46/49) | 70.00% (7/10) | 100.00% (4/4) |
| `src/lens/VaultLens.sol` | 97.53% (316/324) | 92.69% (444/479) | 59.30% (51/86) | 100.00% (28/28) |
| `src/libraries/CreSimGuard.sol` | 100.00% (5/5) | 100.00% (10/10) | 100.00% (3/3) | 100.00% (1/1) |
| `src/testnet/SepoliaManifest.sol` | 100.00% (27/27) | 100.00% (24/24) | 100.00% (2/2) | 100.00% (4/4) |
| `src/testnet/SepoliaManifestJson.sol` | 100.00% (44/44) | 100.00% (56/56) | 76.92% (10/13) | 100.00% (16/16) |
| `src/testnet/TestnetDeployer.sol` | 95.65% (88/92) | 95.50% (106/111) | 78.57% (11/14) | 90.91% (10/11) |
| `src/testnet/TestnetDirectAaveStrategy.sol` | 89.71% (61/68) | 80.00% (88/110) | 54.17% (13/24) | 91.67% (11/12) |
| `src/testnet/TestnetKeeper.sol` | 97.50% (117/120) | 91.16% (165/181) | 60.00% (24/40) | 100.00% (20/20) |
| `src/testnet/TestnetMigrator.sol` | 97.92% (47/48) | 96.20% (76/79) | 76.92% (10/13) | 100.00% (7/7) |
| `src/testnet/TestnetSequencerBypass.sol` | 60.00% (6/10) | 66.67% (4/6) | 100.00% (1/1) | 60.00% (3/5) |
| `src/testnet/TestnetVault.sol` | 86.11% (217/252) | 81.73% (264/323) | 49.28% (34/69) | 79.25% (42/53) |
| **Total (suite without LiveSepolia)** | **87.41% (6720/7688)** | **81.12% (8734/10767)** | **41.56% (864/2079)** | **88.87% (966/1087)** |

`CreSimThrowaway` is the simulation-only receiver. Low coverage there is expected: it is not on the funded path.

## Suite

`forge test` from `contracts/` with `BASE_SEPOLIA_RPC_URL=https://sepolia.base.org`: 379 passed, 0 failed, 0 skipped, 73 suites.
