#!/usr/bin/env bash
# Dry-run each go-ahead script against a Base Sepolia fork. Never broadcasts.
# Uses the same BASE_SEPOLIA_RPC_URL as the Foundry fork tests. If that RPC is
# down, these commands fail the same way `forge test` does.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
export BASE_SEPOLIA_RPC_URL="$RPC"

# Throwaway Anvil defaults (account 0 key, accounts 1-4). Not a live key.
# The scripts read the key only on a broadcast path, and this file never passes
# --broadcast. The value is not printed.
export VERIYIELD_TESTNET_PRIVATE_KEY="${VERIYIELD_TESTNET_PRIVATE_KEY:-0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80}"
export VERIYIELD_OWNER="${VERIYIELD_OWNER:-0x70997970C51812dc3A010C7d01b50e0d17dc79C8}"
export VERIYIELD_GUARDIAN="${VERIYIELD_GUARDIAN:-0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC}"
export VERIYIELD_ALLOCATOR="${VERIYIELD_ALLOCATOR:-0x90F79bf6EB2c4f870365E785982E1f101E93b906}"
export VERIYIELD_PROPOSER2="${VERIYIELD_PROPOSER2:-0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65}"
export VERIYIELD_ENABLE_KEEPER=false
export VERIYIELD_WRITE_MANIFEST=false
export VERIYIELD_ROLLBACK=false
export VERIYIELD_MIGRATE=false
unset VERIYIELD_KEEPER || true
unset VERIYIELD_MANIFEST || true
unset VERIYIELD_V2_MANIFEST || true
unset VERIYIELD_V1_VAULT || true
unset VERIYIELD_V2_VAULT || true
unset VERIYIELD_MIGRATOR || true
unset VERIYIELD_BROADCAST_ARTIFACT || true
unset VERIYIELD_KEEPER_PHASE || true
export VERIYIELD_DEPLOY_LENS=false

# Test-only workflow tuple for the no-broadcast adapter simulation. These
# values are obviously fake. They are not a live CRE workflow, not the
# simulation forwarder, and not the repo placeholder ids or owners. The
# adapter's PlaceholderWorkflow check stays in force for the real placeholders.
export CRE_KEEPER_WORKFLOW_ID="${CRE_KEEPER_WORKFLOW_ID:-0x1111111111111111111111111111111111111111111111111111111111111111}"
export CRE_KEEPER_WORKFLOW_NAME="${CRE_KEEPER_WORKFLOW_NAME:-ci-dry-run-keeper}"
export CRE_KEEPER_WORKFLOW_OWNER="${CRE_KEEPER_WORKFLOW_OWNER:-0x1111111111111111111111111111111111111111}"
export CRE_REBALANCER_WORKFLOW_ID="${CRE_REBALANCER_WORKFLOW_ID:-0x2222222222222222222222222222222222222222222222222222222222222222}"
export CRE_REBALANCER_WORKFLOW_NAME="${CRE_REBALANCER_WORKFLOW_NAME:-ci-dry-run-rebalancer}"
export CRE_REBALANCER_WORKFLOW_OWNER="${CRE_REBALANCER_WORKFLOW_OWNER:-0x2222222222222222222222222222222222222222}"

live="deployments/base-sepolia.json"
next="deployments/base-sepolia.next.json"
before="$(cksum "$live")"
next_before="$(cksum "$next")"
count=0

run_script() {
  local name="$1"
  shift
  echo "===== ${name} ====="
  forge script "$@" -vv
  echo "===== ${name} ok ====="
  count=$((count + 1))
}

run_script ReportV1Remainder script/ReportV1Remainder.s.sol --tc ReportV1Remainder
run_script VerifyKeeperAndV2 script/VerifyKeeperAndV2.s.sol --tc VerifyKeeperAndV2

