# Audit scope (M1 freeze start)

Baseline commit: `96a32cb1449dc199f3445b5e663cb0d778d16c09` (`main` after #144).

This package starts the M1 audit freeze. Stretch date 30 Jan 2027. Realistic window 10–13 Feb 2027. This pull request changes two in-scope stand-ins: `contracts/src/testnet/TestnetVault.sol` and `contracts/src/testnet/TestnetDirectAaveStrategy.sol`. The vault books Aave credits and withdrawals, caps strategy debt at recoverable assets, rejects a deposit or mint whose shares would be worth 0 assets, and lets a redeem of zero-value shares burn them and pay 0. The strategy returns the aToken increase and the USDC actually withdrawn. Other `contracts/src/` files are unchanged.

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

Start from `96a32cb`, then review the `TestnetVault.sol` and `TestnetDirectAaveStrategy.sol` diffs on this pull request. Scripts, tests, and docs do not change other in-scope bytecode. A later adapter change owned by the Chainlink bot is a separate diff and should be re-scoped when it lands.
