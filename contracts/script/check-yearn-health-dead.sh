#!/usr/bin/env bash
# A manifest strategy with no code must fail the Yearn health check.
# Read-only. No transaction, no signature, no private key.
set -euo pipefail
cd "$(dirname "$0")/.."

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
jq '.strategy = "0x000000000000000000000000000000000000dEaD"' deployments/base.json > "$tmp"

set +e
VERIYIELD_RPC_URL="${BASE_RPC_URL:-https://base.publicnode.com}" \
VERIYIELD_HEALTH_MANIFEST="$tmp" \
  ./script/check-yearn-health.sh
status=$?
set -e

if [[ "$status" -eq 0 ]]; then
  echo "FAIL dead strategy did not fail the health check" >&2
  exit 1
fi
echo "PASS dead strategy fails the health check"
