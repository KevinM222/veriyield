#!/usr/bin/env bash
# Reproducible vault build. Does not deploy.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="${HOME}/.local/bin:${HOME}/.local/share/solana/install/active_release/bin:${PATH}"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is required for anchor build --verifiable" >&2
  exit 1
fi
if ! command -v anchor >/dev/null 2>&1; then
  echo "anchor 1.2.2 is required" >&2
  exit 1
fi

anchor build --verifiable
test -f target/deploy/veriyield_vault.so
test -f target/verifiable/veriyield_vault.so

if command -v solana-verify >/dev/null 2>&1; then
  solana-verify get-executable-hash target/verifiable/veriyield_vault.so
else
  echo "solana-verify is not installed; compare target/verifiable/veriyield_vault.so after installing it"
fi
