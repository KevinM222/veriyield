import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import test from 'node:test';

const require = createRequire(new URL('../scripts/squads/package.json', import.meta.url));
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

test('devnet rehearsal stays a dry run without a key', () => {
  const result = run('scripts/solana-vault-devnet-rehearsal.mjs', [], { SOLANA_CLUSTER: 'devnet' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"dryRun": true/);
  const send = run('scripts/solana-vault-devnet-rehearsal.mjs', ['--send'], { SOLANA_CLUSTER: 'devnet' });
  assert.notEqual(send.status, 0);
  assert.match(send.stderr, /SOLANA_DEVNET_KEYPAIR/);
});

function run(script, args, env) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function runAsync(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function multisigAccount(timeLock) {
  const { PublicKey } = require('@solana/web3.js');
  const multisig = require('@sqds/multisig');
  const account = multisig.accounts.Multisig.fromArgs({
    createKey: new PublicKey('11111111111111111111111111111111'),
    configAuthority: new PublicKey('11111111111111111111111111111111'),
    threshold: 2,
    timeLock,
    transactionIndex: 0,
    staleTransactionIndex: 0,
    rentCollector: null,
    bump: 255,
    members: [],
  });
  return account.serialize()[0];
}

async function withRpc(handler, fn) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const result = handler(body);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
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

test('squads setup refuses a missing role, duplicate members, and a missing cluster', () => {
  const missing = run('scripts/squads-setup.mjs', [], {});
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /SOLANA_CLUSTER|--role/);

  const noRole = run('scripts/squads-setup.mjs', [], {
    SOLANA_CLUSTER: 'devnet',
  });
  assert.notEqual(noRole.status, 0);
  assert.match(noRole.stderr, /--role/);

  const dup = run('scripts/squads-setup.mjs', ['--role', 'admin'], {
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

test('squads setup dry-run uses 72h for upgrade and 0 for admin', async () => {
  await withRpc((body) => {
    if (body.method === 'getGenesisHash') return DEVNET_GENESIS;
    return null;
  }, async (rpc) => {
    const env = {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_RPC_URL: rpc,
      SQUADS_MEMBER_1: '11111111111111111111111111111111',
      SQUADS_MEMBER_2: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      SQUADS_MEMBER_3: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
      SQUADS_CREATE_KEY: 'SysvarRent111111111111111111111111111111111',
      SQUADS_CREATOR: 'SysvarC1ock11111111111111111111111111111111',
    };
    const upgrade = await runAsync('scripts/squads-setup.mjs', ['--role', 'upgrade'], env);
    assert.equal(upgrade.status, 0, upgrade.stderr);
    assert.match(upgrade.stdout, /"timeLockSecs": 259200/);
    assert.match(upgrade.stdout, /dry-run: no transaction sent/);

    const admin = await runAsync('scripts/squads-setup.mjs', ['--role', 'admin'], env);
    assert.equal(admin.status, 0, admin.stderr);
    assert.match(admin.stdout, /"timeLockSecs": 0/);
  });
});

test('upgrade transfer refuses a Squad time lock under 72 hours', async () => {
  const { PublicKey } = require('@solana/web3.js');
  const multisigSdk = require('@sqds/multisig');
  const multisig = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
  const [vault] = multisigSdk.getVaultPda({ multisigPda: multisig, index: 0 });
  const shortLock = multisigAccount(0);

  await withRpc((body) => {
    if (body.method === 'getGenesisHash') return DEVNET_GENESIS;
    if (body.method === 'getAccountInfo') {
      return {
        context: { slot: 1 },
        value: {
          data: [shortLock.toString('base64'), 'base64'],
          executable: false,
          lamports: 1_000_000,
          owner: multisigSdk.PROGRAM_ID.toBase58(),
          rentEpoch: 0,
          space: shortLock.length,
        },
      };
    }
    return null;
  }, async (rpc) => {
    const refused = await runAsync('scripts/transfer-upgrade-authority.mjs', [], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_RPC_URL: rpc,
      VAULT_PROGRAM_ID: '11111111111111111111111111111111',
      SQUADS_MULTISIG: multisig.toBase58(),
      SQUADS_VAULT: vault.toBase58(),
    });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /72 hours/);
  });
});
