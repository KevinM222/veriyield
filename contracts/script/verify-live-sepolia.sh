#!/usr/bin/env bash
# Read-only cast checklist for the live Base Sepolia vault.
# No transactions and no private keys. Exits non-zero on the first failed check.
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v cast >/dev/null 2>&1; then
  echo "FAIL: cast is not on PATH" >&2
  exit 1
fi

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
MANIFEST="deployments/base-sepolia.json"
STALENESS=90000
SEED=10000000
DEAD=0x000000000000000000000000000000000000dEaD
ADMIN=0x0000000000000000000000000000000000000000000000000000000000000000

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; }
lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
eq_addr() {
  local got want
  got="$(lc "$1")"
  want="$(lc "$2")"
  if [[ "$got" != "$want" ]]; then
    fail "$3: got $1 want $2"
  fi
  pass "$3 $want"
}
eq_num() {
  if [[ "$1" != "$2" ]]; then
    fail "$3: got $1 want $2"
  fi
  pass "$3 $1"
}
word() { printf '%s' "$1" | awk '{print $1}'; }

eval "$(
  python3 - "$MANIFEST" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
if m.get("kind") != "base-sepolia-testnet":
    raise SystemExit("manifest kind")
if int(m["chainId"]) != 84532:
    raise SystemExit("manifest chainId")
if m.get("broadcast") is not True:
    raise SystemExit("manifest broadcast")
for key, value in m.items():
    if isinstance(value, str) and value.startswith("0x"):
        print(f"{key}={value}")
PY
)"

chain="$(cast chain-id --rpc-url "$RPC")"
eq_num "$chain" 84532 "chain id"
block="$(cast block-number --rpc-url "$RPC")"
now="$(cast block latest --rpc-url "$RPC" -f timestamp)"
pass "block $block timestamp $now"

code_at() { cast codesize "$1" --rpc-url "$RPC"; }
eq_num "$(code_at "$vault")" 8646 "vault bytecode"
eq_num "$(code_at "$strategy")" 3090 "strategy bytecode"
eq_num "$(code_at "$hook")" 3534 "hook bytecode"
eq_num "$(code_at "$sequencerBypass")" 479 "sequencer bypass bytecode"
eq_num "$(code_at "$guardianModule")" 7532 "guardian module bytecode"
eq_num "$(code_at "$allocatorGuard")" 4657 "allocator guard bytecode"
eq_num "$(code_at "$reporter")" 2732 "reporter bytecode"
eq_num "$(code_at "$roleManager")" 5487 "role manager bytecode"
eq_num "$(code_at "$timelock48")" 6778 "timelock48 bytecode"
eq_num "$(code_at "$timelock72")" 6778 "timelock72 bytecode"
if [[ "$(code_at "$usdc")" == "0" ]]; then fail "usdc bytecode"; fi
if [[ "$(code_at "$aavePool")" == "0" ]]; then fail "aave pool bytecode"; fi
if [[ "$(code_at "$aUsdc")" == "0" ]]; then fail "aToken bytecode"; fi
if [[ "$(code_at "$usdcUsdFeed")" == "0" ]]; then fail "feed bytecode"; fi
pass "external contracts have bytecode"
eq_num "$(code_at "$guardian")" 0 "guardian is an EOA"
eq_num "$(code_at "$allocator")" 0 "allocator is an EOA"
eq_num "$(code_at 0xBCF85224fc0756B9Fa45aA7892530B47e10b6433)" 0 "mainnet sequencer feed has no code"

