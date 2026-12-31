#!/usr/bin/env bash
# Fork dry-run of the Yearn V3.1.1 deploy on Optimism and Polygon.
# Never broadcasts. GOVERNANCE defaults to a threshold-2 Safe stand-in deployed
# by the script only when the caller does not supply one. This file supplies a
# stand-in only inside the Solidity test path; the script itself requires GOVERNANCE.
set -euo pipefail
cd "$(dirname "$0")/.."

for arg in "$@"; do
  if [[ "$arg" == "--broadcast" || "$arg" == "--private-key" || "$arg" == "--unlocked" ]]; then
    echo "refusing: this dry-run never broadcasts and never reads a key" >&2
    exit 1
  fi
done

if [[ -z "${GOVERNANCE:-}" ]]; then
  echo "GOVERNANCE unset; dry-run uses the fork test Safe path instead of this script" >&2
  echo "set GOVERNANCE to a threshold-2 Safe to write the handoff candidate" >&2
  exit 1
fi

echo "===== DeployYearnV311 optimism ====="
VERIYIELD_CHAIN_ID=10 forge script script/DeployYearnV311.s.sol --tc DeployYearnV311 -vv
echo "===== DeployYearnV311 polygon ====="
VERIYIELD_CHAIN_ID=137 forge script script/DeployYearnV311.s.sol --tc DeployYearnV311 -vv
echo "dry-run only; no broadcast"
