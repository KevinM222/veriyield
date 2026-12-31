#!/usr/bin/env bash
# A manifest vault or strategy with no code must fail the Yearn health check.
# The health check exits 1 for each dead address. This wrapper exits 0 only
# when both of those runs fail. Read-only. No transaction, no signature, no private key.
set -euo pipefail
cd "$(dirname "$0")/.."

rpc="${BASE_RPC_URL:-https://base.publicnode.com}"
dead="0x000000000000000000000000000000000000dEaD"

run_case() {
  local field="$1"
  local tmp status out
  tmp="$(mktemp)"
  jq --arg dead "$dead" --arg field "$field" '.[$field] = $dead' deployments/base.json > "$tmp"
  set +e
  out="$(VERIYIELD_RPC_URL="$rpc" VERIYIELD_HEALTH_MANIFEST="$tmp" ./script/check-yearn-health.sh 2>&1)"
  status=$?
  set -e
  rm -f "$tmp"
  printf '%s\n' "$out"
  if grep -q "RPC error" <<<"$out"; then
    echo "FAIL dead $field hit an RPC error" >&2
    exit 1
  fi
  if [[ "$status" -eq 0 ]]; then
    echo "FAIL dead $field did not fail the health check" >&2
    exit 1
  fi
  if ! grep -q "FAIL chain-8453 $field has no code $dead" <<<"$out"; then
    echo "FAIL dead $field exited $status without the exact $field has no code message" >&2
    exit 1
  fi
  echo "PASS dead $field fails the health check"
}

run_case strategy
run_case vault
