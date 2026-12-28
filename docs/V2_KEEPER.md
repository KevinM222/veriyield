# V2 keeper

The v2 vault on Base Sepolia held 60 USDC idle before shutdown. After the later allocate and shutdown the live idle reading is 45 USDC. The dry-run reads idle from the vault and stops cleanly if the vault is already shut. This page is the fork dry-run that prepares a v2 keeper. Nothing here was broadcast. Kevin has to say go before anyone sends the schedule or the execute.

## Why the 60 USDC stays idle

A deposit does not pull funds into the strategy. `TestnetVault._deposit` transfers USDC to the vault, adds that amount to `idle`, and mints shares. The strategy is not called.

The strategy accepts USDC only from the vault, and the vault calls `strategy.deposit` only inside `update_debt`. `update_debt` is limited to the debt-manager role. On v2 that role is the allocator guard `0xad43fBe4e03a87DB6F4E741EB7A89b0B8ECe2aAE`. `AllocatorGuard.setTargetDebt` reverts `NotAllocator` unless `msg.sender` is an allocator on that guard, then it calls `update_debt`.

`TestnetKeeper` is the caller that does this. `poke` reports when the 12 hour pace allows, then calls `setTargetDebt` only when `guard.allocators(address(this))` is true. `allocate` reverts `NotAllocator` until that grant. The keeper's vault, strategy, reporter, and guard are constructor immutables, so a keeper bound to v1 cannot aim at v2.

On Base Sepolia at block 69526565:

| | Address | Binding |
| --- | --- | --- |
| v2 vault | `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` | `totalIdle` 60e6, `totalDebt` 0, price per share 1e6 |
| v2 strategy | `0xF601913951B09889067BaDC2ebD582ec9366db46` | `totalAssets` 0, `vault()` is the v2 vault |
| v2 guard | `0xad43fBe4e03a87DB6F4E741EB7A89b0B8ECe2aAE` | `VAULT()` is v2, `TIMELOCK()` is v2 timelock 72 |
| v2 reporter | `0x0d0eED81Ade020A29eB483D660D73162F5bA550f` | `VAULT()` is v2 |
| v2 timelock 72 | `0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2` | `getMinDelay` 60 |
| v1 keeper | `0x50fbcf3d2BF63C923b8f710A82AA919714B06513` | vault, strategy, and guard are the v1 contracts |

The v1 keeper is an allocator on the v1 guard `0xc0ce57d45B5028fA982ddd9683069F5830b711E5`. It is not an allocator on the v2 guard. There is no v2 keeper, so nothing calls `setTargetDebt` on the v2 guard, and the 60 USDC stays idle.

The keeper also will not move the whole 60 USDC in one call. The v2 guard's idle floor is 20% (`minIdleBps` 2000) and its epoch budget is 25% (`epochMoveBps` 2500) with a 1 hour cooldown. The first poke can supply 15 USDC. After the budget refills, the keeper stops at the floor: 12 USDC idle, about 48 USDC in the strategy. That 48 USDC is the part of the 60 USDC deposit the guard allows into Aave.

## Who sends the live transactions

Both of these EOAs hold `PROPOSER_ROLE` and `EXECUTOR_ROLE` on v2 timelock 72. `EXECUTOR_ROLE` is not open. The guardian module's `OWNER_SAFE` is the SEC address.

| Signer | Address | Live action |
| --- | --- | --- |
| Temporary SEC | `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2` | Can schedule and can execute |
| Temporary CL | `0x76360B6e54132e35F009BA5C9467221093b33f75` | Can schedule and can execute |

The dry-run pranks SEC to schedule and CL to execute, so both roles are exercised on the fork. Either signer can send both live transactions. The key that broadcasts has to be one of those two. A different deployer key can deploy a keeper and still cannot schedule the grant.

This needs Kevin's explicit go-ahead. The dry-run does not give it.

## Dry-run

From `contracts/`:

```bash
bash script/dry-run-v2-keeper.sh
```

The wrapper forks Base Sepolia through `BASE_SEPOLIA_RPC_URL` (default `https://sepolia.base.org`). It sets `VERIYIELD_ENABLE_V2_KEEPER=false`, unsets `VERIYIELD_TESTNET_PRIVATE_KEY` and `PRIVATE_KEY`, and does not pass `--broadcast`. `PrepareV2Keeper` reverts a broadcast unless `VERIYIELD_ENABLE_V2_KEEPER=true`. Chain 8453 reverts. `all` together with a broadcast reverts, because a live run cannot warp the 60 second delay: schedule, then execute, are separate transactions.

On the fork the script deploys `TestnetKeeper` bound to the live v2 vault, strategy, reporter, and guard, schedules the live one-key `setAllocator(keeper, true)` on v2 timelock 72, warps 60 seconds, executes, and calls `poke` across 24 hour epochs until idle is on the floor. A fresh redeploy uses `proposeAllocator` plus guardian `confirmAllocator` instead. It then checks:

- the new keeper is an allocator on the v2 guard, and the v1 keeper still is not
- the keeper's vault is the v2 vault
- v2 `totalDebt` is greater than 0
- strategy `totalAssets` is the post-floor amount, 48 USDC, within 1 USDC
- v2 `totalAssets` is still at least the original 60 USDC
- price per share did not drop

`forge test --match-contract PrepareV2Keeper` covers the same fork path, plus unit checks that a keeper bound to v1 is rejected and that the broadcast flag defaults to false.

