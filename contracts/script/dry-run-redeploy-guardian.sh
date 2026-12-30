#!/usr/bin/env bash
# Fork-only rehearsal of deploying a replacement v2 GuardianModule whose
# OWNER_SAFE is a Safe with threshold 2. Prints timelock calldata.
# Does not pass a broadcast flag and does not read a private key.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
export BASE_SEPOLIA_RPC_URL="$RPC"
unset VERIYIELD_TESTNET_PRIVATE_KEY || true
unset PRIVATE_KEY || true
unset ETH_PRIVATE_KEY || true

if [[ -n "${VERIYIELD_TESTNET_PRIVATE_KEY:-}" || -n "${PRIVATE_KEY:-}" || -n "${ETH_PRIVATE_KEY:-}" ]]; then
  echo "refusing: a private key is set" >&2
  exit 1
fi

for arg in "$@"; do
  if [[ "$arg" == "--broadcast" || "$arg" == "--private-key" || "$arg" == "--unlocked" || "$arg" == "--interactive" ]]; then
    echo "refusing: this dry-run never broadcasts and never reads a key" >&2
    exit 1
  fi
done

live="deployments/base-sepolia.json"
before="$(cksum "$live")"
next="deployments/base-sepolia.next.json"
next_before=""
if [[ -f "$next" ]]; then
  next_before="$(cksum "$next")"
fi
v2="deployments/base-sepolia.v2.json"
v2_before=""
if [[ -f "$v2" ]]; then
  v2_before="$(cksum "$v2")"
fi

echo "===== RedeployGuardianModule ====="
echo "fork-only ${RPC}"
if [[ -n "${OWNER_SAFE:-}" ]]; then
  echo "OWNER_SAFE=${OWNER_SAFE}"
  echo "supplied Safe; the script does not sign for it"
else
  echo "OWNER_SAFE unset; the script deploys a threshold-2 Safe on the fork"
  echo "set OWNER_SAFE to Kevin's Safe to print calldata for that address"
fi
echo "no broadcast and no key"
echo "The role-manager batch is expected to revert. That is the contract change this rehearsal records."

log="$(mktemp)"
set +e
forge script script/RedeployGuardianModule.s.sol --tc RedeployGuardianModule --fork-url "$RPC" -vv >"$log" 2>&1
status=$?
set -e
cat "$log"
if [[ "$status" -ne 0 ]]; then
  if grep -q "VaultAlreadyShut" "$log"; then
    echo "===== RedeployGuardianModule vault already shut ====="
    echo "the live v2 vault is shut; guardian redeploy rehearsal stops at that gate"
    rm -f "$log"
  else
    rm -f "$log"
    echo "RedeployGuardianModule failed" >&2
    exit "$status"
  fi
else
  if grep -q "ONCHAIN EXECUTION" "$log"; then
    rm -f "$log"
    echo "refusing: forge reported an on-chain execution" >&2
    exit 1
  fi
  if ! grep -q "role transfer blocked" "$log"; then
    rm -f "$log"
    echo "role transfer was not blocked" >&2
    exit 1
  fi
  if ! grep -q "contract change required" "$log"; then
    rm -f "$log"
    echo "missing contract-change record" >&2
    exit 1
  fi
  if grep -q "role transfer succeeded" "$log"; then
    rm -f "$log"
    echo "role transfer succeeded; the role manager no longer pins the module" >&2
    exit 1
  fi
  if [[ -z "${OWNER_SAFE:-}" ]] && ! grep -q "used real Safe true" "$log"; then
    rm -f "$log"
    echo "expected the canonical Safe factory on Base Sepolia" >&2
    exit 1
  fi
  block="$(sed -n 's/^ *block \([0-9][0-9]*\)$/\1/p' "$log" | head -1)"
  rm -f "$log"
  echo "===== RedeployGuardianModule ok ====="
  if [[ -n "$block" ]]; then
    echo "fork block ${block}"
  fi
fi
after="$(cksum "$live")"
if [[ "$before" != "$after" ]]; then
  echo "live manifest changed during dry-run" >&2
  exit 1
fi
if [[ -f "$next" ]]; then
  next_after="$(cksum "$next")"
  if [[ "$next_before" != "$next_after" ]]; then
    echo "candidate manifest changed during dry-run" >&2
    exit 1
  fi
fi
if [[ -f "$v2" ]]; then
  v2_after="$(cksum "$v2")"
  if [[ "$v2_before" != "$v2_after" ]]; then
    echo "v2 manifest changed during dry-run" >&2
    exit 1
  fi
fi
echo "manifests unchanged"
echo "dry-run only; no broadcast"
