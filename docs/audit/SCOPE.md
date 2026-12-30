# Audit scope (M1 freeze start)

Baseline commit: `98c0eba94eb96aa39bc40fb5669ad72988909a45` (`main` after #153).

This package starts the M1 audit freeze. Stretch date 30 Jan 2027. Realistic window 10–13 Feb 2027. The in-scope stand-ins `contracts/src/testnet/TestnetVault.sol` and `contracts/src/testnet/TestnetDirectAaveStrategy.sol` book Aave credits and withdrawals, cap strategy debt at recoverable assets, and reject a deposit or mint whose shares would be worth 0 assets. A redeem that pays 0 burns shares only when it exits the owner's whole balance. A partial zero-value redeem reverts `BadAmount`. The strategy returns the aToken increase and the USDC actually withdrawn.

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
- `VeriYieldCreRebalancerAdapter.sol`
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
- `lens/VaultEdgeLens.sol`
- `libraries/BaseConstants.sol`
- `libraries/ChainConfig.sol`
- `libraries/SafeThreshold.sol`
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
- Live broadcasts on any chain
- Solana / `svm` manifests, which the Solana bot fills in

## Commit note

Start from `98c0eba`, then review the in-scope `contracts/src/` bytecode. Allocator adds on a newly deployed `AllocatorGuard` need timelock 72 and the guardian. Allocator removes need either key. Live v1 and v2 guards are unchanged until redeploy. `app/**` stays out of scope.

The fee-capable lock is in this scope. `StrategyManagerLock` now sets the Yearn TokenizedStrategy performance fee, with a 2,500 bps cap and a Safe recipient. `VeriYieldLaunch` takes the launch fee and the idle floors as deploy-time config. Scripts default the fee to 800 bps and the idle floors to 10,000 USDC and 2,000 bps. `PostDeployAssertions` checks the same expected values. The vault accountant stays unused. Mainnet launch defaults set the idle floor to 0, the strategy cap to 100%, `capAbs` to the 50,000 USDC deposit cap, and `use_default_queue` so withdrawals pull the Aave strategy. Yearn's protocol fee, a cut of our performance fee of up to 50%, stays under Yearn factory governance.
