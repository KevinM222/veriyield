#!/usr/bin/env bash
# Fork-only dry-run of a fresh Base Sepolia v2 stack. Pins block 72,539,000
# through the Foundry test. Does not pass --broadcast and does not read a key.
# Writes deployments/base-sepolia.v2.redeploy.json during the test and deletes
# it afterward. Never replaces deployments/base-sepolia.json.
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
next="deployments/base-sepolia.next.json"
v2="deployments/base-sepolia.v2.json"
candidate="deployments/base-sepolia.v2.redeploy.json"
before="$(cksum "$live")"
next_before="$(cksum "$next")"
v2_before="$(cksum "$v2")"

echo "===== RedeployV2Fresh ====="
echo "fork-only ${RPC}"
echo "pin 72539000"
echo "candidate ${candidate}"
echo "no broadcast and no key"

forge test --match-contract RedeployV2Fresh -vv

after="$(cksum "$live")"
if [[ "$before" != "$after" ]]; then
  echo "live manifest changed during dry-run" >&2
  exit 1
fi
if [[ "$next_before" != "$(cksum "$next")" ]]; then
  echo "candidate next manifest changed during dry-run" >&2
  exit 1
fi
if [[ "$v2_before" != "$(cksum "$v2")" ]]; then
  echo "v2 monitor manifest changed during dry-run" >&2
  exit 1
fi
if [[ -f "$candidate" ]]; then
  echo "candidate file was left behind" >&2
  rm -f "$candidate"
  exit 1
fi
echo "manifests unchanged"
echo "dry-run only; no broadcast"
