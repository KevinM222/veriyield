import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

function run(script, args, env) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('upgrade authority script refuses --final and a mismatched vault', () => {
  const refused = run('scripts/transfer-upgrade-authority.mjs', ['--final'], {
    SOLANA_CLUSTER: 'devnet',
  });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /--final/);

  const missing = run('scripts/transfer-upgrade-authority.mjs', [], {});
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /SOLANA_CLUSTER/);
});

test('squads setup refuses duplicate members and a missing cluster', () => {
  const missing = run('scripts/squads-setup.mjs', [], {});
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /SOLANA_CLUSTER/);

  const dup = run('scripts/squads-setup.mjs', [], {
    SOLANA_CLUSTER: 'devnet',
    SOLANA_RPC_URL: 'http://127.0.0.1:8899',
    SQUADS_MEMBER_1: '11111111111111111111111111111111',
    SQUADS_MEMBER_2: '11111111111111111111111111111111',
    SQUADS_MEMBER_3: '11111111111111111111111111111112',
    SQUADS_CREATE_KEY: '11111111111111111111111111111113',
    SQUADS_CREATOR: '11111111111111111111111111111114',
  });
  assert.notEqual(dup.status, 0);
  assert.match(dup.stderr, /distinct/);
});
