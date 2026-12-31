#!/usr/bin/env bash
# Read-only Yearn health check for one mainnet or all six.
# Alerts when protocol_fee_config() returns a non-zero bps, or when factory
# governance is not Yearn InitGov, or a governance transfer is pending.
# No transaction, no signature, no private key.
#
#   VERIYIELD_RPC_URL=https://mainnet.optimism.io ./script/check-yearn-health.sh
#   ./script/check-yearn-health.sh
#
# With no RPC set, the script checks all six mainnets and skips a chain whose
# factory has no code, reporting SKIP. A live factory that fails a check is FAIL.
set -uo pipefail

FACTORY=0x311de24e48C360B9A7765E7aB7eCDBABCd27B134
INIT_GOV=0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8
ZERO=0x0000000000000000000000000000000000000000

fail=0

check_one() {
  local name="$1" rpc="$2" expect_chain="$3"
  local chain code gov pending fee bps
  if ! chain="$(cast chain-id --rpc-url "$rpc" 2>/dev/null)"; then
    echo "FAIL $name rpc unreachable"
    fail=1
    return
  fi
  if [[ "$chain" != "$expect_chain" ]]; then
    echo "FAIL $name chain id $chain want $expect_chain"
    fail=1
    return
  fi
  code="$(cast code "$FACTORY" --rpc-url "$rpc" 2>/dev/null || true)"
  if [[ -z "$code" || "$code" == "0x" ]]; then
    echo "SKIP $name factory has no code"
    return
  fi
  gov="$(cast call "$FACTORY" "governance()(address)" --rpc-url "$rpc")"
  pending="$(cast call "$FACTORY" "pendingGovernance()(address)" --rpc-url "$rpc")"
  fee="$(cast call "$FACTORY" "protocol_fee_config()(uint16,address)" --rpc-url "$rpc")"
  bps="$(printf '%s\n' "$fee" | sed -n '1p' | awk '{print $1}')"
  if [[ "${gov,,}" != "${INIT_GOV,,}" ]]; then
    echo "ALERT $name governance $gov want $INIT_GOV"
    fail=1
  else
    echo "PASS $name governance $gov"
  fi
  if [[ "${pending,,}" != "$ZERO" ]]; then
    echo "ALERT $name pending governance $pending"
    fail=1
  else
    echo "PASS $name pending governance zero"
  fi
  if [[ "$bps" != "0" ]]; then
    echo "ALERT $name protocol fee $bps bps"
    fail=1
  else
    echo "PASS $name protocol fee 0"
  fi
}

if [[ -n "${VERIYIELD_RPC_URL:-}" ]]; then
  chain="$(cast chain-id --rpc-url "$VERIYIELD_RPC_URL")"
  check_one "chain-$chain" "$VERIYIELD_RPC_URL" "$chain"
else
  check_one ethereum "${ETH_RPC_URL:-https://ethereum.publicnode.com}" 1
  check_one base "${BASE_RPC_URL:-https://base.publicnode.com}" 8453
  check_one arbitrum "${ARBITRUM_RPC_URL:-https://arb1.arbitrum.io/rpc}" 42161
  check_one optimism "${OPTIMISM_RPC_URL:-https://mainnet.optimism.io}" 10
  check_one polygon "${POLYGON_RPC_URL:-https://polygon-bor.publicnode.com}" 137
  check_one avalanche "${AVALANCHE_RPC_URL:-https://avalanche-c-chain-rpc.publicnode.com}" 43114
fi

if [[ "$fail" -ne 0 ]]; then
  echo "FAIL Yearn health"
  exit 1
fi
echo "PASS Yearn health"
