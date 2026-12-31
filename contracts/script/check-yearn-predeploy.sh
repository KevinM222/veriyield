#!/usr/bin/env bash
# Predeploy gate for the six mainnets. Refuses unless Yearn V3.1.1 runtime
# matches the reference hashes, factory apiVersion is 3.1.1, the factory is
# not shut down, vault original and TokenizedStrategy addresses match,
# governance is Yearn InitGov, pending governance is zero, and protocol fee
# is 0 bps. Read-only. No key.
set -euo pipefail

if [[ "$#" -ne 0 ]]; then
  echo "FAIL: this script takes no arguments" >&2
  exit 1
fi

RPC="${VERIYIELD_RPC_URL:-}"
if [[ -z "$RPC" ]]; then
  echo "FAIL: set VERIYIELD_RPC_URL" >&2
  exit 1
fi

FACTORY=0x311de24e48C360B9A7765E7aB7eCDBABCd27B134
ORIGINAL=0xc1F484Dee9a586c122D658B8AFE3436c2F4290be
STRATEGY=0x3110D1Eec90f0651C18e75AD37711A8777342504
INIT_GOV=0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8
ZERO=0x0000000000000000000000000000000000000000
FACTORY_HASH=0x56914c8f834a9086a79a25bc31533843ea166d2efcd08e7d12793ce231b8b804
ORIGINAL_HASH=0x6909c58e42814ae46cadd909f29f19163751b77ff4a2ccf62c5a87e933e02be6
STRATEGY_HASH=0x38c3b5bb5cd304e4759807d31f37c440ff9cb9811b35c3c61b8c81e3d61fd16f

chain="$(cast chain-id --rpc-url "$RPC")"
case "$chain" in
  1|8453|42161|10|137|43114) ;;
  *) echo "FAIL: chain $chain is not one of the six mainnets" >&2; exit 1 ;;
esac

check_hash() {
  local name="$1" addr="$2" want="$3"
  local code hash
  code="$(cast code "$addr" --rpc-url "$RPC")"
  if [[ "$code" == "0x" || "$code" == "0x0" ]]; then
    echo "FAIL: $name has no code" >&2
    exit 1
  fi
  hash="$(cast keccak "$code")"
  if [[ "${hash,,}" != "${want,,}" ]]; then
    echo "FAIL: $name codehash $hash want $want" >&2
    exit 1
  fi
  echo "PASS $name $addr $hash"
}

check_hash VaultFactory "$FACTORY" "$FACTORY_HASH"
check_hash VaultOriginal "$ORIGINAL" "$ORIGINAL_HASH"
check_hash TokenizedStrategy "$STRATEGY" "$STRATEGY_HASH"

api="$(cast call "$FACTORY" "apiVersion()(string)" --rpc-url "$RPC" | tr -d '"')"
if [[ "$api" != "3.1.1" ]]; then
  echo "FAIL: factory apiVersion $api" >&2
  exit 1
fi
shutdown="$(cast call "$FACTORY" "shutdown()(bool)" --rpc-url "$RPC")"
if [[ "$shutdown" != "false" ]]; then
  echo "FAIL: factory shutdown $shutdown" >&2
  exit 1
fi
original="$(cast call "$FACTORY" "vault_original()(address)" --rpc-url "$RPC")"
if [[ "${original,,}" != "${ORIGINAL,,}" ]]; then
  echo "FAIL: vault_original $original" >&2
  exit 1
fi
gov="$(cast call "$FACTORY" "governance()(address)" --rpc-url "$RPC")"
if [[ "${gov,,}" != "${INIT_GOV,,}" ]]; then
  echo "FAIL: governance $gov want $INIT_GOV" >&2
  exit 1
fi
pending="$(cast call "$FACTORY" "pendingGovernance()(address)" --rpc-url "$RPC")"
if [[ "${pending,,}" != "$ZERO" ]]; then
  echo "FAIL: pending governance $pending" >&2
  exit 1
fi
strategy_factory="$(cast call "$STRATEGY" "FACTORY()(address)" --rpc-url "$RPC")"
if [[ "${strategy_factory,,}" != "${FACTORY,,}" ]]; then
  echo "FAIL: TokenizedStrategy FACTORY $strategy_factory" >&2
  exit 1
fi
fee="$(cast call "$FACTORY" "protocol_fee_config()(uint16,address)" --rpc-url "$RPC")"
bps="$(printf '%s\n' "$fee" | sed -n '1p' | awk '{print $1}')"
if [[ "$bps" != "0" ]]; then
  echo "FAIL: protocol fee $bps" >&2
  exit 1
fi
echo "PASS Yearn V3.1.1 ready for launch on chain $chain"
