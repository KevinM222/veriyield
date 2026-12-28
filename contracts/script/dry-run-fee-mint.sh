#!/usr/bin/env bash
# Fork dry-run of the Base Sepolia fee-mint proof. Never broadcasts and never
# reads a key. Chain 8453 is refused inside the Solidity script.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
export BASE_SEPOLIA_RPC_URL="$RPC"
export VERIYIELD_ENABLE_FEE_MINT=false
unset VERIYIELD_TESTNET_PRIVATE_KEY || true
unset PRIVATE_KEY || true

for arg in "$@"; do
  if [[ "$arg" == "--broadcast" || "$arg" == "--private-key" || "$arg" == "--unlocked" ]]; then
    echo "refusing: this dry-run never broadcasts and never reads a key" >&2
    exit 1
  fi
done

echo "===== FeeMintSepolia ====="
forge script script/FeeMintSepolia.s.sol --tc FeeMintSepolia -vv
echo "===== FeeMintSepolia ok ====="
echo "dry-run only; no broadcast"
