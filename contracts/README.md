# VeriYield vault (M2)

Foundry project for the non-custodial USDC vault on Base. The canonical Yearn v3.1.1
vault and TokenizedStrategy are used as deployed on Base. This repository does not
modify Yearn. Nothing here broadcasts to a live network.

The previous `contracts/VeriYieldVault.sol` scaffold (an uncompiled MIT ERC-4626 with
CRE hooks) is removed. It is not part of this design.

## Layout

| Path | What it is |
|---|---|
| `src/VeriYieldAaveV3Lender.sol` | Aave v3 USDC lender. Deposits only from the vault |
| `src/StrategyManagerLock.sol` | Permanent strategy `management`. No handoff, fees, keeper, or pause |
| `src/VeriYieldRoleManager.sol` | Vault role manager. Forbidden and pinned roles |
| `src/GuardianModule.sol` | De-risk actions and the one-way two-key shutdown switch |
| `src/AllocatorGuard.sol` | Debt moves inside caps, idle floor, epoch budget, cooldown |
| `src/OracleDepositHook.sol` | Deposit cap, depeg, staleness, sequencer. Starts paused |
| `src/Reporter.sol` | Permissionless 12h reports |
| `src/VeriYieldCreKeeperAdapter.sol` | CRE consumer for `TestnetKeeper.poke`. Action 4 only. Not the trading receiver |
| `src/lens/VaultLens.sol` | Read-only vault, feed, guard, and user view. No owner and no state changes |
| `src/lens/VaultEdgeLens.sol` | Read-only dust-deposit, zero-value redeem, and epoch-budget quotes. No owner and no state changes |
| `src/lens/PpsCheckpoint.sol` | Permissionless price-per-share checkpoints for realized APY |
| `src/launch/VeriYieldLaunch.sol` | One-transaction fork deployment, then the post-deploy checks |
| `script/DeployFork.s.sol` | Fork-only script. Reverts if forge is broadcasting |
| `script/AssertPostDeploy.s.sol` | Same checks, or re-checks `LAUNCH_ADDRESS` on a fork |
| `M2_REPORT.md` | Test results, static analysis, and spec deviations |

License of the contracts in `src/` is AGPL-3.0 (`LICENSE`). OpenZeppelin stays MIT.
Yearn sources stay AGPL-3.0 inside `lib/tokenized-strategy`.

## Pins

See `.gitmodules` and `foundry.toml`. `ffi = true` is enabled so deploy scripts can call `realpath` and resolve candidate manifest paths before the live-index check.

| Dependency | Pin |
|---|---|
| yearn/tokenized-strategy v3.1.1 | `48c53aba0395885b3f579d0a4b426de276a7b69e` |
| Schlagonia/tokenized-aave-v3 (reference, not compiled) | `60be2a358f7d609f969c6c7a19f2442284cc9f28` |
| OpenZeppelin contracts v5.7.0 | `cab19933c33c2ad1d4c7a84864a3601dddfd16f3` |
| forge-std v1.17.0 | `f3dae6e6ee381f25eb6a246f7da9b85c91a68219` |

## Fork tests

No API key and no private key. The tests mint Base USDC through Circle's
`masterMinter` on the fork.

```bash
git submodule update --init --recursive
cd contracts
forge test -vv
forge script script/DeployFork.s.sol --tc DeployFork
```

`forge script --broadcast` reverts. The default RPC is `https://mainnet.base.org`.
Override with `BASE_RPC_URL`. The tests pin block `63924848` and fall back to
latest if that block is no longer served.

The checked-in invariant profile is 50 runs at depth 25 (`fail_on_revert` is
false, so the property checks live in the `invariant_` functions). The
Yearn suite (`YearnInvariantTest`, `GuardianFuzzTest`) forks Base at block
63,924,848, deploys a real VaultV3 from the factory, and uses the deployed
TokenizedStrategy implementation. The asset is mock USDC etched at the Base
USDC address, the Chainlink feeds are mock aggregators etched at the
production feed addresses, and the strategy is a mock that simply holds the
asset. The million-call campaign is local and is not what CI runs:

```bash
FOUNDRY_INVARIANT_RUNS=1000 FOUNDRY_INVARIANT_DEPTH=1000 \
  forge test --match-contract CampaignInvariantTest
```

## Echidna and Medusa

`test/echidna/YearnEchidna.sol` is an assertion harness for the same Yearn
wiring. It is not part of `forge test`. It has to run on a Base fork because
VaultV3 and TokenizedStrategy are the deployed bytecode, not contracts this
repo compiles.

```bash
cd contracts
echidna test/echidna/YearnEchidna.sol --contract YearnEchidna \
  --config echidna/echidna.yaml \
  --rpc-url https://mainnet.base.org --rpc-block 63924848

medusa fuzz --config echidna/medusa.json
```

`echidna/echidna.yaml` is the local campaign (10,000 tests). The GitHub
workflow `.github/workflows/vault-fuzz.yml` is manual (`workflow_dispatch`)
and `continue-on-error`, and it runs a 200-call smoke so a missing binary or
a fork hiccup does not fail the normal Foundry CI.

## Launch numbers

Base USDC, cap 50,000, hook starts paused, idle floor default 0% and 0 USDC absolute,
Aave cap 50,000 and 100%, vault profit unlock 5 days, strategy unlock 0, performance fee default 8% at launch (range 0–25%, deploy-time),
seed 10 USDC to the burn address, TL48 / TL72, `twoKeyShutdown` false. Withdrawals use the default queue and pull the Aave strategy.

## Integrator notes

Yearn VaultV3 `redeem(uint256 shares, address receiver, address owner)` defaults `maxLoss` to `10000` (100%). `withdraw(uint256 assets, address receiver, address owner)` defaults `maxLoss` to `0`. Call the 4-arg `withdraw` or `redeem` and pass an explicit `maxLoss`. Do not call the 3-arg `redeem`. The app uses the 4-arg form and rejects `10000`.

The Aave strategy reverts `Shortfall` if the pool withdraw does not increase the strategy's USDC balance by the requested amount. That stops a pool which returns 0 from burning shares for 0 assets. Real Aave reverts on a cash shortfall.

