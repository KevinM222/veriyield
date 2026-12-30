#!/usr/bin/env bash
# Fork-only dry-run of enableTwoKeyShutdown on the live v2 GuardianModule.
# Uses forge --fork-url. The script impersonates OWNER_SAFE with vm.prank.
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

live="deployments/base-sepolia.json"
before="$(cksum "$live")"
next="deployments/base-sepolia.next.json"
next_before=""
if [[ -f "$next" ]]; then
  next_before="$(cksum "$next")"
fi

echo "===== PrepareTwoKeyShutdown ====="
echo "fork-only ${RPC}"
echo "prank OWNER_SAFE 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2"
echo "no broadcast and no key"
echo "After the switch, hook.raiseCap on TL48 and a loosening AllocatorGuard.setParams on TL72 can be scheduled and executed. requiresLooseningConfirm is false on this testnet profile, so those calls do not need the guardian. The 60 second delay is the only wait."

log="$(mktemp)"
set +e
forge script script/PrepareTwoKeyShutdown.s.sol --tc PrepareTwoKeyShutdown --fork-url "$RPC" -vv >"$log" 2>&1
status=$?
set -e
cat "$log"
if [[ "$status" -ne 0 ]]; then
  if grep -q "VaultAlreadyShut" "$log"; then
    echo "===== PrepareTwoKeyShutdown vault already shut ====="
    echo "the live v2 vault is shut; two-key rehearsal stops at that gate"
  else
    rm -f "$log"
    echo "PrepareTwoKeyShutdown failed" >&2
    exit "$status"
  fi
else
  if grep -q "ONCHAIN EXECUTION" "$log"; then
    rm -f "$log"
    echo "refusing: forge reported an on-chain execution" >&2
    exit 1
  fi
  echo "===== PrepareTwoKeyShutdown ok ====="
fi
rm -f "$log"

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
