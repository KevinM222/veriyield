# Base Sepolia runbook

The testnet profile is chain id **84532** only. It reverts on Base mainnet (8453), including a mainnet fork. `VERIYIELD_ALLOW_MAINNET` does not enable this script on mainnet. Do not broadcast it yourself until the steps below are done with a throwaway testnet key.

Yearn VaultV3 and TokenizedStrategy are not deployed on Base Sepolia (the Base mainnet addresses have no code there). This profile deploys `TestnetVault` and `TestnetDirectAaveStrategy`, which supply the faucet USDC to the real Aave v3 pool. The mainnet lender is unchanged and still delegatecalls the Base TokenizedStrategy.

## Addresses confirmed with eth_call

Checked against `https://sepolia.base.org`:

| What | Address | Check |
| --- | --- | --- |
| Faucet USDC | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` | symbol `USDC`, 6 decimals. `mint` is owner-only. |
| USDC owner (minter) | `0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc` | `owner()` |
| Aave v3 pool | `0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27` | code present, `getReserveDeficit(USDC)` returned 0 |
| aBasSepUSDC | `0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC` | symbol `aBasSepUSDC`, underlying is the faucet USDC |
| USDC/USD proxy | `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` | description `USDC / USD`, 8 decimals, answer `99984737` (~0.99985), `updatedAt` `1796039814` |

There is no official L2 sequencer uptime feed on Base Sepolia. The Base mainnet feed `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433` has no code there. The testnet hook reads `TestnetSequencerBypass`, which reverts if it is constructed on chain id 8453. The mainnet hook ignores any passed feed and pins the Base mainnet sequencer feed.

## What you provide

- A throwaway deployer key that has only Base Sepolia ETH. Pass it as `PRIVATE_KEY` in the environment for `forge script --broadcast`. It is never read from the repo and the script does not print it.
- Sepolia ETH for gas. A faucet such as `https://www.alchemy.com/faucets/base-sepolia` or the Coinbase faucet.
- Faucet USDC. The token owner is the only minter. Use the Aave Base Sepolia faucet UI, or on Basescan call `mint(address,uint256)` on the USDC as the owner. 10 USDC (`10000000` base units) covers the seed. The deployer must hold at least `VERIYIELD_SEED` (default 10 USDC) before broadcast.

## Dry-run (no broadcast)

From `contracts/`:

```bash
forge script script/DeployTestnet.s.sol --tc DeployTestnet -vv
```

This forks `BASE_SEPOLIA_RPC_URL` (default `https://sepolia.base.org`), mints faucet USDC on the fork by impersonating the token owner, and deploys the system in simulation. It writes `contracts/deployments/base-sepolia.json` with `"broadcast": false`. Those addresses are not on the live network.

The same path is covered by:

```bash
forge test --match-contract SepoliaForkTest -vv
```

## Broadcast

```bash
export PRIVATE_KEY=0x...            # throwaway testnet key only
export VERIYIELD_OWNER=0x...        # owner Safe (or EOA) on Sepolia
export VERIYIELD_GUARDIAN=0x...
export VERIYIELD_ALLOCATOR=0x...
# optional: export VERIYIELD_SEED=10000000

forge script script/DeployTestnet.s.sol --tc DeployTestnet \
  --rpc-url https://sepolia.base.org --broadcast -vv
```

One transaction approves the factory (the script sends it) and the next pulls the seed and deploys the vault, lender, hook, guardian, reporter, allocator guard, role manager, and both 60-second timelocks. Deposits start open with a 1,000,000 USDC cap. Do not set `VERIYIELD_ALLOW_MAINNET`.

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
