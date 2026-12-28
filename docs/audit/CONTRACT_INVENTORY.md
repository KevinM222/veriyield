# Contract inventory

Baseline `c48ce18`, with the allocator two-key change on this branch. Privileged roles are the addresses that can change state. External calls are the main outbound calls.

## Testnet vault stack (Base Sepolia)

### TestnetVault
Yearn-style USDC vault stand-in. Share math, idle, debt, shutdown.
**Roles:** role manager; bit holders for debt, reporting, emergency, deposit limit, max debt, and the other Yearn bits.
**External calls:** USDC `transfer` / `transferFrom`; strategy `deposit` / `withdraw` / `estimatedAssets`; deposit hook limit and `post_deposit`.
**Depends on:** USDC, strategy, hook, role manager.

### TestnetDirectAaveStrategy
Supplies vault USDC to Aave v3 and pulls it back.
**Roles:** vault only for deposit/withdraw; `emergencyAdmin` (guardian module) for shutdown and emergency withdraw.
**External calls:** USDC; Aave pool `supply` / `withdraw`; aUSDC `balanceOf`; optional `getReserveDeficit`.
**Depends on:** vault, USDC, Aave pool, aUSDC, guardian module.

### TestnetKeeper
Permissionless `poke`: report when due, allocate toward the 20% idle floor.
**Roles:** none. `allocate` needs the guard allocator bit, granted by TL72.
**External calls:** reporter, guard `setTargetDebt`, vault views.
**Depends on:** vault, strategy, reporter, guard.

### TestnetMigrator
Moves one holder's v1 shares into a pinned v2 vault.
**Roles:** none beyond the share owner who calls `migrate`.
**External calls:** v1 redeem, v2 deposit, USDC.
**Depends on:** pinned v1 vault, v2 vault, USDC.

### TestnetSequencerBypass
Always-up sequencer stand-in. Constructor reverts on chain 8453.
**Roles:** none.
**External calls:** none.

### TestnetDeployer / SepoliaManifest / TestnetConstants
Deploy sequence and manifest helpers. Not deployed as a factory.

## Shared control contracts

### GuardianModule
De-risk only: pause deposits, lower cap, lower max debt, deallocate, shut strategy, emergency withdraw, cancel timelock ops, shutdown.
**Roles:** `OWNER_SAFE` (immutable); `guardian`; TL72 can `setGuardian`; deployer sets hook then closes.
**External calls:** vault shutdown and role-gated vault calls; hook pause/cap; strategy emergency; timelock `cancel`.
**Depends on:** vault, both timelocks, hook.

### AllocatorGuard
Debt manager. Caps, idle floor, 24h budget, cooldown, loss cap.
**Roles:** constructor allocator; deployer `bootstrapAllocator` before `sealBootstrap`; TL72 `proposeAllocator`, `setParams`, `setMaxLossBps`; guardian or module `confirmAllocator`; TL72 or guardian may `cancelAllocatorAdd` and `setAllocator(who, false)`.
**External calls:** vault `strategies` / `totalAssets` / `totalIdle` / `update_debt`; guardian `twoKeyShutdown`, `guardian()`, and loosening confirm; `CreSimGuard` probe on a new allocator contract.
**Depends on:** vault, guardian module, TL72.

### OracleDepositHook
Deposit cap and oracle/sequencer checks. Does not touch withdrawals.
**Roles:** guardian module; TL48.
**External calls:** Chainlink USDC/USD; sequencer feed or bypass; vault total assets.
**Depends on:** vault, module, TL48, feeds.

### Reporter
Permissionless, rate-limited strategy and idle reports.
**Roles:** reporting bit on the vault (held by this contract).
**External calls:** strategy `report` / `estimatedAssets` / `tend`; vault `process_report`.
**Depends on:** vault.

