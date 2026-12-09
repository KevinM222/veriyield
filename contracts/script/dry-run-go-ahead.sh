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

live="deployments/base-sepolia.json"
before="$(cksum "$live")"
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

# A fresh deploy reverts on purpose when a grant is already pending, or when
# the guard already has a keeper allocator. The dry-run adopts that keeper.
# Nothing is broadcast.
echo "===== EnableTestnetKeeper ====="
keeper_log="$(mktemp)"
set +e
forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper -vv >"$keeper_log" 2>&1
keeper_status=$?
set -e
cat "$keeper_log"
if [[ "$keeper_status" -ne 0 ]]; then
  pending="$(sed -n -E 's/.*(KeeperGrantPending|KeeperAlreadyAllocator)\((0x[0-9a-fA-F]{40})\).*/\2/p' "$keeper_log" | head -1)"
  if [[ -z "$pending" ]]; then
    rm -f "$keeper_log"
    exit 1
  fi
  echo "===== EnableTestnetKeeper adopt keeper $pending ====="
  VERIYIELD_KEEPER="$pending" forge script script/EnableTestnetKeeper.s.sol --tc EnableTestnetKeeper -vv
fi
rm -f "$keeper_log"
echo "===== EnableTestnetKeeper ok ====="
count=$((count + 1))
run_script DeployTestnet script/DeployTestnet.s.sol --tc DeployTestnet
run_script MigrateV1ToV2 script/MigrateV1ToV2.s.sol --tc MigrateV1ToV2

# Candidate file only. A keeper address is the input when there is no artifact.
VERIYIELD_KEEPER=0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc \
  VERIYIELD_WRITE_MANIFEST=false \
  run_script WriteSepoliaManifest script/WriteSepoliaManifest.s.sol --tc WriteSepoliaManifest

cp "$live" deployments/base-sepolia.v1.json
run_script RestoreSepoliaV1 script/RestoreSepoliaV1.s.sol --tc RestoreSepoliaV1

# Read-only lens. No --broadcast. Does not write the live manifest.
run_script DeployVaultLens script/DeployVaultLens.s.sol --tc DeployVaultLens

after="$(cksum "$live")"
if [[ "$before" != "$after" ]]; then
  echo "live manifest changed during dry-run" >&2
  exit 1
fi
if [[ "$count" != "8" ]]; then
  echo "expected 8 dry-runs, completed ${count}" >&2
  exit 1
fi
echo "${count}/8"
echo "live manifest unchanged"
