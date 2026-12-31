#!/usr/bin/env bash
# Byte-for-byte Yearn V3.1.1 runtime check. Read-only on the four chains that
# already have the contracts. On Optimism and Polygon the Solidity script
# deploys Yearn's published CreateX payloads on a fork, then compares.
# Never broadcasts and never reads a key.
set -euo pipefail
cd "$(dirname "$0")/.."

for arg in "$@"; do
  if [[ "$arg" == "--broadcast" || "$arg" == "--private-key" || "$arg" == "--unlocked" ]]; then
    echo "refusing: this check never broadcasts and never reads a key" >&2
    exit 1
  fi
done

FACTORY=0x311de24e48C360B9A7765E7aB7eCDBABCd27B134
ORIGINAL=0xc1F484Dee9a586c122D658B8AFE3436c2F4290be
STRATEGY=0x3110D1Eec90f0651C18e75AD37711A8777342504

python3 - <<'PY'
from pathlib import Path
root = Path("deployments/yearn-v311")
for name in ("factory", "original", "strategy"):
    text = (root / f"{name}.runtime.hex").read_text().strip()
    if not text.startswith("0x") or len(text) < 4:
        raise SystemExit(f"FAIL: {name}.runtime.hex is not bytecode")
print("reference runtime files present")
PY

compare_live() {
  local chain="$1" rpc="$2" name="$3" addr="$4" file="$5"
  local live ref
  live="$(cast code "$addr" --rpc-url "$rpc" | tr '[:upper:]' '[:lower:]')"
  ref="$(tr -d '\n' < "$file" | tr '[:upper:]' '[:lower:]')"
  local hash
  hash="$(cast keccak "$live")"
  if [[ "$live" != "$ref" ]]; then
    echo "FAIL chain=$chain contract=$name address=$addr match=no"
    exit 1
  fi
  echo "chain=$chain contract=$name address=$addr codehash=$hash match=yes"
}

echo "===== live reference chains ====="
compare_live 1 "${ETH_RPC_URL:-https://ethereum.publicnode.com}" VaultFactory "$FACTORY" deployments/yearn-v311/factory.runtime.hex
compare_live 1 "${ETH_RPC_URL:-https://ethereum.publicnode.com}" VaultOriginal "$ORIGINAL" deployments/yearn-v311/original.runtime.hex
compare_live 1 "${ETH_RPC_URL:-https://ethereum.publicnode.com}" TokenizedStrategy "$STRATEGY" deployments/yearn-v311/strategy.runtime.hex
compare_live 8453 "${BASE_RPC_URL:-https://base.publicnode.com}" VaultFactory "$FACTORY" deployments/yearn-v311/factory.runtime.hex
compare_live 8453 "${BASE_RPC_URL:-https://base.publicnode.com}" VaultOriginal "$ORIGINAL" deployments/yearn-v311/original.runtime.hex
compare_live 8453 "${BASE_RPC_URL:-https://base.publicnode.com}" TokenizedStrategy "$STRATEGY" deployments/yearn-v311/strategy.runtime.hex
compare_live 42161 "${ARBITRUM_RPC_URL:-https://arb1.arbitrum.io/rpc}" VaultFactory "$FACTORY" deployments/yearn-v311/factory.runtime.hex
compare_live 42161 "${ARBITRUM_RPC_URL:-https://arb1.arbitrum.io/rpc}" VaultOriginal "$ORIGINAL" deployments/yearn-v311/original.runtime.hex
compare_live 42161 "${ARBITRUM_RPC_URL:-https://arb1.arbitrum.io/rpc}" TokenizedStrategy "$STRATEGY" deployments/yearn-v311/strategy.runtime.hex
compare_live 43114 "${AVALANCHE_RPC_URL:-https://avalanche-c-chain-rpc.publicnode.com}" VaultFactory "$FACTORY" deployments/yearn-v311/factory.runtime.hex
compare_live 43114 "${AVALANCHE_RPC_URL:-https://avalanche-c-chain-rpc.publicnode.com}" VaultOriginal "$ORIGINAL" deployments/yearn-v311/original.runtime.hex
compare_live 43114 "${AVALANCHE_RPC_URL:-https://avalanche-c-chain-rpc.publicnode.com}" TokenizedStrategy "$STRATEGY" deployments/yearn-v311/strategy.runtime.hex

echo "===== Optimism fork deploy ====="
VERIYIELD_CHAIN_ID=10 forge script script/VerifyYearnV311.s.sol --tc VerifyYearnV311 -vv
echo "===== Polygon fork deploy ====="
VERIYIELD_CHAIN_ID=137 forge script script/VerifyYearnV311.s.sol --tc VerifyYearnV311 -vv
echo "byte-for-byte match; no broadcast"