### VeriYieldRoleManager
Vault role manager. Pins emergency, debt, and reporting bits.
**Roles:** owner is TL72; deployer commits, accepts, grants launch roles, closes.
**External calls:** vault role and role-manager handoff.
**Depends on:** TL72, TL48, module, guard, reporter, vault.

### VeriYieldTimelock
OpenZeppelin timelock with a delay floor and no open executor.
**Roles:** proposer, executor, canceller, admin (self after deploy).
**External calls:** whatever scheduled target the batch names.
**Depends on:** OpenZeppelin TimelockController.

## CRE

### VeriYieldCreReceiver
CRE consumer for trade, flatten, and `setTargetDebt` (actions 1–3).
**Roles:** allow-listed forwarder; guardian or module can pause; TL72 manages forwarders, workflows, gas, nonce.
**External calls:** trading strategy; allocator guard.
**Depends on:** strategy, guard, module, TL72, production forwarder.

### VeriYieldCreKeeperAdapter
CRE consumer for keeper `poke` (action 4). Holds no tokens and no allocator role.
**Roles:** allow-listed forwarder; guardian or module can pause; TL72 manages forwarders and workflows.
**External calls:** `TestnetKeeper.poke`.
**Depends on:** keeper, module, TL72, production forwarder.

### VeriYieldCreRebalancerAdapter
CRE consumer for Agent 3B `setTargetDebt` (action 5). Holds no tokens. Not an allocator until TL72 grants that role.
**Roles:** allow-listed forwarder; guardian or module can pause; TL72 manages forwarders and workflows.
**External calls:** `AllocatorGuard.setTargetDebt`; vault, strategy, guard, and USDC/USD views.
**Depends on:** vault, strategy, guard, module, TL72, USDC/USD feed, production forwarder.

### CreSimThrowaway
Simulation-only receiver. Must not be granted trader or allocator.

### CreSimGuard
Library. `setTrader` / `setAllocator` refuse a contract that does not return false from `isForwarder(simForwarder)` within 50,000 gas.

## Mainnet profile

### VeriYieldAaveV3Lender
Aave USDC lender using Yearn TokenizedStrategy v3.1.1.
**Roles:** vault; management is StrategyManagerLock.
**External calls:** Aave pool, USDC, aUSDC.

### StrategyManagerLock
Permanent strategy management. No pause, keeper, or handoff setter.
**Roles:** owner TL72; deployer accepts management then closes; guardian module for fee confirms and zeroing.
**Fees:** hard cap 2,500 bps. Launch fee is a deploy-time parameter, default 800 bps, range 0 to 2,500. TL72 lowers. A raise or a recipient change needs TL72 and the guardian. The guardian may zero the fee. The recipient must have code and `getThreshold() >= 2`.

### VeriYieldBoundedTradingStrategy
USDC/WETH strategy with trade caps, cooldown, and drawdown breaker.
**Roles:** trader set; TL72 for limits; module as emergency admin.
**External calls:** Uniswap SwapRouter02; Chainlink ETH/USD and USDC/USD; USDC; WETH.

### VeriYieldLaunch / PostDeployAssertions / MainnetGuard / MainnetReadiness
One-shot mainnet launch wiring and checks. Broadcast to 8453 stays blocked in this repo.

## Lens
`VaultLens`, `VaultEdgeLens`, `PpsCheckpoint`, `LensRead`, `ApyMath`: read-only views and checkpoints. No owner.

### VaultEdgeLens
Read-only quotes for dust deposits, zero-value redeems, and the allocator epoch budget. `quoteDeposit`, `quoteMint`, `quoteRedeem`, `minDepositForNonZero`, and `epochBudget`. No state changes.
**Roles:** none.
**External calls:** vault share math, `maxDeposit`, `isShutdown`, `balanceOf`; role manager and `AllocatorGuard` epoch fields.
**Depends on:** the vault and, for `epochBudget(vault)`, the guard pinned on its role manager.

## Libraries and interfaces
`BaseConstants`, `VaultRoles`, and the `interfaces/` files. No state.
