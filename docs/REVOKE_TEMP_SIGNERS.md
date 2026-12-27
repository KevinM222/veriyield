# Replacing the temporary Base Sepolia signers

These signers are testnet-only. Do not reuse the keys, the addresses, or this delay on mainnet.

The temporary keys sit on one shared box. A person who can use that box can schedule and execute with every temporary signer at once. The timelock delay is the real protection. On this deployment that delay is 60 seconds.

`deployments/base-sepolia.json` stays the live v1 manifest until Kevin replaces it. This runbook does not broadcast and does not put a private key in the repo. Every `cast send` below is a placeholder for Kevin to run later. Use a keystore or an environment variable. Do not paste a key into a file, and do not pass a raw key on a command line that is recorded.

## Addresses

| Role | Address | Where it signs today |
| --- | --- | --- |
| Temporary owner (VeriYield Security) | `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2` | Proposer, executor, and canceller on both v2 timelocks. `OWNER_SAFE` on the v2 guardian module. |
| Temporary proposer2 (VeriYield Chainlink) | `0x76360B6e54132e35F009BA5C9467221093b33f75` | Proposer, executor, and canceller on both v2 timelocks. |
| Guardian | `0xb1d573Af3cD813530858E675a977DC9D29E51d89` | `guardian()` on the v2 guardian module. Not a timelock proposer. |
| Allocator | `0x269fF19bF193aF132cE31f906C94FeBb25383A4c` | Allocator on the v2 guard. Not a timelock proposer. |
| Deployer | `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5` | Proposer, executor, and canceller on v1 timelock 48 and v1 timelock 72. No role on either v2 timelock. |

v2 contracts:

| Contract | Address |
| --- | --- |
| Timelock 48 | `0xf0039755b96FC96351C2C8e6637d0De0958fFeCa` |
| Timelock 72 | `0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2` |
| Guardian module | `0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD` |
| Allocator guard | `0xad43fbe4e03a87db6f4e741eb7a89b0b8ece2aae` |

v1 timelocks, for the deployer rotation only:

| Contract | Address |
| --- | --- |
| v1 timelock 48 | `0x2E4EF8b0c529e67D14ff08D324c2b3abE5fe643f` |
| v1 timelock 72 | `0xebfa105406cf8856a2a7147Cf4e1F13350261c8e` |

Placeholders for Kevin's wallets. Fill these in the shell. Do not commit them if they are still undecided, and never commit a key.

```bash
export RPC=https://sepolia.base.org
export NEW_SEC=0x0000000000000000000000000000000000000000
export NEW_CL=0x0000000000000000000000000000000000000000
export NEW_GUARDIAN=0x0000000000000000000000000000000000000000
export NEW_ALLOCATOR=0x0000000000000000000000000000000000000000
export NEW_V1=0x0000000000000000000000000000000000000000

export TEMP_SEC=0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
export TEMP_CL=0x76360B6e54132e35F009BA5C9467221093b33f75
export GUARDIAN=0xb1d573Af3cD813530858E675a977DC9D29E51d89
export ALLOCATOR=0x269fF19bF193aF132cE31f906C94FeBb25383A4c
export DEPLOYER=0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5

export TL48=0xf0039755b96FC96351C2C8e6637d0De0958fFeCa
export TL72=0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2
export V1_TL48=0x2E4EF8b0c529e67D14ff08D324c2b3abE5fe643f
export V1_TL72=0xebfa105406cf8856a2a7147Cf4e1F13350261c8e
export GMOD=0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD
export GUARD=0xad43fbe4e03a87db6f4e741eb7a89b0b8ece2aae

export PROPOSER_ROLE=$(cast keccak "PROPOSER_ROLE")
export EXECUTOR_ROLE=$(cast keccak "EXECUTOR_ROLE")
export CANCELLER_ROLE=$(cast keccak "CANCELLER_ROLE")
export ADMIN_ROLE=0x0000000000000000000000000000000000000000000000000000000000000000
export ZERO=0x0000000000000000000000000000000000000000000000000000000000000000
```

`$TEMP_SEC_KEY`, `$TEMP_CL_KEY`, and `$DEPLOYER_KEY` are the matching private keys, supplied by the operator's environment. This document never contains them.

## A. The delay is 60 seconds, and three signers have no gas

`getMinDelay` on both v2 timelocks is **60 seconds**. The names timelock 48 and timelock 72 are labels. They are not a 48 hour delay and they are not a 72 hour delay. Read it before scheduling and pass that number as the delay. Do not pass 172800 or 259200.

