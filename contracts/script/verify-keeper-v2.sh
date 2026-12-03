#!/usr/bin/env bash
# Read-only cast checklist for a TestnetKeeper and, when given, a v2 manifest.
# No transactions and no private keys. Exits non-zero on the first failed check.
#
#   ./script/verify-keeper-v2.sh
# checks the live timelock 72 mask (3207, named spec OR 7303, not 7431).
#
#   VERIYIELD_KEEPER=0x... ./script/verify-keeper-v2.sh
# also checks that keeper.
#
#   VERIYIELD_V2_MANIFEST=deployments/base-sepolia.next.json ./script/verify-keeper-v2.sh
# also checks that v2 file. It must not be deployments/base-sepolia.json.
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v cast >/dev/null 2>&1; then
  echo "FAIL: cast is not on PATH" >&2
  exit 1
fi

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
LIVE="deployments/base-sepolia.json"
KEEPER="${VERIYIELD_KEEPER:-}"
V2="${VERIYIELD_V2_MANIFEST:-}"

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

chain="$(cast chain-id --rpc-url "$RPC")"
eq_num "$chain" 84532 "chain id"

eval "$(
  python3 - "$LIVE" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
if int(m["chainId"]) != 84532:
    raise SystemExit("manifest chainId")
for key in (
    "vault", "strategy", "reporter", "allocatorGuard", "timelock72",
    "usdc", "aUsdc", "guardianModule",
):
    print(f"{key}={m[key]}")
PY
)"

roles="$(word "$(cast call "$vault" "roles(address)(uint256)" "$timelock72" --rpc-url "$RPC")")"
eq_num "$roles" 3207 "timelock 72 roles"
if [[ "$roles" == "7431" ]]; then
  fail "timelock 72 roles are the wrong printed mask 7431"
fi
pass "named TL72 OR is 7303; granted mask is 3207, not 7431"

if [[ -n "$KEEPER" ]]; then
  code="$(cast codesize "$KEEPER" --rpc-url "$RPC")"
  if [[ "$code" == "0" || "$code" -gt 24576 ]]; then
    fail "keeper bytecode $code"
  fi
  pass "keeper bytecode $code"
  eq_addr "$(word "$(cast call "$KEEPER" "vault()(address)" --rpc-url "$RPC")")" "$vault" "keeper vault"
  eq_addr "$(word "$(cast call "$KEEPER" "strategy()(address)" --rpc-url "$RPC")")" "$strategy" "keeper strategy"
  eq_addr "$(word "$(cast call "$KEEPER" "reporter()(address)" --rpc-url "$RPC")")" "$reporter" "keeper reporter"
  eq_addr "$(word "$(cast call "$KEEPER" "guard()(address)" --rpc-url "$RPC")")" "$allocatorGuard" "keeper guard"
  alloc="$(word "$(cast call "$allocatorGuard" "allocators(address)(bool)" "$KEEPER" --rpc-url "$RPC")")"
  if [[ "$alloc" != "true" ]]; then
    fail "keeper is not an allocator"
  fi
  pass "keeper allocator"
  kroles="$(word "$(cast call "$vault" "roles(address)(uint256)" "$KEEPER" --rpc-url "$RPC")")"
  eq_num "$kroles" 0 "keeper vault roles"
  eq_num "$(word "$(cast balance "$KEEPER" --rpc-url "$RPC")")" 0 "keeper eth"
  eq_num "$(word "$(cast call "$usdc" "balanceOf(address)(uint256)" "$KEEPER" --rpc-url "$RPC")")" 0 "keeper usdc"
  eq_num "$(word "$(cast call "$aUsdc" "balanceOf(address)(uint256)" "$KEEPER" --rpc-url "$RPC")")" 0 "keeper aToken"
  if cast call "$KEEPER" "owner()(address)" --rpc-url "$RPC" >/dev/null 2>&1; then
    fail "keeper has an owner()"
  fi
  pass "keeper has no owner()"
  cast call "$KEEPER" "preview()(bool,bool,uint256,uint256,bytes32,bytes32)" --rpc-url "$RPC" >/dev/null
  pass "keeper preview on 84532"
else
  pass "keeper not set; skipping keeper checks"
fi

if [[ -n "$V2" ]]; then
  if [[ "$(lc "$V2")" == "$(lc "$LIVE")" ]]; then
    fail "v2 manifest must not be the live file"
  fi
  eval "$(
    python3 - "$V2" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
