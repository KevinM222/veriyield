#!/usr/bin/env bash
# Forge suite for CI. When VERIYIELD_FORBID_SKIP=1, a skipped test fails the job.
# The archive URL, if the workflow injected one, is never printed.
set -euo pipefail
cd "$(dirname "$0")/.."

log="$(mktemp)"
set +e
forge test -vv --fork-retries 10 --fork-retry-backoff 2000 --compute-units-per-second 25 >"$log" 2>&1
status=$?
set -e
cat "$log"
if [[ "$status" -ne 0 ]]; then
  exit "$status"
fi

if [[ "${VERIYIELD_FORBID_SKIP:-}" == "1" ]]; then
  summary="$(grep -E '[0-9]+ tests passed, [0-9]+ failed, [0-9]+ skipped' "$log" | tail -1 || true)"
  skipped="$(printf '%s\n' "$summary" | sed -n 's/.* \([0-9][0-9]*\) skipped.*/\1/p')"
  if [[ -z "$skipped" || "$skipped" != "0" ]]; then
    echo "CI requires zero skipped tests" >&2
    exit 1
  fi
fi