```bash
cast call "$TL48" "getMinDelay()(uint256)" --rpc-url "$RPC"
cast call "$TL72" "getMinDelay()(uint256)" --rpc-url "$RPC"
```

Both returned `60` when this runbook was written. v1 timelock 48 and v1 timelock 72 also return `60`. Use the value the call returns on the day of the rotation.

The Security signer (`0x4b7a...AbD2`), the Chainlink signer (`0x7636...3f75`), and the guardian (`0xb1d5...1d89`) each hold **0 ETH** until a rotation. A `cast send` from any of them reverts for lack of gas until that address is funded with Base Sepolia ETH. Fund only the key that is about to send, from an account Kevin controls, and only for gas. The allocator and the deployer already hold testnet ETH. Do not send mainnet ETH to these addresses.

Each v2 timelock is its own `DEFAULT_ADMIN_ROLE`. An EOA cannot call `grantRole` or `revokeRole` directly. The temporary proposer schedules the call with the timelock as the target, waits 60 seconds, and executes it. `renounceRole` is the exception: the key calls it on itself, and that call is not a timelock operation.

## B. Grant the new wallets, including canceller, then remove the temporary ones

Do this on **both** `$TL48` and `$TL72`. A temporary key that still holds `CANCELLER_ROLE` can cancel a scheduled rotation, including a scheduled `revokeRole` of its own canceller role. Grant canceller to the new wallet first. The removal of the temporary canceller is `renounceRole` by that key, which cannot be cancelled. A timelock `revokeRole` of canceller is shown below and is safe only after that key has already renounced canceller.

Repeat the block once per timelock. `TL` is `$TL48`, then `$TL72`. `NEW` is `$NEW_SEC` for the owner seat and `$NEW_CL` for the proposer2 seat. `TEMP` and `TEMP_KEY` are the matching temporary address and key.

Check before:

```bash
for role in "$PROPOSER_ROLE" "$EXECUTOR_ROLE" "$CANCELLER_ROLE"; do
  echo -n "new $role "
  cast call "$TL" "hasRole(bytes32,address)(bool)" "$role" "$NEW" --rpc-url "$RPC"
  echo -n "temp $role "
  cast call "$TL" "hasRole(bytes32,address)(bool)" "$role" "$TEMP" --rpc-url "$RPC"
done
```

Expect `false` for `$NEW` and `true` for `$TEMP` on all three roles.

Grant proposer, executor, and canceller. Each role is its own operation, its own salt, and its own 60 second wait. The example uses `$TEMP_SEC_KEY` because that address is a proposer on both v2 timelocks. `$TEMP_CL_KEY` can send the same calls.

```bash
for role in "$PROPOSER_ROLE" "$EXECUTOR_ROLE" "$CANCELLER_ROLE"; do
  data=$(cast calldata "grantRole(bytes32,address)" "$role" "$NEW")
  salt=$(cast keccak "veriyield.rotate.grant.${TL}.${role}.${NEW}")
  cast send "$TL" "schedule(address,uint256,bytes,bytes32,bytes32,uint256)" \
    "$TL" 0 "$data" "$ZERO" "$salt" 60 \
    --rpc-url "$RPC" --private-key "$TEMP_SEC_KEY"
  sleep 60
  cast send "$TL" "execute(address,uint256,bytes,bytes32,bytes32)" \
    "$TL" 0 "$data" "$ZERO" "$salt" \
    --rpc-url "$RPC" --private-key "$TEMP_SEC_KEY"
done
```

Check after the grants:

```bash
for role in "$PROPOSER_ROLE" "$EXECUTOR_ROLE" "$CANCELLER_ROLE"; do
  echo -n "new $role "
  cast call "$TL" "hasRole(bytes32,address)(bool)" "$role" "$NEW" --rpc-url "$RPC"
done
```

Expect `true` for every role on `$NEW`. `$TEMP` is still `true` until the next step.

The final removal is `renounceRole` by each temporary key on itself. Renounce canceller first, then proposer, then executor. Do this from that key, with `account` equal to the key's own address.

```bash
for role in "$CANCELLER_ROLE" "$PROPOSER_ROLE" "$EXECUTOR_ROLE"; do
  cast send "$TL" "renounceRole(bytes32,address)" "$role" "$TEMP" \
    --rpc-url "$RPC" --private-key "$TEMP_KEY"
done
```

Check after the renounce. Expect `false` for `$TEMP` on all three roles, and `true` still for `$NEW`.

