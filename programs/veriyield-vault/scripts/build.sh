#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="${HOME}/.local/bin:${HOME}/.local/share/solana/install/active_release/bin:${PATH}"
cd "$ROOT"
if [[ -f keys/program-keypair.json ]]; then
  mkdir -p target/deploy
  cp keys/program-keypair.json target/deploy/veriyield_vault-keypair.json
fi
if command -v anchor >/dev/null 2>&1; then
  anchor build
else
  cargo-build-sbf --manifest-path programs/veriyield-vault/Cargo.toml --sbf-out-dir target/deploy
fi
test -f target/deploy/veriyield_vault.so
test -f target/idl/veriyield_vault.json
