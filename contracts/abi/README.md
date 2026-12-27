# Contract ABIs

These files are plain JSON ABI arrays. Import them directly (`import vaultAbi from ".../TestnetVault.json"`). They are not wrapped in an `{ "abi": ... }` object.

| File | Contract | Use |
| --- | --- | --- |
| `TestnetVault.json` | `TestnetVault` | Base Sepolia vault only. User deposit and withdraw surface. |
| `TestnetMigrator.json` | `TestnetMigrator` | v1 to v2 share migration. v1, v2, and the asset are constructor immutables. `migrate` pulls the caller's v1 shares, redeems, and deposits into v2 for that caller. No permit. |
| `OracleDepositHook.json` | `OracleDepositHook` | Full ABI. Same contract on the testnet profile and the mainnet profile. |
| `GuardianModule.json` | `GuardianModule` | Full ABI. Same contract on both profiles. |
| `AllocatorGuard.json` | `AllocatorGuard` | Full ABI. Adding an allocator is `proposeAllocator` plus `confirmAllocator`. `setAllocator(who, false)` removes with one key. |
| `VaultLens.json` | `VaultLens` | Read-only dashboard view. `snapshot`, `apy`, `userView`. No state-changing functions. Field notes are in `docs/VAULT_LENS.md`. |
| `VaultEdgeLens.json` | `VaultEdgeLens` | Read-only dust and epoch quotes. `quoteDeposit`, `quoteMint`, `quoteRedeem`, `minDepositForNonZero`, `epochBudget`. Field notes are in `docs/VAULT_LENS.md`. |
| `PpsCheckpoint.json` | `PpsCheckpoint` | Permissionless price-per-share history used by `VaultLens.apy`. `record` is the only write. |
| `VeriYieldCreKeeperAdapter.json` | `VeriYieldCreKeeperAdapter` | CRE keeper consumer. `onReport` action 4 calls `TestnetKeeper.poke`. Field notes are in `docs/CRE_KEEPER_ADAPTER.md`. |
| `VeriYieldCreRebalancerAdapter.json` | `VeriYieldCreRebalancerAdapter` | CRE rebalancer consumer. `onReport` action 5 calls `AllocatorGuard.setTargetDebt`. Field notes are in `docs/agent-3b-rebalancer.md`. |

## Testnet vault vs the future mainnet Yearn vault

The Sepolia vault is `TestnetVault` (Solidity). Mainnet is Yearn VaultV3 (Vyper) from the factory at `0x311de24e48C360B9A7765E7aB7eCDBABCd27B134`. Do not send `TestnetVault` admin calls to a Yearn vault. The user calls below use the same argument types on both.

`maxLoss` is in basis points. `10_000` is 100%.

| Call | Testnet vault | Yearn VaultV3 |
| --- | --- | --- |
| `deposit(uint256,address)` | Mints shares. Returns shares. | Same. |
| `mint(uint256,address)` | Pulls assets for an exact share amount. Returns assets. | Same. |
| `withdraw(uint256,address,address)` | Same as the 4-arg form with `maxLoss = 0`. Returns shares burned. | Vyper default: `max_loss = 0`, empty strategy list. Returns shares burned. |
| `withdraw(uint256,address,address,uint256)` | Explicit `maxLoss`. Returns shares burned. Reverts `TooMuchLoss` when the shortfall is larger than `maxLoss`. | Explicit `max_loss`. Returns shares burned. Reverts `"too much loss"`. |
| `withdraw(...,address[])` | 5-arg form. The strategy list is accepted and ignored (one lender). | Withdraws through the given strategy list. |
| `redeem(uint256,address,address)` | Same as the 4-arg form with `maxLoss = 10_000`. Returns assets paid. | Vyper default: `max_loss = 10_000` (100%). Returns assets paid. |
| `redeem(uint256,address,address,uint256)` | Explicit `maxLoss`. Returns assets paid. | Explicit `max_loss`. Returns assets paid. |
| `redeem(...,address[])` | 5-arg form. The strategy list is ignored. | Redeems through the given strategy list. |
| `maxDeposit(address)` | Hook room, or 0 when shut down. | Yearn deposit limit / hook. |
| `maxWithdraw(address)` and `maxWithdraw(address,uint256)` | Full share value (`convertToAssets`). Does not simulate Aave cash. | 1-arg form uses `max_loss = 0` and can be lower when a strategy is illiquid. |
| `maxRedeem(address)` and `maxRedeem(address,uint256)` | The owner's full share balance. | 1-arg form uses `max_loss = 10_000` and is capped by what can actually be redeemed. |
| `convertToAssets(uint256)` | Rounds down. | Rounds down. |
| `totalAssets()`, `balanceOf(address)`, `decimals()`, `asset()` | Present. Decimals are 6. | Present. USDC decimals are 6. |

The shared call the UI should make on both vaults is the 4-arg withdraw and the 4-arg redeem (explicit `maxLoss`). Both are on this testnet ABI. Yearn also accepts the 3-arg forms via Vyper defaults; those overloads are on `TestnetVault` as well.

Other differences: the testnet vault applies a report immediately (no 5-day profit unlock), `apiVersion()` is `"testnet-mock"`, and `maxWithdraw` does not shrink when Aave is illiquid.

## `deployments/base-sepolia.json`

The committed file is the live Base Sepolia deployment (`"broadcast": true`, chain id 84532). `script/VerifyLiveSepolia.s.sol` and `script/verify-live-sepolia.sh` read it and check those addresses on https://sepolia.base.org. They do not broadcast.

| Key | Meaning |
| --- | --- |
| `kind` | `"base-sepolia-testnet"`. |
| `chainId` | `84532`. |
| `broadcast` | `true` for this live deployment. |
| `usdc` | Faucet USDC. |
| `aavePool` | Aave v3 pool. |
| `aUsdc` | aBasSepUSDC. |
| `usdcUsdFeed` | Chainlink USDC/USD proxy. |
| `vault` | `TestnetVault`. Pair with `TestnetVault.json`. |
| `strategy` | `TestnetDirectAaveStrategy`. |
| `hook` | `OracleDepositHook`. Pair with `OracleDepositHook.json`. |
| `sequencerBypass` | `TestnetSequencerBypass`. Not used on mainnet. |
| `guardian` | Guardian address. An EOA on this deployment. |
| `guardianModule` | `GuardianModule`. Pair with `GuardianModule.json`. |
| `allocator` | Allocator address. An EOA on this deployment. |
| `allocatorGuard` | `AllocatorGuard`. |
| `reporter` | `Reporter`. |
| `roleManager` | `VeriYieldRoleManager`. |
| `timelock48` | 60-second timelock (deposit limit, hook). |
| `timelock72` | 60-second timelock (roles, guardian rotation). |
| `note` | States that the file is the live Base Sepolia broadcast. |