# A live pending keeper grant makes a fresh deploy revert on purpose.
# The dry-run then uses that keeper and warps the delay. Nothing is broadcast.
# A keeper that is already an allocator is not a failed check: the script asserts
# that on the fork and logs already-enabled. If it still reverts with
# KeeperAlreadyAllocator, this step re-checks on a fresh fork and continues.
# Any other revert fails the dry-run.
echo "===== EnableTestnetKeeper ====="
keeper_log="$(mktemp)"
set +e
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper -vv >"$keeper_log" 2>&1
keeper_status=$?
set -e
cat "$keeper_log"
if [[ "$keeper_status" -ne 0 ]]; then
  pending="$(sed -n 's/.*KeeperGrantPending(\(0x[0-9a-fA-F]\{40\}\)).*/\1/p' "$keeper_log" | head -1)"
  already="$(sed -n 's/.*KeeperAlreadyAllocator(\(0x[0-9a-fA-F]\{40\}\)).*/\1/p' "$keeper_log" | head -1)"
  if [[ -n "$pending" && -z "$already" ]]; then
    echo "===== EnableTestnetKeeper adopt pending keeper ====="
    VERIYIELD_KEEPER="$pending" forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper -vv
  elif [[ -n "$already" && -z "$pending" ]]; then
    echo "===== EnableTestnetKeeper already-enabled ====="
    VERIYIELD_KEEPER="$already" VERIYIELD_KEEPER_PHASE=confirm \
      forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper -vv
    echo "already-enabled ${already}"
  else
    rm -f "$keeper_log"
    echo "EnableTestnetKeeper failed" >&2
    exit 1
  fi
elif grep -q "already-enabled" "$keeper_log"; then
  echo "===== EnableTestnetKeeper already-enabled ====="
fi
rm -f "$keeper_log"
echo "===== EnableTestnetKeeper ok ====="
count=$((count + 1))
run_script DeployTestnet script/DeployTestnet.s.sol --tc DeployTestnet
run_script MigrateV1ToV2 script/MigrateV1ToV2.s.sol --tc MigrateV1ToV2

# Candidate file only. A keeper address is the input when there is no artifact.
# The Anvil placeholder is not a keeper, and this step must not replace the
# committed candidate at deployments/base-sepolia.next.json.
# Foundry may write only under ./deployments. /tmp is outside that permission.
manifest_out="./deployments/dry-run-next.json"
VERIYIELD_KEEPER=0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc \
  VERIYIELD_WRITE_MANIFEST=false \
  VERIYIELD_MANIFEST_OUT="$manifest_out" \
  run_script WriteSepoliaManifest script/WriteSepoliaManifest.s.sol --tc WriteSepoliaManifest
if grep -qi "9965507d1a55bcc2695c58ba16fb37d819b0a4dc" "$manifest_out"; then
  echo "writer recorded the anvil placeholder keeper" >&2
  rm -f "$manifest_out"
  exit 1
fi
rm -f "$manifest_out"

cp "$live" deployments/base-sepolia.v1.json
run_script RestoreSepoliaV1 script/RestoreSepoliaV1.s.sol --tc RestoreSepoliaV1

# Read-only lens. No --broadcast. Does not write the live manifest.
run_script DeployVaultLens script/DeployVaultLens.s.sol --tc DeployVaultLens

# CRE keeper adapter. Forks Sepolia, deploys in the simulation, refuses --broadcast.
# Does not register a workflow and does not write a manifest.
run_script DeployCreKeeperAdapter script/DeployCreKeeperAdapter.s.sol --tc DeployCreKeeperAdapter

# CRE rebalancer adapter. Forks Sepolia, deploys in the simulation, refuses --broadcast.
# Does not grant allocator and does not register a workflow.
run_script DeployCreRebalancerAdapter script/DeployCreRebalancerAdapter.s.sol --tc DeployCreRebalancerAdapter

after="$(cksum "$live")"
next_after="$(cksum "$next")"
if [[ "$before" != "$after" ]]; then
  echo "live manifest changed during dry-run" >&2
  exit 1
fi
if [[ "$next_before" != "$next_after" ]]; then
  echo "candidate manifest changed during dry-run" >&2
  exit 1
fi
if [[ "$count" != "10" ]]; then
  echo "expected 10 dry-runs, completed ${count}" >&2
  exit 1
fi
echo "${count}/10"
echo "live manifest unchanged"
