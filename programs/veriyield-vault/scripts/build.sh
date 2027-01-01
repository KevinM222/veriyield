#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="${HOME}/.local/bin:${HOME}/.local/share/solana/install/active_release/bin:${PATH}"
cd "$ROOT"
if [[ -f keys/program-keypair.json ]]; then
  mkdir -p target/deploy
  cp keys/program-keypair.json target/deploy/veriyield_vault-keypair.json
fi
FEATURE_ARGS=()
FEATURES=()
if [[ "${VAULT_TEST_ADMIN:-}" == "1" ]]; then
  FEATURES+=(insecure-test-admin)
fi
if [[ "${VAULT_DEVNET:-}" == "1" ]]; then
  if [[ "${VAULT_DEVNET_BUILD:-}" != "1" ]]; then
    echo "build refuses VAULT_DEVNET=1 unless the devnet build is explicit" >&2
    exit 1
  fi
  if [[ "${VAULT_RELEASE:-}" == "1" ]]; then
    echo "release build refuses the devnet feature" >&2
    exit 1
  fi
  if [[ -z "${VAULT_DEVNET_PROGRAM_ID:-}" ]]; then
    echo "devnet build requires VAULT_DEVNET_PROGRAM_ID" >&2
    exit 1
  fi
  FEATURES+=(devnet)
fi
if [[ "${VAULT_MAINNET:-}" == "1" && "${VAULT_DEVNET:-}" == "1" ]]; then
  echo "build refuses mixed mainnet and devnet pins" >&2
  exit 1
fi
if ((${#FEATURES[@]})); then
  FEATURE_CSV=$(IFS=,; echo "${FEATURES[*]}")
  FEATURE_ARGS=(-- --features "$FEATURE_CSV")
fi
if command -v anchor >/dev/null 2>&1; then
  anchor build "${FEATURE_ARGS[@]}"
else
  cargo-build-sbf --manifest-path programs/veriyield-vault/Cargo.toml --sbf-out-dir target/deploy "${FEATURE_ARGS[@]}"
fi
test -f target/deploy/veriyield_vault.so
test -f target/idl/veriyield_vault.json
