# Audit package

Kevin's sequence as of 29 Dec 2026:

1. Build and test on the listed testnets.
2. Deploy mainnet.
3. Full internal audit of that deploy commit.
4. Paid external audit.

The internal package is ready when invariants, fuzzing, [KNOWN_ISSUES.md](./KNOWN_ISSUES.md), [SCOPE.md](./SCOPE.md), [CONTRACT_INVENTORY.md](./CONTRACT_INVENTORY.md), and [TEST_COVERAGE.md](./TEST_COVERAGE.md) are current, and Security and Functionality both pass on the deploy commit.

No launch gate is audit-gated. `MainnetReadiness`, `PostDeployAssertions`, and the deploy scripts do not read an audit flag.

Multichain addresses are in `contracts/src/libraries/ChainConfig.sol` and [../CHAINCONFIG.md](../CHAINCONFIG.md). Amoy is fork-only: Aave v3 and Uniswap v3 have no code. Fuji is fork-only for trading: Uniswap v3 has no code. Optimism and Polygon mainnet do not yet have Yearn V3.1.1.

## Post-launch

After mainnet deploy, rerun the internal package on the deploy commit, then start the paid external audit. A later chain deploy uses the same bytecode and that chain's constructor arguments.
