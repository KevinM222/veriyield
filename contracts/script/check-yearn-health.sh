#!/usr/bin/env bash
# Read-only Yearn health check for one mainnet or all six.
# Alerts when the default protocol fee is non-zero, when a deployed VeriYield
# vault or strategy has a custom fee flag or a non-zero effective fee, when
# factory governance is not Yearn InitGov, or when a governance transfer is
# pending. No transaction, no signature, no private key.
#
#   VERIYIELD_RPC_URL=https://mainnet.optimism.io ./script/check-yearn-health.sh
#   ./script/check-yearn-health.sh
#
# With no RPC set, the script checks all six mainnets. Optimism and Polygon
# SKIP while their manifest still marks Yearn undeployed. Once that manifest
# marks them deployed, a missing factory is FAIL. A live factory that fails
# a check is FAIL.
set -uo pipefail

FACTORY=0x311de24e48C360B9A7765E7aB7eCDBABCd27B134
INIT_GOV=0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8
ZERO=0x0000000000000000000000000000000000000000
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

fail=0
rpc_error=0

manifest_for() {
  case "$1" in
    1) echo "$ROOT/deployments/ethereum.json" ;;
    8453) echo "$ROOT/deployments/base.json" ;;
    42161) echo "$ROOT/deployments/arbitrum.json" ;;
    10) echo "$ROOT/deployments/optimism.json" ;;
    137) echo "$ROOT/deployments/polygon.json" ;;
    43114) echo "$ROOT/deployments/avalanche.json" ;;
    *) echo "" ;;
  esac
}

marked_deployed() {
  local manifest="$1"
  local yearn status vault strategy
  yearn="$(jq -r '.coverage.yearn' "$manifest")"
  status="$(jq -r '.status' "$manifest")"
  vault="$(jq -r '.vault // empty' "$manifest")"
  strategy="$(jq -r '.strategy // empty' "$manifest")"
  if [[ "$yearn" == "true" || "$status" == "deployed" ]]; then
    return 0
  fi
  if [[ -n "$vault" && "$vault" != "null" ]]; then
    return 0
  fi
  if [[ -n "$strategy" && "$strategy" != "null" ]]; then
    return 0
  fi
  return 1
}

check_target_fee() {
  local name="$1" rpc="$2" label="$3" target="$4"
  local custom fee bps size
  if [[ -z "$target" || "$target" == "null" ]]; then
    return
  fi
  if ! size="$(cast codesize "$target" --rpc-url "$rpc")"; then
    echo "RPC error $name $label codesize $target"
    rpc_error=1
    fail=1
    return
  fi
  if [[ "$size" == "0" ]]; then
    echo "FAIL $name $label has no code $target"
    fail=1
    return
  fi
  if ! custom="$(cast call "$FACTORY" "use_custom_protocol_fee(address)(bool)" "$target" --rpc-url "$rpc")"; then
    echo "FAIL $name $label use_custom_protocol_fee call failed $target"
    fail=1
    return
  fi
  if ! fee="$(cast call "$FACTORY" "protocol_fee_config(address)(uint16,address)" "$target" --rpc-url "$rpc")"; then
    echo "FAIL $name $label protocol_fee_config call failed $target"
    fail=1
    return
  fi
  bps="$(printf '%s\n' "$fee" | sed -n '1p' | awk '{print $1}')"
  if [[ -z "$bps" ]]; then
    echo "FAIL $name $label protocol_fee_config returned no fee $target"
    fail=1
    return
  fi
  if [[ "$custom" == "true" ]]; then
    echo "ALERT $name $label custom protocol fee flag $target"
    fail=1
  else
    echo "PASS $name $label custom protocol fee flag clear"
  fi
  if [[ "$bps" != "0" ]]; then
    echo "ALERT $name $label effective protocol fee $bps bps $target"
    fail=1
  else
    echo "PASS $name $label effective protocol fee 0"
  fi
}

check_one() {
  local name="$1" rpc="$2" expect_chain="$3"
  local chain code gov pending fee bps manifest vault strategy
  if ! chain="$(cast chain-id --rpc-url "$rpc" 2>/dev/null)"; then
    echo "RPC error $name chain-id"
    rpc_error=1
    fail=1
    return
  fi
  if [[ "$chain" != "$expect_chain" ]]; then
    echo "FAIL $name chain id $chain want $expect_chain"
    fail=1
    return
  fi
  manifest="${VERIYIELD_HEALTH_MANIFEST:-$(manifest_for "$chain")}"
  if ! code="$(cast code "$FACTORY" --rpc-url "$rpc")"; then
    echo "RPC error $name factory eth_getCode $FACTORY"
    rpc_error=1
    fail=1
    return
  fi
  if [[ -z "$code" || "$code" == "0x" ]]; then
    if [[ -n "$manifest" ]] && marked_deployed "$manifest"; then
      echo "FAIL $name factory has no code and the manifest marks Yearn deployed"
      fail=1
    else
      echo "SKIP $name factory has no code"
    fi
    return
  fi
  gov="$(cast call "$FACTORY" "governance()(address)" --rpc-url "$rpc")"
  pending="$(cast call "$FACTORY" "pendingGovernance()(address)" --rpc-url "$rpc")"
  # No-argument protocol_fee_config uses the caller as the key, so this is the default fee.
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
    echo "ALERT $name default protocol fee $bps bps"
    fail=1
  else
    echo "PASS $name default protocol fee 0"
  fi
  if [[ -n "$manifest" && -f "$manifest" ]]; then
    vault="$(jq -r '.vault // empty' "$manifest")"
    strategy="$(jq -r '.strategy // empty' "$manifest")"
    check_target_fee "$name" "$rpc" vault "$vault"
    check_target_fee "$name" "$rpc" strategy "$strategy"
  fi
}

if [[ -n "${VERIYIELD_RPC_URL:-}" ]]; then
  if ! chain="$(cast chain-id --rpc-url "$VERIYIELD_RPC_URL")"; then
    echo "RPC error chain-id"
    echo "FAIL Yearn health RPC error"
    exit 2
  fi
  check_one "chain-$chain" "$VERIYIELD_RPC_URL" "$chain"
else
  check_one ethereum "${ETH_RPC_URL:-https://ethereum.publicnode.com}" 1
  check_one base "${BASE_RPC_URL:-https://base.publicnode.com}" 8453
  check_one arbitrum "${ARBITRUM_RPC_URL:-https://arb1.arbitrum.io/rpc}" 42161
  check_one optimism "${OPTIMISM_RPC_URL:-https://mainnet.optimism.io}" 10
  check_one polygon "${POLYGON_RPC_URL:-https://polygon-bor.publicnode.com}" 137
  check_one avalanche "${AVALANCHE_RPC_URL:-https://avalanche-c-chain-rpc.publicnode.com}" 43114
fi

if [[ "$rpc_error" -ne 0 ]]; then
  echo "FAIL Yearn health RPC error"
  exit 2
fi
if [[ "$fail" -ne 0 ]]; then
  echo "FAIL Yearn health"
  exit 1
fi
echo "PASS Yearn health"
