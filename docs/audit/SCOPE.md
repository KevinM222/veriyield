# Audit scope (M1 freeze start)

Baseline commit: `96a32cb1449dc199f3445b5e663cb0d778d16c09` (`main` after #144).

This package starts the M1 audit freeze. Stretch date 30 Jan 2026. Realistic window 10–13 Feb 2026. No contract source in `contracts/src/` is changed by the redeploy PR that added this folder.

## In scope

Solidity under `contracts/src/`, including interfaces and libraries:

- `AllocatorGuard.sol`
- `GuardianModule.sol`
- `OracleDepositHook.sol`
- `Reporter.sol`
- `StrategyManagerLock.sol`
- `VeriYieldAaveV3Lender.sol`
- `VeriYieldBoundedTradingStrategy.sol`
- `VeriYieldCreKeeperAdapter.sol`
- `VeriYieldCreReceiver.sol`
- `VeriYieldRoleManager.sol`
- `VeriYieldTimelock.sol`
- `CreSimThrowaway.sol`
- `launch/MainnetGuard.sol`
- `launch/MainnetReadiness.sol`
- `launch/PostDeployAssertions.sol`
- `launch/VeriYieldLaunch.sol`
- `lens/ApyMath.sol`
- `lens/LensRead.sol`
- `lens/PpsCheckpoint.sol`
- `lens/VaultLens.sol`
- `libraries/BaseConstants.sol`
- `libraries/CreSimGuard.sol`
- `libraries/VaultRoles.sol`
- `interfaces/*.sol`
- `testnet/TestnetVault.sol`
- `testnet/TestnetDirectAaveStrategy.sol`
- `testnet/TestnetKeeper.sol`
- `testnet/TestnetMigrator.sol`
- `testnet/TestnetSequencerBypass.sol`
- `testnet/TestnetDeployer.sol`
- `testnet/TestnetConstants.sol`
- `testnet/SepoliaManifest.sol`
- `testnet/SepoliaManifestJson.sol`

Yearn VaultV3 and TokenizedStrategy v3.1.1 are in scope as deployed dependencies on Base mainnet. This repo does not modify them.

## Out of scope

- `app/**` and `app/providers.js` (dashboard, RainbowKit)
- `cre/**` workflow TypeScript, except as a consumer of the on-chain receiver ABIs
- `docs/**` other than this audit folder
- Deploy scripts and tests, except as evidence
- OpenZeppelin and forge-std (upstream)
- Live key management, Safe owner operations, and any broadcast
- Base mainnet launch itself (still blocked)

## Commit note

Review the in-scope files at `96a32cb`. Later commits that only add scripts, tests, or docs do not change the in-scope bytecode. A later adapter change owned by the Chainlink bot is a separate diff and should be re-scoped when it lands.
