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
anchor_version="$(anchor --version | awk '{print $2}')"
if [[ "$anchor_version" != "1.2.2" ]]; then
  echo "anchor 1.2.2 is required, found ${anchor_version}" >&2
  exit 1
fi
rust_version="$(rustc --version | awk '{print $2}')"
if [[ "$rust_version" != "1.89.0" ]]; then
  echo "rust 1.89.0 is required, found ${rust_version}" >&2
  exit 1
fi
platform_tools="$(cargo-build-sbf --version | sed -n 's/.*platform-tools v\([0-9.]*\).*/\1/p')"
if [[ "$platform_tools" != "1.54" ]]; then
  echo "host solana platform-tools v1.54 is required, found ${platform_tools:-unknown}" >&2
  exit 1
fi
echo "anchor ${anchor_version} rust ${rust_version} host platform-tools ${platform_tools}"
echo "anchor build --verifiable compiles inside the Anchor Docker image. That image pins its own platform-tools, which this script cannot read from the host. Compare the verifiable artifact hash, not a host cargo-build-sbf hash."

if [[ "${VAULT_DEVNET:-}" == "1" || "${VAULT_TEST_ADMIN:-}" == "1" ]]; then
  echo "verifiable build refuses the devnet feature and the test admin hatch" >&2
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
