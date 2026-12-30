#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$ROOT/../.." && pwd)"
export PATH="${HOME}/.local/bin:${HOME}/.local/share/solana/install/active_release/bin:${PATH}"
VAULT_TEST_ADMIN=1 "$ROOT/scripts/build.sh"
cd "$ROOT"
cargo test -p veriyield-vault --lib
cd "$REPO"
node --import ./tests/esm-loader.mjs --test tests/vault/vaultFork.test.mjs tests/vault/vaultSimulate.test.mjs
node --import ./tests/esm-loader.mjs --test tests/vaultIx.test.mjs tests/vault/vaultDevnetPins.test.mjs
# Restore the mainnet test binary after the devnet pin build.
VAULT_TEST_ADMIN=1 "$ROOT/scripts/build.sh"
node -e "const built=require('./programs/veriyield-vault/target/idl/veriyield_vault.json'); const fixture=require('./tests/fixtures/vault-user-idl.json'); for (const ix of fixture.instructions) { const live=built.instructions.find((item)=>item.name===ix.name); if (!live || JSON.stringify(live.discriminator)!==JSON.stringify(ix.discriminator)) { console.error('IDL mismatch', ix.name); process.exit(1);} }"
# Leave a release binary behind so a later deploy cannot pick up the test admin hatch.
unset VAULT_TEST_ADMIN
"$ROOT/scripts/build.sh"
