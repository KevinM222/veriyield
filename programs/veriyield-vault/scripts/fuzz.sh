#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$ROOT/../.." && pwd)"
export PATH="${HOME}/.local/bin:${HOME}/.local/share/solana/install/active_release/bin:${PATH}"
VAULT_TEST_ADMIN=1 "$ROOT/scripts/build.sh"
cd "$REPO"
# Bounded sequence run. Override with FUZZ_ITERS for a longer campaign.
FUZZ_ITERS="${FUZZ_ITERS:-24}" node --import ./tests/esm-loader.mjs --test tests/vault/vaultFuzz.test.mjs
unset VAULT_TEST_ADMIN
"$ROOT/scripts/build.sh"
