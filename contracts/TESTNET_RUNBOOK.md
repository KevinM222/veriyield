# Base Sepolia runbook

The live testnet vault is on chain id **84532** only. Mainnet (8453) stays blocked, including a mainnet fork, whether or not `VERIYIELD_ALLOW_MAINNET` is set. Do not set that variable. Do not broadcast a new deploy. A second broadcast would deploy another system and overwrite `deployments/base-sepolia.json`. No real funds are involved. The asset is Aave's faucet USDC.

`deployments/base-sepolia.json` is that live deployment (`"broadcast": true`).

| Contract | Address |
| --- | --- |
| TestnetVault | [`0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`](https://sepolia.basescan.org/address/0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2) |
| TestnetDirectAaveStrategy | [`0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD`](https://sepolia.basescan.org/address/0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD) |
| OracleDepositHook | [`0x0F7e0f9725E1c7F30dEF1b30a55A39385dCE1B33`](https://sepolia.basescan.org/address/0x0F7e0f9725E1c7F30dEF1b30a55A39385dCE1B33) |
| TestnetSequencerBypass | [`0xE7b4754Bb19d213437795bF3B6586d6D7d4F5989`](https://sepolia.basescan.org/address/0xE7b4754Bb19d213437795bF3B6586d6D7d4F5989) |
| Guardian (EOA) | [`0xb1d573Af3cD813530858E675a977DC9D29E51d89`](https://sepolia.basescan.org/address/0xb1d573Af3cD813530858E675a977DC9D29E51d89) |
| GuardianModule | [`0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C`](https://sepolia.basescan.org/address/0x1f4cA4499D382624F80C6CBb8670F9CeeE1B8B1C) |
| Allocator (EOA) | [`0x269fF19bF193aF132cE31f906C94FeBb25383A4c`](https://sepolia.basescan.org/address/0x269fF19bF193aF132cE31f906C94FeBb25383A4c) |
| AllocatorGuard | [`0xc0ce57d45B5028fA982ddd9683069F5830b711E5`](https://sepolia.basescan.org/address/0xc0ce57d45B5028fA982ddd9683069F5830b711E5) |
| Reporter | [`0x57bE0545518eA564DEe1e359719e7541fD701C3a`](https://sepolia.basescan.org/address/0x57bE0545518eA564DEe1e359719e7541fD701C3a) |
| VeriYieldRoleManager | [`0xe060e40BE440690A3E5C75D2Aaaf714740985132`](https://sepolia.basescan.org/address/0xe060e40BE440690A3E5C75D2Aaaf714740985132) |
| Timelock 48 | [`0x2E4EF8b0c529e67D14ff08D324c2b3abE5fe643f`](https://sepolia.basescan.org/address/0x2E4EF8b0c529e67D14ff08D324c2b3abE5fe643f) |
| Timelock 72 | [`0xebfa105406cf8856A2a7147Cf4e1F13350261c8e`](https://sepolia.basescan.org/address/0xebfa105406cf8856A2a7147Cf4e1F13350261c8e) |
| Faucet USDC | [`0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f`](https://sepolia.basescan.org/address/0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f) |
| Aave v3 pool | [`0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27`](https://sepolia.basescan.org/address/0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27) |
| aBasSepUSDC | [`0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC`](https://sepolia.basescan.org/address/0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC) |
| USDC/USD proxy | [`0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165`](https://sepolia.basescan.org/address/0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165) |

Yearn VaultV3 and TokenizedStrategy are not deployed on Base Sepolia. This profile uses `TestnetVault` and `TestnetDirectAaveStrategy`, which supply the faucet USDC to the real Aave v3 pool. The mainnet lender is unchanged.

The step-by-step wallet test is [docs/sepolia-first-run.md](../docs/sepolia-first-run.md).

## Read-only verification

From `contracts/`, against `https://sepolia.base.org`. Neither command broadcasts, and neither reads a private key.

```bash
forge script script/VerifyLiveSepolia.s.sol --tc VerifyLiveSepolia -vv
./script/verify-live-sepolia.sh
```

Both must print `verification ok`. They check:

- Bytecode at every manifest contract, including the faucet USDC, the Aave pool, aBasSepUSDC, and the USDC/USD proxy. The guardian and allocator addresses are EOAs (no code). The Base mainnet sequencer feed has no code on this chain.
- Vault asset, strategy, and deposit hook, and the hook's price feed and sequencer bypass.
- Both timelocks at a 60-second delay and a 60-second floor.
- Role masks: timelock 48 holds deposit-limit (256), timelock 72 holds 3207, the allocator guard holds debt manager (64), the reporter holds reporting (32), and the guardian module holds 8384. The guardian and allocator EOAs have no vault role bits.
- The deployer has no vault role and no `DEFAULT_ADMIN_ROLE` on either timelock. Each timelock administers itself.
- At least 10 USDC of seed shares (10,000,000 base units) at the burn address `0x000000000000000000000000000000000000dEaD`.
- The USDC/USD round is inside the hook's band and not older than 25 hours (90,000 seconds). `maxDeposit` is then greater than 0.

`test/LiveSepolia.t.sol` runs the same wiring check, then the user journey, on a pinned fork of block 66,747,767 so the Aave index does not move between runs:

```bash
forge test --match-contract LiveSepoliaForkTest -vv
```

That suite deposits, moves the allocator inside the 25% / 24h epoch cap, reverts the next move with `EpochMoveExceeded`, reports, redeems part of the shares and then the rest through `maxRedeem`, and withdraws `maxWithdraw` (not the original deposit). One unit above `maxWithdraw` reverts `BadAmount`. A separate test pauses deposits from the guardian and still redeems. Another warps the feed to the 25-hour boundary: `maxDeposit` stays open at exactly 90,000 seconds and returns 0 one second later.

## What the live wiring is

Deposits are open, up to a 1,000,000 USDC cap, until the feed is stale or the guardian pauses. A pause does not block redeems. Guardian pause time is capped at 14 days cumulative. Timelocked role bits are not copied onto an EOA.

The allocator guard allows 25% of vault assets (`epochMoveBps` 2500) per 24-hour epoch, then reverts `EpochMoveExceeded`. Moves also wait out a one-hour cooldown and must leave 20% of assets idle.

## Keeper (not yet run)

`TestnetKeeper` (`src/testnet/TestnetKeeper.sol`) is not deployed. This pull request does not broadcast it, does not call `setAllocator`, and does not change `deployments/base-sepolia.json`. The steps below are for Kevin to run later, with the owner key that already proposes on timelock 72 (`0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5`). Put that key in `VERIYIELD_TESTNET_PRIVATE_KEY` in the environment. Do not write it into the repo.

The keeper has no owner and does not custody tokens. It cannot grant roles. `report()` is usable as soon as the contract exists, because `Reporter.reportStrategy` is permissionless. `allocate()` reverts `NotAllocator` until the timelock step below. `poke()` reports when it can and skips allocation until that grant.

It calls `Reporter.reportStrategy` only when the 12-hour pace allows, or when booked debt is more than 1 wei above the live estimate. Otherwise it no-ops with `TOO_SOON`. It calls `AllocatorGuard.setTargetDebt` only for an increase that leaves at least 20% of assets idle, fits the 25% epoch budget and the strategy caps, and is outside the 1-hour cooldown. A blocked move no-ops with `EPOCH`, `COOLDOWN`, `IDLE_FLOOR`, or `NO_ROOM`. It does not pull idle back up if the floor is already met. Chain id 8453 reverts `MainnetBlocked`.

**Not yet run.** From `contracts/`:

```bash
export RPC=https://sepolia.base.org
export KEY=$VERIYIELD_TESTNET_PRIVATE_KEY
export VAULT=0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2
export STRATEGY=0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD
export REPORTER=0x57bE0545518eA564DEe1e359719e7541fD701C3a
export GUARD=0xc0ce57d45B5028fA982ddd9683069F5830b711E5
export TL72=0xebfa105406cf8856A2a7147Cf4e1F13350261c8e

KEEPER=$(forge create src/testnet/TestnetKeeper.sol:TestnetKeeper \
  --rpc-url "$RPC" \
  --private-key "$KEY" \
  --constructor-args "$VAULT" "$STRATEGY" "$REPORTER" "$GUARD" \
  --json | jq -r .deployedTo)

DATA=$(cast calldata "setAllocator(address,bool)" "$KEEPER" true)

cast send "$TL72" "schedule(address,uint256,bytes,bytes32,bytes32,uint256)" \
  "$GUARD" 0 "$DATA" 0x0000000000000000000000000000000000000000000000000000000000000000 \
  0x0000000000000000000000000000000000000000000000000000000000000000 60 \
  --rpc-url "$RPC" --private-key "$KEY"

# Wait at least 60 seconds, then:
cast send "$TL72" "execute(address,uint256,bytes,bytes32,bytes32)" \
  "$GUARD" 0 "$DATA" 0x0000000000000000000000000000000000000000000000000000000000000000 \
  0x0000000000000000000000000000000000000000000000000000000000000000 \
  --rpc-url "$RPC" --private-key "$KEY"
```

The signer must be the timelock proposer (`0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5`). Anyone can then call `poke()`. Do not point these commands at chain 8453.

The USDC/USD feed can go quiet. The hook treats a round with `block.timestamp - updatedAt > 90_000` as unhealthy, and `maxDeposit` returns 0 until a new round. A round exactly 25 hours old still passes. There is no official L2 sequencer uptime feed on Base Sepolia. The testnet hook reads `TestnetSequencerBypass`, which reverts if it is constructed on chain id 8453. The mainnet hook ignores any passed feed and pins the Base mainnet sequencer feed.

## Why this is not a one-shot factory

The first deploy attempt created `TestnetFactory`, whose runtime embedded the whole system creation code. A live broadcast to Base Sepolia aborted before sending anything:

```text
Error: TestnetFactory is above the contract size limit (55221 > 24576)
```

`TestnetFactory` initcode was 55,253 bytes and `TestnetSystem` initcode was 54,268 bytes. Both are over the EIP-3860 cap of 49,152, and the factory runtime is over the EIP-170 cap of 24,576. A local `forge script` run does not enforce either limit, so the failure showed up only against a real node.

Raising Foundry's code-size limit does not make the transaction valid. The node will still reject it. The broadcast that produced the manifest deployed each contract in its own transaction, then sent the wiring calls. Every deployed runtime must be <= 24,576 bytes and every creation transaction's initcode, constructor arguments included, must be <= 49,152 bytes. `test_deployFitsEip170AndEip3860` fails when that stops being true.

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

## External contracts

| What | Address | Check |
| --- | --- | --- |
| Faucet USDC | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` | symbol `USDC`, 6 decimals. The Aave faucet mints it. |
| Aave v3 pool | `0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27` | code present |
| aBasSepUSDC | `0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC` | symbol `aBasSepUSDC`, underlying is the faucet USDC |
| USDC/USD proxy | `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` | description `USDC / USD`, 8 decimals |

The verify script prints the current `updatedAt`, the age, and `maxDeposit`. Those numbers move. Do not treat an old round as the live one.
