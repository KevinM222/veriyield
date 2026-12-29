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
if [[ "${VAULT_TEST_ADMIN:-}" == "1" ]]; then
  FEATURE_ARGS=(-- --features insecure-test-admin)
fi
if command -v anchor >/dev/null 2>&1; then
  anchor build "${FEATURE_ARGS[@]}"
else
  cargo-build-sbf --manifest-path programs/veriyield-vault/Cargo.toml --sbf-out-dir target/deploy "${FEATURE_ARGS[@]}"
fi
test -f target/deploy/veriyield_vault.so
test -f target/idl/veriyield_vault.json
