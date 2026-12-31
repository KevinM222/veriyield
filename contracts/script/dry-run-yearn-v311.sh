#!/usr/bin/env bash
# Fork dry-run of the Yearn V3.1.1 deploy on Optimism and Polygon.
# Never broadcasts and never reads a key. If GOVERNANCE is unset, the Solidity
# script deploys a threshold-2 Safe stand-in on the fork.
set -euo pipefail
cd "$(dirname "$0")/.."

for arg in "$@"; do
  if [[ "$arg" == "--broadcast" || "$arg" == "--private-key" || "$arg" == "--unlocked" ]]; then
    echo "refusing: this dry-run never broadcasts and never reads a key" >&2
    exit 1
  fi
done

echo "===== DeployYearnV311 optimism ====="
VERIYIELD_CHAIN_ID=10 forge script script/DeployYearnV311.s.sol --tc DeployYearnV311 -vv
echo "===== DeployYearnV311 polygon ====="
VERIYIELD_CHAIN_ID=137 forge script script/DeployYearnV311.s.sol --tc DeployYearnV311 -vv
echo "===== verify Yearn V3.1.1 bytecode ====="
bash script/verify-yearn-v311-bytecode.sh
echo "dry-run only; no broadcast"
