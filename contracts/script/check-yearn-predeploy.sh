#!/usr/bin/env bash
# Predeploy gate for Optimism and Polygon. Refuses unless Yearn V3.1.1 runtime
# matches the reference hashes, factory apiVersion is 3.1.1, vault original and
# TokenizedStrategy addresses match, governance is GOVERNANCE, protocol fee is
# 0, and the fee recipient is GOVERNANCE. Read-only. No key.
set -euo pipefail

if [[ "$#" -ne 0 ]]; then
  echo "FAIL: this script takes no arguments" >&2
  exit 1
fi

RPC="${VERIYIELD_RPC_URL:-}"
SAFE="${GOVERNANCE:-}"
if [[ -z "$RPC" ]]; then
  echo "FAIL: set VERIYIELD_RPC_URL" >&2
  exit 1
fi
if [[ -z "$SAFE" ]]; then
  echo "FAIL: set GOVERNANCE to Kevin's Safe" >&2
  exit 1
fi

FACTORY=0x311de24e48C360B9A7765E7aB7eCDBABCd27B134
ORIGINAL=0xc1F484Dee9a586c122D658B8AFE3436c2F4290be
STRATEGY=0x3110D1Eec90f0651C18e75AD37711A8777342504
FACTORY_HASH=0x56914c8f834a9086a79a25bc31533843ea166d2efcd08e7d12793ce231b8b804
ORIGINAL_HASH=0x6909c58e42814ae46cadd909f29f19163751b77ff4a2ccf62c5a87e933e02be6
STRATEGY_HASH=0x38c3b5bb5cd304e4759807d31f37c440ff9cb9811b35c3c61b8c81e3d61fd16f

chain="$(cast chain-id --rpc-url "$RPC")"
if [[ "$chain" != "10" && "$chain" != "137" ]]; then
  echo "FAIL: chain $chain is not Optimism or Polygon" >&2
  exit 1
fi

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
original="$(cast call "$FACTORY" "vault_original()(address)" --rpc-url "$RPC")"
if [[ "${original,,}" != "${ORIGINAL,,}" ]]; then
  echo "FAIL: vault_original $original" >&2
  exit 1
fi
gov="$(cast call "$FACTORY" "governance()(address)" --rpc-url "$RPC")"
if [[ "${gov,,}" != "${SAFE,,}" ]]; then
  echo "FAIL: governance $gov want $SAFE" >&2
  exit 1
fi
fee="$(cast call "$FACTORY" "protocol_fee_config()(uint16,address)" --rpc-url "$RPC")"
bps="$(printf '%s\n' "$fee" | sed -n '1p' | awk '{print $1}')"
recipient="$(printf '%s\n' "$fee" | sed -n '2p' | awk '{print $1}')"
if [[ "$bps" != "0" ]]; then
  echo "FAIL: protocol fee $bps" >&2
  exit 1
fi
if [[ "${recipient,,}" != "${SAFE,,}" ]]; then
  echo "FAIL: fee recipient $recipient want $SAFE" >&2
  exit 1
fi
echo "PASS Yearn V3.1.1 ready for launch on chain $chain"
