#!/usr/bin/env bash
# Fork-only dry-run of a Safe-owned fresh stack and the Sepolia pool seed.
# Does not pass --broadcast and does not read a private key.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
export BASE_SEPOLIA_RPC_URL="$RPC"
# Test-only tuple so the receiver constructor's PlaceholderWorkflow check can
# pass in this no-broadcast dry-run. Not a live CRE workflow.
export CRE_RECEIVER_WORKFLOW_ID="${CRE_RECEIVER_WORKFLOW_ID:-0x3333333333333333333333333333333333333333333333333333333333333333}"
export CRE_RECEIVER_WORKFLOW_NAME="${CRE_RECEIVER_WORKFLOW_NAME:-ci-dry-run-receiver}"
export CRE_RECEIVER_WORKFLOW_OWNER="${CRE_RECEIVER_WORKFLOW_OWNER:-0x3333333333333333333333333333333333333333}"
unset VERIYIELD_TESTNET_PRIVATE_KEY || true
unset PRIVATE_KEY || true
unset ETH_PRIVATE_KEY || true

if [[ -n "${VERIYIELD_TESTNET_PRIVATE_KEY:-}" || -n "${PRIVATE_KEY:-}" || -n "${ETH_PRIVATE_KEY:-}" ]]; then
  echo "refusing: a private key is set" >&2
  exit 1
fi

live="deployments/base-sepolia.json"
before="$(cksum "$live")"
next="deployments/base-sepolia.next.json"
next_before=""
if [[ -f "$next" ]]; then
  next_before="$(cksum "$next")"
fi

run_one() {
  local name="$1"
  local file="$2"
  local tc="$3"
  echo "===== ${name} ====="
  echo "fork-only ${RPC}"
  echo "no broadcast and no key"
  local log
  log="$(mktemp)"
  set +e
  forge script "$file" --tc "$tc" --fork-url "$RPC" -vv >"$log" 2>&1
  local status=$?
  set -e
  cat "$log"
  if [[ "$status" -ne 0 ]]; then
    rm -f "$log"
    echo "${name} failed" >&2
    exit "$status"
  fi
  if grep -q "ONCHAIN EXECUTION" "$log"; then
    rm -f "$log"
    echo "refusing: forge reported an on-chain execution" >&2
    exit 1
  fi
  rm -f "$log"
  echo "===== ${name} ok ====="
}

run_one DeployFreshStack script/DeployFreshStack.s.sol DeployFreshStack
run_one SeedSepoliaUniPool script/SeedSepoliaUniPool.s.sol SeedSepoliaUniPool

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
