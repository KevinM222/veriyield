# Base Sepolia runbook

The testnet profile is chain id **84532** only. It reverts on Base mainnet (8453), including a mainnet fork, whether or not `VERIYIELD_ALLOW_MAINNET` is set. Do not set that variable. Do not broadcast this script yourself until the steps below are done with a throwaway testnet key.

## Live broadcast

`deployments/base-sepolia.json` is the live Base Sepolia broadcast (`"broadcast": true`, chain id 84532). Mainnet (8453) remains off. Do not set `VERIYIELD_ALLOW_MAINNET`.

| Contract | Address |
| --- | --- |
| TestnetVault | `0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2` |
| TestnetDirectAaveStrategy | `0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd` |
| OracleDepositHook | `0x0f7e0f9725e1c7f30def1b30a55a39385dce1b33` |
| TestnetSequencerBypass | `0xe7b4754bb19d213437795bf3b6586d6d7d4f5989` |
| Guardian | `0xb1d573af3cd813530858e675a977dc9d29e51d89` |
| GuardianModule | `0x1f4ca4499d382624f80c6cbb8670f9ceee1b8b1c` |
| Allocator | `0x269ff19bf193af132ce31f906c94febb25383a4c` |
| AllocatorGuard | `0xc0ce57d45b5028fa982ddd9683069f5830b711e5` |
| Reporter | `0x57be0545518ea564dee1e359719e7541fd701c3a` |
| VeriYieldRoleManager | `0xe060e40be440690a3e5c75d2aaaf714740985132` |
| Timelock 48 | `0x2e4ef8b0c529e67d14ff08d324c2b3abe5fe643f` |
| Timelock 72 | `0xebfa105406cf8856a2a7147cf4e1f13350261c8e` |
| Faucet USDC | `0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f` |
| Aave v3 pool | `0x8bab6d1b75f19e9ed9fce8b9bd338844ff79ae27` |
| aBasSepUSDC | `0x10f1a9d11cdf50041f3f8cb7191cbe2f31750acc` |
| USDC/USD proxy | `0xd30e2101a97dcbaebcbc04f14c3f624e67a35165` |

Yearn VaultV3 and TokenizedStrategy are not deployed on Base Sepolia (the Base mainnet addresses have no code there). This profile deploys `TestnetVault` and `TestnetDirectAaveStrategy`, which supply the faucet USDC to the real Aave v3 pool. The mainnet lender is unchanged and still delegatecalls the Base TokenizedStrategy.

## Why this is not a one-shot factory

The first deploy script created `TestnetFactory`, whose runtime embedded the whole `TestnetSystem` creation code (vault, guardian module, hook, strategy, both timelocks, role manager, and the rest). A live broadcast to Base Sepolia aborted before sending anything:

```text
Error: TestnetFactory is above the contract size limit (55221 > 24576)
```

Measured creation code told the same story. `TestnetFactory` initcode was 55,253 bytes and `TestnetSystem` initcode was 54,268 bytes. Both are over the EIP-3860 cap of 49,152, and the factory runtime is over the EIP-170 cap of 24,576. Foundry's simulation does not enforce either limit, and neither did the fork test, so the failure showed up only against a real node.

Raising Foundry's or Anvil's code-size limit does not make the transaction valid. The node will still reject it. The script therefore does not deploy a factory. The broadcasting EOA deploys each contract in its own transaction, then sends the wiring calls (roles, timelock canceller, hook, seed, handoff). Every deployed runtime must be <= 24,576 bytes and every creation transaction's initcode, constructor arguments included, must be <= 49,152 bytes. `test_deployFitsEip170AndEip3860` fails when that stops being true. Anvil enforces the same runtime cap by default (24,576); do not pass `--disable-code-size-limit`.

Runtime and initcode (constructor arguments included) for this profile:

| Contract | Runtime | Initcode |
| --- | ---: | ---: |
| `VeriYieldTimelock` (both) | 6,778 | 8,175 |
| `TestnetVault` | 8,646 | 9,564 |
| `GuardianModule` | 7,532 | 8,567 |
| `TestnetSequencerBypass` | 479 | 546 |
| `OracleDepositHook` | 3,534 | 4,806 |
| `TestnetDirectAaveStrategy` | 3,090 | 3,719 |
| `Reporter` | 2,732 | 3,012 |
| `AllocatorGuard` | 4,657 | 5,634 |
| `VeriYieldRoleManager` | 5,487 | 6,575 |

`forge build --sizes` prints the creation code without constructor arguments. It also skips `GuardianModule`, because the public getter `testnetMode` is classified as a test function. The Solidity test is the check that includes that contract and the constructor arguments.

## Addresses confirmed with eth_call

Checked against `https://sepolia.base.org`:

