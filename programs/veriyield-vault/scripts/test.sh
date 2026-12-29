#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$ROOT/../.." && pwd)"
export PATH="${HOME}/.local/bin:${HOME}/.local/share/solana/install/active_release/bin:${PATH}"
"$ROOT/scripts/build.sh"
cd "$ROOT"
cargo test -p veriyield-vault --lib
cd "$REPO"
node --import ./tests/esm-loader.mjs --test tests/vault/vaultFork.test.mjs
