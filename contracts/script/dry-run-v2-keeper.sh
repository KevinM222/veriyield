#!/usr/bin/env bash
# Fork dry-run of the v2 keeper grant. Never broadcasts and never reads a key.
# Uses the same BASE_SEPOLIA_RPC_URL as the Foundry fork tests. If that RPC is
# down, this command fails the same way `forge test` does.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
export BASE_SEPOLIA_RPC_URL="$RPC"

# Default is dry-run. The Solidity script reverts a broadcast unless this is
# exactly true, and this wrapper never passes --broadcast.
export VERIYIELD_ENABLE_V2_KEEPER=false
unset VERIYIELD_V2_KEEPER_PHASE || true
unset VERIYIELD_V2_KEEPER || true
unset VERIYIELD_TESTNET_PRIVATE_KEY || true
unset PRIVATE_KEY || true

if [[ "${VERIYIELD_ENABLE_V2_KEEPER}" != "false" ]]; then
  echo "refusing: VERIYIELD_ENABLE_V2_KEEPER must stay false" >&2
  exit 1
fi

live="deployments/base-sepolia.json"
before="$(cksum "$live")"
next="deployments/base-sepolia.next.json"
next_before=""
if [[ -f "$next" ]]; then
  next_before="$(cksum "$next")"
fi

echo "===== PrepareV2Keeper ====="
forge script script/PrepareV2Keeper.s.sol --tc PrepareV2Keeper -vv
echo "===== PrepareV2Keeper ok ====="

after="$(cksum "$live")"
if [[ "$before" != "$after" ]]; then
  echo "live manifest changed during dry-run" >&2
  exit 1
fi
if [[ -f "$next" ]]; then
  if [[ -z "$next_before" ]]; then
    echo "candidate manifest was created during dry-run" >&2
    exit 1
  fi
  next_after="$(cksum "$next")"
  if [[ "$next_before" != "$next_after" ]]; then
    echo "candidate manifest changed during dry-run" >&2
    exit 1
  fi
fi
echo "manifests unchanged"
echo "dry-run only; no broadcast"