| What | Address | Check |
| --- | --- | --- |
| Faucet USDC | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` | symbol `USDC`, 6 decimals. `mint` is owner-only. |
| USDC owner (minter) | `0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc` | `owner()` |
| Aave v3 pool | `0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27` | code present, `getReserveDeficit(USDC)` returned 0 |
| aBasSepUSDC | `0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC` | symbol `aBasSepUSDC`, underlying is the faucet USDC |
| USDC/USD proxy | `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` | description `USDC / USD`, 8 decimals, answer `99984737` (~0.99985), `updatedAt` `1796039814` |

The Base Sepolia USDC/USD feed (`0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165`) can go stale. The deposit hook treats a round older than 25 hours as unhealthy, and `maxDeposit` then returns 0 until the feed updates.

There is no official L2 sequencer uptime feed on Base Sepolia. The Base mainnet feed `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433` has no code there. The testnet hook reads `TestnetSequencerBypass`, which reverts if it is constructed on chain id 8453. The mainnet hook ignores any passed feed and pins the Base mainnet sequencer feed.

## What you provide

- A throwaway deployer key that has only Base Sepolia ETH. Pass it as `VERIYIELD_TESTNET_PRIVATE_KEY`, or as `PRIVATE_KEY` when the named variable is unset. The script reads it only for a broadcast and does not print it. It is never read from the repo.
- That same deployer must hold the seed USDC. It is the temporary admin: it deploys every contract, grants the guardian module the timelock canceller role, renounces timelock admin, and seals the role manager. After the script, it has no admin role. It must not also be `VERIYIELD_OWNER`, `VERIYIELD_GUARDIAN`, or `VERIYIELD_ALLOCATOR`.
- Sepolia ETH for gas. A faucet such as `https://www.alchemy.com/faucets/base-sepolia` or the Coinbase faucet. There are many transactions (one per contract, plus the wiring calls).
- Faucet USDC. The token owner is the only minter. Use the Aave Base Sepolia faucet UI, or on Basescan call `mint(address,uint256)` on the USDC as the owner. 10 USDC (`10000000` base units) covers the seed. The deployer must hold at least `VERIYIELD_SEED` (default 10 USDC) before broadcast.
- Three distinct addresses: `VERIYIELD_OWNER`, `VERIYIELD_GUARDIAN`, `VERIYIELD_ALLOCATOR`. A broadcast reverts `ActorsRequired` unless all three are set, non-zero, and different from the deployer. A dry-run or test leaves them unset and uses labeled addresses. Any pair that is equal reverts `BadActors()`. Timelocks are 60 seconds on this profile. Deposits start open with a 1,000,000 USDC cap.

## Dry-run (no broadcast)

From `contracts/`:

```bash
forge script script/DeployTestnet.s.sol --tc DeployTestnet \
  --fork-url https://sepolia.base.org -vv
```

This forks Base Sepolia, mints faucet USDC on the fork by impersonating the token owner, and runs the same deploy sequence from `makeAddr("sepolia-deployer")`. Nothing is sent. Forge's dry-run does not record those steps as broadcast transactions: a replay of broadcast transactions starts from a clean fork and would not see the cheatcode mint. It does not write `deployments/base-sepolia.json`. The committed file is the live broadcast above (`"broadcast": true`). A dry-run does not replace those addresses.

Leaving out `--fork-url` does the same fork inside the script (`BASE_SEPOLIA_RPC_URL`, default `https://sepolia.base.org`), as long as the script is not already on chain 8453. A mainnet fork reverts `MainnetBlocked` before that switch.

The same deploy, including the size caps, is covered by:

```bash
forge test --match-contract SepoliaForkTest -vv
forge test --match-contract TestnetDeployTest -vv
```

## Broadcast

```bash
export VERIYIELD_TESTNET_PRIVATE_KEY=0x...   # or PRIVATE_KEY, throwaway testnet key only
export VERIYIELD_OWNER=0x...                  # owner Safe (or EOA) on Sepolia
export VERIYIELD_GUARDIAN=0x...
export VERIYIELD_ALLOCATOR=0x...
# optional: export VERIYIELD_SEED=10000000

forge script script/DeployTestnet.s.sol --tc DeployTestnet --rpc-url https://sepolia.base.org --broadcast
```

Do not set `VERIYIELD_ALLOW_MAINNET`. Do not point this command at chain 8453. A successful broadcast overwrites `contracts/deployments/base-sepolia.json` with `"broadcast": true` and the live addresses, including `roleManager`. A dry-run does not touch that file.

## After deploy

Verify the contracts on https://sepolia.basescan.org (forge verify against that explorer, or the Basescan UI). The manifest lists the addresses.

Cast against the live vault (`$VAULT`, `$USDC`, `$STRATEGY`, `$GUARD`, `$GM`):

```bash
# deposit
cast send $USDC "approve(address,uint256)" $VAULT 1000000000 --rpc-url https://sepolia.base.org --private-key $PRIVATE_KEY
cast send $VAULT "deposit(uint256,address)" 1000000000 $DEPLOYER --rpc-url https://sepolia.base.org --private-key $PRIVATE_KEY

# allocate 200 USDC to Aave (allocator key)
cast send $GUARD "setTargetDebt(address,uint256,uint256)" $STRATEGY 200000000 10 \
  --rpc-url https://sepolia.base.org --private-key $ALLOCATOR_KEY

# report
cast send $REPORTER "reportStrategy(address)" $STRATEGY --rpc-url https://sepolia.base.org --private-key $PRIVATE_KEY

# withdraw
cast send $VAULT "withdraw(uint256,address,address,uint256)" 100000000 $DEPLOYER $DEPLOYER 0 \
  --rpc-url https://sepolia.base.org --private-key $PRIVATE_KEY

# guardian pause, then shutdown
cast send $GM "pauseDeposits()" --rpc-url https://sepolia.base.org --private-key $GUARDIAN_KEY
cast send $GM "shutdownVault()" --rpc-url https://sepolia.base.org --private-key $GUARDIAN_KEY
```

Guardian pause is capped at 14 days cumulative. A longer pause is `extendPause` on the hook from the 60-second TL48. Timelocked role bits cannot be copied onto an EOA.