```bash
for role in "$PROPOSER_ROLE" "$EXECUTOR_ROLE" "$CANCELLER_ROLE"; do
  echo -n "temp $role "
  cast call "$TL" "hasRole(bytes32,address)(bool)" "$role" "$TEMP" --rpc-url "$RPC"
  echo -n "new $role "
  cast call "$TL" "hasRole(bytes32,address)(bool)" "$role" "$NEW" --rpc-url "$RPC"
done
```

A timelock `revokeRole` of the same three roles, sent by the new proposer, is the form to use when the temporary key will not sign `renounceRole`. Do not schedule `revokeRole` of `CANCELLER_ROLE` while that temporary key still holds canceller: it can cancel the operation during the 60 seconds.

```bash
data=$(cast calldata "revokeRole(bytes32,address)" "$CANCELLER_ROLE" "$TEMP")
salt=$(cast keccak "veriyield.rotate.revoke.${TL}.canceller.${TEMP}")
cast send "$TL" "schedule(address,uint256,bytes,bytes32,bytes32,uint256)" \
  "$TL" 0 "$data" "$ZERO" "$salt" 60 \
  --rpc-url "$RPC" --private-key "$NEW_KEY"
sleep 60
cast send "$TL" "execute(address,uint256,bytes,bytes32,bytes32)" \
  "$TL" 0 "$data" "$ZERO" "$salt" \
  --rpc-url "$RPC" --private-key "$NEW_KEY"
```

Run the same `hasRole` checks before scheduling that revoke and after it executes.

## C. The guardian module owner is the temporary Security address

`GuardianModule` at `0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD` stores `OWNER_SAFE` as an immutable. That address is `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2`.

```bash
cast call "$GMOD" "OWNER_SAFE()(address)" --rpc-url "$RPC"
```

`enableTwoKeyShutdown` and `confirmShutdown` are `onlyOwner`. The temporary Security key can call both with no timelock delay. That is accepted for this testnet. There is no setter for `OWNER_SAFE`.

For mainnet the owner has to be a Safe that Kevin controls. The current module cannot be pointed at that Safe. Mainnet needs a deployment whose constructor receives that Safe, or a later redeploy of this testnet module if the same shape is ever reused. Rotating the timelock roles above does not change `OWNER_SAFE`.

## D. No non-timelock address may hold admin

`DEFAULT_ADMIN_ROLE` is `0x00`. After every grant, every execute, and every renounce, this must be false for every address that is not the timelock itself. The timelock holds the role. That is how a scheduled `grantRole` or `revokeRole` runs. An EOA, the guardian module, the guard, and the new wallets must not hold it.

```bash
for who in "$NEW_SEC" "$NEW_CL" "$TEMP_SEC" "$TEMP_CL" "$GUARDIAN" "$ALLOCATOR" "$DEPLOYER" "$GMOD" "$GUARD"; do
  has=$(cast call "$TL" "hasRole(bytes32,address)(bool)" "$ADMIN_ROLE" "$who" --rpc-url "$RPC")
  echo "$TL $who admin=$has"
  test "$has" = "false"
done
self=$(cast call "$TL" "hasRole(bytes32,address)(bool)" "$ADMIN_ROLE" "$TL" --rpc-url "$RPC")
echo "$TL self admin=$self"
test "$self" = "true"
```

Run that for `$TL48` and `$TL72`, and again for `$V1_TL48` and `$V1_TL72` after the deployer rotation.

Suggestion only, and not a contract change in this pull request: `VeriYieldTimelock` could reject `_grantRole(DEFAULT_ADMIN_ROLE, account)` on mainnet unless `account` is the timelock itself. A scheduled admin grant would then be unable to land on an EOA. The testnet contracts already deployed would not pick that up without a new deployment.

## E. Rotate the guardian, the allocator, and the v1 deployer

The guardian and the allocator are not timelock proposers. Both changes go through v2 timelock 72, which is the guardian module's `TIMELOCK_72` and the guard's `TIMELOCK`. Schedule them with a key that still has proposer and executor, wait 60 seconds, then execute. Use a fresh salt per operation.

Guardian, `setGuardian(address)` on the module:

```bash
data=$(cast calldata "setGuardian(address)" "$NEW_GUARDIAN")
salt=$(cast keccak "veriyield.rotate.guardian")
cast send "$TL72" "schedule(address,uint256,bytes,bytes32,bytes32,uint256)" \
  "$GMOD" 0 "$data" "$ZERO" "$salt" 60 \
  --rpc-url "$RPC" --private-key "$TEMP_SEC_KEY"
sleep 60
cast send "$TL72" "execute(address,uint256,bytes,bytes32,bytes32)" \
  "$GMOD" 0 "$data" "$ZERO" "$salt" \
  --rpc-url "$RPC" --private-key "$TEMP_SEC_KEY"
cast call "$GMOD" "guardian()(address)" --rpc-url "$RPC"
```