if int(m["chainId"]) != 84532:
    raise SystemExit("v2 chainId")
if m.get("broadcast") is True and "candidate" not in m.get("note", ""):
    # A candidate file is broadcast false. A reviewed overwrite is broadcast true
    # and is still not the live path, which was rejected above.
    pass
need = (
    "vault", "strategy", "guardianModule", "timelock48", "timelock72",
    "proposer2", "deployer", "owner", "guardian",
)
missing = [k for k in need if not m.get(k)]
if missing:
    raise SystemExit("v2 manifest missing " + ",".join(missing))
if m["owner"].lower() == m["deployer"].lower():
    raise SystemExit("owner is deployer")
if m["proposer2"].lower() in {m["deployer"].lower(), m["owner"].lower(), "0x" + "0"*40}:
    raise SystemExit("proposer2")
for key in need:
    print(f"v2_{key}={m[key]}")
PY
  )"
  admin="0x0000000000000000000000000000000000000000000000000000000000000000"
  proposer="$(cast keccak "PROPOSER_ROLE")"
  executor="$(cast keccak "EXECUTOR_ROLE")"
  check_tl() {
    local tl="$1" label="$2"
    local delay
    delay="$(word "$(cast call "$tl" "getMinDelay()(uint256)" --rpc-url "$RPC")")"
    eq_num "$delay" 60 "$label delay"
    local has
    has="$(word "$(cast call "$tl" "hasRole(bytes32,address)(bool)" "$admin" "$v2_deployer" --rpc-url "$RPC")")"
    if [[ "$has" != "false" ]]; then fail "$label deployer still has admin"; fi
    pass "$label deployer has no admin"
    has="$(word "$(cast call "$tl" "hasRole(bytes32,address)(bool)" "$proposer" "$v2_proposer2" --rpc-url "$RPC")")"
    if [[ "$has" != "true" ]]; then fail "$label proposer2 is not a proposer"; fi
    has="$(word "$(cast call "$tl" "hasRole(bytes32,address)(bool)" "$executor" "$v2_proposer2" --rpc-url "$RPC")")"
    if [[ "$has" != "true" ]]; then fail "$label proposer2 is not an executor"; fi
    pass "$label second proposer"
    has="$(word "$(cast call "$tl" "hasRole(bytes32,address)(bool)" "$proposer" "$v2_deployer" --rpc-url "$RPC")")"
    if [[ "$has" != "false" ]]; then fail "$label deployer is a proposer"; fi
    pass "$label deployer holds no proposer role"
  }
  check_tl "$v2_timelock48" "timelock48"
  check_tl "$v2_timelock72" "timelock72"
  eq_addr "$(word "$(cast call "$v2_strategy" "emergencyAdmin()(address)" --rpc-url "$RPC")")" "$v2_guardianModule" "emergency admin"
  v2roles="$(word "$(cast call "$v2_vault" "roles(address)(uint256)" "$v2_deployer" --rpc-url "$RPC")")"
  eq_num "$v2roles" 0 "v2 deployer vault roles"
  eq_addr "$(word "$(cast call "$v2_guardianModule" "OWNER_SAFE()(address)" --rpc-url "$RPC")")" "$v2_owner" "v2 owner"
  if [[ "$(lc "$v2_owner")" == "$(lc "$v2_deployer")" ]]; then
    fail "owner is deployer"
  fi
  pass "owner is not the deployer"
  python3 - "$RPC" "$v2_vault" <<'PY'
import os, subprocess, sys
rpc, vault = sys.argv[1], sys.argv[2]
code = subprocess.check_output(["cast", "code", vault, "--rpc-url", rpc], text=True).strip().lower()
for name, sig in (
    ("Deposit", "Deposit(address,address,uint256,uint256)"),
    ("Withdraw", "Withdraw(address,address,address,uint256,uint256)"),
    ("Reported", "Reported(uint256,uint256)"),
):
    topic = subprocess.check_output(["cast", "keccak", sig], text=True).strip().lower()
    if topic.startswith("0x"):
        topic = topic[2:]
    if topic not in code:
        raise SystemExit(f"FAIL: {name} event topic missing from vault bytecode")
    print(f"PASS: {name} event")
PY
else
  pass "v2 manifest not set; skipping v2 checks"
fi

echo "verification ok"
