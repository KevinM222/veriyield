#!/usr/bin/env bash
# Local anvil rehearsal for TestnetMigrator.
# Deploys MockUSDC, two TestnetVaults, and the migrator, mints fake USDC to
# Anvil's default accounts, migrates, and prints balances.
#
# Transactions go only to the anvil this script starts. The chain id must be
# 31337. A fork is used only as anvil's read source when a RPC env is set
# (BASE_SEPOLIA_RPC_URL, then BASE_RPC_URL, then ETH_RPC_URL). The fork URL is
# not printed and is never the transaction target.
#
# This script does not read VERIYIELD_TESTNET_PRIVATE_KEY or PRIVATE_KEY.
# It does not pass --private-key. Signing uses the published Anvil dev keys
# inside RehearseMigratorLocal.s.sol.
set -euo pipefail
cd "$(dirname "$0")/.."

unset VERIYIELD_TESTNET_PRIVATE_KEY
unset PRIVATE_KEY

PORT="${REHEARSE_PORT:-18545}"
RPC="http://127.0.0.1:${PORT}"

case "$RPC" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *)
    echo "refusing non-local RPC ${RPC}" >&2
    exit 1
    ;;
esac

fork_url=""
if [[ -n "${BASE_SEPOLIA_RPC_URL:-}" ]]; then
  fork_url="$BASE_SEPOLIA_RPC_URL"
elif [[ -n "${BASE_RPC_URL:-}" ]]; then
  fork_url="$BASE_RPC_URL"
elif [[ -n "${ETH_RPC_URL:-}" ]]; then
  fork_url="$ETH_RPC_URL"
fi

anvil_pid=""
cleanup() {
  if [[ -n "${anvil_pid}" ]]; then
    kill "${anvil_pid}" >/dev/null 2>&1 || true
    wait "${anvil_pid}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ -n "${fork_url}" ]]; then
  anvil --host 127.0.0.1 --port "${PORT}" --chain-id 31337 --fork-url "${fork_url}" \
    >/tmp/rehearse-migrator-anvil.log 2>&1 &
else
  anvil --host 127.0.0.1 --port "${PORT}" --chain-id 31337 \
    >/tmp/rehearse-migrator-anvil.log 2>&1 &
fi
anvil_pid=$!

ready=""
for _ in $(seq 1 50); do
  if cast chain-id --rpc-url "${RPC}" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.1
done
if [[ -z "${ready}" ]]; then
  echo "anvil did not start" >&2
  cat /tmp/rehearse-migrator-anvil.log >&2 || true
  exit 1
fi

chain="$(cast chain-id --rpc-url "${RPC}")"
if [[ "${chain}" != "31337" ]]; then
  echo "refusing non-local chain ${chain}" >&2
  exit 1
fi

echo "anvil chain ${chain}"
if [[ -n "${fork_url}" ]]; then
  echo "fork: yes (transactions stay on 127.0.0.1:${PORT})"
else
  echo "fork: no"
fi

forge script script/RehearseMigratorLocal.s.sol:RehearseMigratorLocal \
  --rpc-url "${RPC}" \
  --broadcast \
  -vv
