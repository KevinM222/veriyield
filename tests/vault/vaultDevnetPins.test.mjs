import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LiteSVM } from 'litesvm';
import { address } from '@solana/kit';

const MAINNET_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

function pins(overrides = {}) {
  return {
    klendProgram: 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD',
    market: '11111111111111111111111111111112',
    reserve: '11111111111111111111111111111113',
    usdcMint: '11111111111111111111111111111114',
    scopeProgram: '3Vw8Ngkh1MVJTPHthmUbmU2XKtFEkjYvJzMqrv2rh9yX',
    scopePrices: '11111111111111111111111111111115',
    farmsProgram: 'FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr',
    marketAuthority: '11111111111111111111111111111116',
    liquiditySupply: '11111111111111111111111111111117',
    collateralMint: '11111111111111111111111111111118',
    ...overrides,
  };
}

test('devnet feature build refuses mainnet pins and loads the setup config', { timeout: 180_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-devnet-pins-'));
  const mixed = join(dir, 'mixed.json');
  writeFileSync(mixed, JSON.stringify(pins({ usdcMint: MAINNET_MINT })));
  const refused = spawnSync('bash', ['programs/veriyield-vault/scripts/build.sh'], {
    encoding: 'utf8',
    env: { ...process.env, VAULT_DEVNET: '1', VAULT_DEVNET_BUILD: '1', VAULT_DEVNET_PROGRAM_ID: '11111111111111111111111111111112', VAULT_DEVNET_PINS: mixed },
  });
  assert.notEqual(refused.status, 0);
  assert.match(`${refused.stderr}\n${refused.stdout}`, /refuses mainnet/);

  const implicit = spawnSync('bash', ['programs/veriyield-vault/scripts/build.sh'], {
    encoding: 'utf8',
    env: { ...process.env, VAULT_DEVNET: '1', VAULT_DEVNET_PINS: mixed },
  });
  assert.notEqual(implicit.status, 0);
  assert.match(implicit.stderr, /unless the devnet build is explicit/);

  const missingId = spawnSync('bash', ['programs/veriyield-vault/scripts/build.sh'], {
    encoding: 'utf8',
    env: { ...process.env, VAULT_DEVNET: '1', VAULT_DEVNET_BUILD: '1', VAULT_DEVNET_PINS: mixed },
  });
  assert.notEqual(missingId.status, 0);
  assert.match(missingId.stderr, /VAULT_DEVNET_PROGRAM_ID/);

  const release = spawnSync('bash', ['programs/veriyield-vault/scripts/build.sh'], {
    encoding: 'utf8',
    env: { ...process.env, VAULT_DEVNET: '1', VAULT_DEVNET_BUILD: '1', VAULT_RELEASE: '1', VAULT_DEVNET_PROGRAM_ID: '11111111111111111111111111111112', VAULT_DEVNET_PINS: mixed },
  });
  assert.notEqual(release.status, 0);
  assert.match(release.stderr, /release build refuses the devnet feature/);

  const config = join(dir, 'devnet-pins.json');
  writeFileSync(config, JSON.stringify(pins()));
  const built = spawnSync('bash', ['programs/veriyield-vault/scripts/build.sh'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      VAULT_DEVNET: '1',
      VAULT_DEVNET_BUILD: '1',
      VAULT_TEST_ADMIN: '1',
      VAULT_DEVNET_PROGRAM_ID: '11111111111111111111111111111112',
      VAULT_DEVNET_PINS: config,
    },
  });
  assert.equal(built.status, 0, built.stderr || built.stdout);
  const idl = JSON.parse(readFileSync('programs/veriyield-vault/target/idl/veriyield_vault.json', 'utf8'));
  assert.equal(idl.instructions.some((ix) => ix.name === 'devnet_set_rebalance_limits'), true);
  assert.equal(idl.address, '11111111111111111111111111111112');
  const svm = new LiteSVM();
  svm.addProgram(address('11111111111111111111111111111112'), readFileSync('programs/veriyield-vault/target/deploy/veriyield_vault.so'));
  assert.equal(Boolean(svm.getAccount(address('11111111111111111111111111111112'))), true);
});