eq_addr "$(cast call "$vault" "asset()(address)" --rpc-url "$RPC")" "$usdc" "vault asset"
eq_addr "$(cast call "$vault" "strategy()(address)" --rpc-url "$RPC")" "$strategy" "vault strategy"
eq_addr "$(cast call "$vault" "deposit_hook()(address)" --rpc-url "$RPC")" "$hook" "vault hook"
eq_addr "$(cast call "$vault" "role_manager()(address)" --rpc-url "$RPC")" "$roleManager" "vault role manager"
eq_addr "$(cast call "$hook" "priceFeed()(address)" --rpc-url "$RPC")" "$usdcUsdFeed" "hook price feed"
eq_addr "$(cast call "$hook" "sequencerFeed()(address)" --rpc-url "$RPC")" "$sequencerBypass" "hook sequencer"
eq_addr "$(cast call "$strategy" "vault()(address)" --rpc-url "$RPC")" "$vault" "strategy vault"
eq_addr "$(cast call "$strategy" "pool()(address)" --rpc-url "$RPC")" "$aavePool" "strategy pool"
eq_addr "$(cast call "$strategy" "aToken()(address)" --rpc-url "$RPC")" "$aUsdc" "strategy aToken"

eq_num "$(word "$(cast call "$timelock48" "getMinDelay()(uint256)" --rpc-url "$RPC")")" 60 "timelock48 delay"
eq_num "$(word "$(cast call "$timelock72" "getMinDelay()(uint256)" --rpc-url "$RPC")")" 60 "timelock72 delay"
eq_num "$(word "$(cast call "$vault" "roles(address)(uint256)" "$timelock48" --rpc-url "$RPC")")" 256 "tl48 roles"
eq_num "$(word "$(cast call "$vault" "roles(address)(uint256)" "$timelock72" --rpc-url "$RPC")")" 3207 "tl72 roles"
eq_num "$(word "$(cast call "$vault" "roles(address)(uint256)" "$allocatorGuard" --rpc-url "$RPC")")" 64 "allocator roles"
eq_num "$(word "$(cast call "$vault" "roles(address)(uint256)" "$reporter" --rpc-url "$RPC")")" 32 "reporter roles"
eq_num "$(word "$(cast call "$vault" "roles(address)(uint256)" "$guardianModule" --rpc-url "$RPC")")" 8384 "guardian roles"

deployer="$(cast call "$guardianModule" "DEPLOYER()(address)" --rpc-url "$RPC")"
eq_addr "$(cast call "$roleManager" "DEPLOYER()(address)" --rpc-url "$RPC")" "$deployer" "role manager deployer"
eq_num "$(word "$(cast call "$vault" "roles(address)(uint256)" "$deployer" --rpc-url "$RPC")")" 0 "deployer vault roles"
for tl in "$timelock48" "$timelock72"; do
  admin="$(cast call "$tl" "hasRole(bytes32,address)(bool)" "$ADMIN" "$deployer" --rpc-url "$RPC")"
  if [[ "$admin" != "false" ]]; then fail "deployer still has DEFAULT_ADMIN on $tl"; fi
  pass "deployer has no DEFAULT_ADMIN on $tl"
done

burn="$(word "$(cast call "$vault" "balanceOf(address)(uint256)" "$DEAD" --rpc-url "$RPC")")"
if [[ "$burn" -lt "$SEED" ]]; then fail "burned seed $burn < $SEED"; fi
pass "burned seed shares $burn"

round="$(cast call "$usdcUsdFeed" "latestRoundData()(uint80,int256,uint256,uint256,uint80)" --rpc-url "$RPC")"
answer="$(printf '%s\n' "$round" | sed -n '2p' | awk '{print $1}')"
updated="$(printf '%s\n' "$round" | sed -n '4p' | awk '{print $1}')"
age=$((now - updated))
if [[ "$age" -gt "$STALENESS" ]]; then fail "feed age $age > $STALENESS"; fi
pass "feed answer $answer updatedAt $updated age ${age}s limit ${STALENESS}s"

max_deposit="$(word "$(cast call "$vault" "maxDeposit(address)(uint256)" 0x0000000000000000000000000000000000000001 --rpc-url "$RPC")")"
if [[ "$max_deposit" -le 0 ]]; then fail "maxDeposit is 0"; fi
pass "maxDeposit $max_deposit"
echo "verification ok"