The keeper address printed below exists only in that simulation. It is not deployed on Base Sepolia.

### Output

Run against `https://sepolia.base.org` at block 69526565. Exit 0. Foundry printed `Script ran successfully` and did not print an on-chain execution. The live manifest checksum was unchanged. `deployments/base-sepolia.next.json` was not created.

```
===== PrepareV2Keeper =====
Script ran successfully.
Gas used: 4788209

== Return ==
keeper: address 0x5aAdFB43eF8dAF45DD80F4676345b7676f1D70e3

== Logs ==
  block 69526565
  timelock72 0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2
  delay 60
  proposer SEC 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
  proposer CL 0x76360B6e54132e35F009BA5C9467221093b33f75
  v2 idle 60000000
  v2 debt 0
  v2 pps 1000000
  v1 keeper is not a v2 allocator 0x50fbcf3d2BF63C923b8f710A82AA919714B06513
  deployed 0x5aAdFB43eF8dAF45DD80F4676345b7676f1D70e3
  keeper vault 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0
  scheduled by 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
  readyAt 1796827241
  executed by 0x76360B6e54132e35F009BA5C9467221093b33f75
  allocator granted 0x5aAdFB43eF8dAF45DD80F4676345b7676f1D70e3
  step 0
  reported true
  allocated true
  idle 45000000
  debt 15000000
  strategyAssets 14999999
  pps 1000000
  step 1
  reported true
  allocated true
  idle 29999996
  debt 30000023
  strategyAssets 30000022
  pps 1000000
  step 2
  reported true
  allocated true
  idle 14999982
  debt 45000076
  strategyAssets 45000076
  pps 1000000
  step 3
  reported true
  allocated true
  idle 12000024
  debt 48000094
  strategyAssets 48000093
  pps 1000001
  step 4
  reported true
  allocated true
  idle 12000037
  debt 48000144
  strategyAssets 48000143
  pps 1000003
  step 5
  reported true
  allocated true
  idle 12000049
  debt 48000196
  strategyAssets 48000195
  pps 1000004
  outcome debt 48000196
  outcome idle 12000049
  outcome strategy 48000195
  outcome assets 60000245
  outcome ppsBefore 1000000
  outcome ppsAfter 1000004
===== PrepareV2Keeper ok =====
manifests unchanged
dry-run only; no broadcast
```

Step 0 moves one epoch, 15 USDC. The strategy's aUSDC balance is 1 wei under that debt until the next report. Steps 1 through 3 finish the move to the 20% floor. Later steps book a few units of Aave index after each warped day. Price per share goes from 1000000 to 1000004. Vault assets stay about 60 USDC (60000245). Strategy assets end at 48000195, which is 48.000195 USDC.

## Go-ahead

Do not broadcast this until Kevin says so.

When he does, the signer is the temporary SEC or CL. From `contracts/`, with `VERIYIELD_TESTNET_PRIVATE_KEY` set to that signer's key and never printed:

```bash
export VERIYIELD_ENABLE_V2_KEEPER=true
export VERIYIELD_V2_KEEPER_PHASE=schedule
forge script script/PrepareV2Keeper.s.sol --tc PrepareV2Keeper \
  --rpc-url "$BASE_SEPOLIA_RPC_URL" --broadcast
```

Wait at least 60 seconds. Put the deployed keeper in `VERIYIELD_V2_KEEPER` and run `VERIYIELD_V2_KEEPER_PHASE=execute` with the same flag. That execute also calls `poke` once. One live poke supplies about 15 USDC. Further pokes are permissionless. Each one waits out the 1 hour cooldown and, after the first, the 24 hour epoch budget. Four epochs reach the 12 USDC idle floor. The fork dry-run warps those epochs. A live run does not.

`--broadcast` without `VERIYIELD_ENABLE_V2_KEEPER=true` reverts `BroadcastRefused`. `VERIYIELD_V2_KEEPER_PHASE=all` with `--broadcast` reverts `SplitBroadcast`. A signer other than SEC or CL reverts `LiveSignerRefused`. The script reads `VERIYIELD_TESTNET_PRIVATE_KEY` only on the broadcast path and ignores `PRIVATE_KEY`.

## PR #97 candidate manifest

`deployments/base-sepolia.next.json` is gitignored on main. PR #97 adds it as the v2 candidate. The vault, strategy, guard, reporter, timelock 72, owner, and proposer2 in that file are the addresses pinned here. It records `v1Keeper` and leaves the v2 keeper unset. Its note says the v2 keeper is not set.

This dry-run does not read or write that file, and it does not change `deployments/base-sepolia.json`. The simulated keeper address must not be written into the candidate. A live keeper address belongs in that manifest only after Kevin's go-ahead and a real deploy, through the manifest writer in #97.

`EnableTestnetKeeper` on main still targets the live v1 manifest. A dry-run of it reverts `KeeperAlreadyAllocator` for `0x50fbcf3d2BF63C923b8f710A82AA919714B06513`, because that keeper is already an allocator on the v1 guard. PR #97 changes that script so the dry-run logs the already-enabled keeper and continues. This work adds new files and leaves that script, `dry-run-go-ahead.sh`, `WriteSepoliaManifest.s.sol`, and `deployments/` as they are. CI on this branch can still fail on that known v1 dry-run.