The new guardian must not be `OWNER_SAFE` and must not be the zero address. The module rejects both. Fund `$NEW_GUARDIAN` before it has to send a transaction. It has no timelock role to renounce.

Allocator, `setAllocator(address,bool)` on the live v2 guard. Clear the temporary allocator and set Kevin's. That live guard is still one-key. A freshly deployed guard removes with `setAllocator(who, false)` and adds with `proposeAllocator` plus `confirmAllocator`.

```bash
data=$(cast calldata "setAllocator(address,bool)" "$ALLOCATOR" false)
salt=$(cast keccak "veriyield.rotate.allocator.clear")
cast send "$TL72" "schedule(address,uint256,bytes,bytes32,bytes32,uint256)" \
  "$GUARD" 0 "$data" "$ZERO" "$salt" 60 \
  --rpc-url "$RPC" --private-key "$TEMP_SEC_KEY"
sleep 60
cast send "$TL72" "execute(address,uint256,bytes,bytes32,bytes32)" \
  "$GUARD" 0 "$data" "$ZERO" "$salt" \
  --rpc-url "$RPC" --private-key "$TEMP_SEC_KEY"

data=$(cast calldata "setAllocator(address,bool)" "$NEW_ALLOCATOR" true)
salt=$(cast keccak "veriyield.rotate.allocator.grant")
cast send "$TL72" "schedule(address,uint256,bytes,bytes32,bytes32,uint256)" \
  "$GUARD" 0 "$data" "$ZERO" "$salt" 60 \
  --rpc-url "$RPC" --private-key "$TEMP_SEC_KEY"
sleep 60
cast send "$TL72" "execute(address,uint256,bytes,bytes32,bytes32)" \
  "$GUARD" 0 "$data" "$ZERO" "$salt" \
  --rpc-url "$RPC" --private-key "$TEMP_SEC_KEY"
cast call "$GUARD" "allocators(address)(bool)" "$ALLOCATOR" --rpc-url "$RPC"
cast call "$GUARD" "allocators(address)(bool)" "$NEW_ALLOCATOR" --rpc-url "$RPC"
```

The v1 keeper `0x50fbcf3d2BF63C923b8f710A82AA919714B06513` is an allocator on the v1 guard only. There is no v2 keeper yet. Leave that v1 grant until a v2 keeper exists. Do not copy the v1 keeper address into the v2 manifest as if it were a v2 keeper.

Deployer `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5` still holds proposer, executor, and canceller on v1 timelock 48 `0x2E4EF8b0c529e67D14ff08D324c2b3abE5fe643f` and v1 timelock 72 `0xebfa105406cf8856a2a7147Cf4e1F13350261c8e`. It holds no role on either v2 timelock. `getMinDelay` on both v1 timelocks is also 60 seconds.

Repeat the grant-then-renounce flow from section B with `TL` set to `$V1_TL48` and then `$V1_TL72`, `NEW` set to `$NEW_V1`, and `TEMP` / `TEMP_KEY` set to `$DEPLOYER` / `$DEPLOYER_KEY`. Check `hasRole` before and after, including `CANCELLER_ROLE`. Then run the admin check from section D on both v1 timelocks.

After the v1 deployer has renounced, this must be false on both v1 timelocks for all three roles:

```bash
cast call "$V1_TL48" "hasRole(bytes32,address)(bool)" "$PROPOSER_ROLE" "$DEPLOYER" --rpc-url "$RPC"
cast call "$V1_TL48" "hasRole(bytes32,address)(bool)" "$EXECUTOR_ROLE" "$DEPLOYER" --rpc-url "$RPC"
cast call "$V1_TL48" "hasRole(bytes32,address)(bool)" "$CANCELLER_ROLE" "$DEPLOYER" --rpc-url "$RPC"
cast call "$V1_TL72" "hasRole(bytes32,address)(bool)" "$PROPOSER_ROLE" "$DEPLOYER" --rpc-url "$RPC"
cast call "$V1_TL72" "hasRole(bytes32,address)(bool)" "$EXECUTOR_ROLE" "$DEPLOYER" --rpc-url "$RPC"
cast call "$V1_TL72" "hasRole(bytes32,address)(bool)" "$CANCELLER_ROLE" "$DEPLOYER" --rpc-url "$RPC"
```
