#!/usr/bin/env bash
# Fork dry-run of the multichain full-stack deploy. Never broadcasts and never
# reads a key. The Solidity script forks Base Sepolia when the process starts
# on a non-testnet chain id, then runs every phase in simulation.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
export BASE_SEPOLIA_RPC_URL="$RPC"
export VERIYIELD_FULL_STACK=false
unset VERIYIELD_TESTNET_PRIVATE_KEY || true
unset PRIVATE_KEY || true
unset VERIYIELD_FULL_STACK_PHASE || true

for arg in "$@"; do
  if [[ "$arg" == "--broadcast" || "$arg" == "--private-key" || "$arg" == "--unlocked" ]]; then
    echo "refusing: this dry-run never broadcasts and never reads a key" >&2
    exit 1
  fi
done

candidate="deployments/base-sepolia.candidate.json"
echo "===== DeployFullStack ====="
forge script script/DeployFullStack.s.sol --tc DeployFullStack -vv
echo "===== DeployFullStack ok ====="

if [[ ! -f "$candidate" ]]; then
  echo "candidate manifest missing" >&2
  exit 1
fi
keeper="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["keeper"])' "$candidate")"
if [[ -z "$keeper" || "$keeper" == "0x0000000000000000000000000000000000000000" ]]; then
  echo "candidate keeper missing" >&2
  exit 1
fi
echo "candidate keeper ${keeper}"
echo "dry-run only; no broadcast"
