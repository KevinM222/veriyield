import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import test from 'node:test';

const require = createRequire(new URL('../scripts/squads/package.json', import.meta.url));
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

function squadsDepsReady() {
  try {
    require.resolve('@solana/web3.js');
    require.resolve('@sqds/multisig');
    return true;
  } catch {
    const installed = spawnSync('npm', ['ci', '--prefix', 'scripts/squads', '--no-audit', '--no-fund'], {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
    });
    if (installed.status !== 0) return false;
    try {
      require.resolve('@solana/web3.js');
      require.resolve('@sqds/multisig');
      return true;
    } catch {
      return false;
    }
  }
}

test('devnet rehearsal refuses a missing key and stays a dry run', async () => {
  const missing = run('scripts/solana-vault-devnet-rehearsal.mjs', [], { SOLANA_CLUSTER: 'devnet' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /SOLANA_DEVNET_KEYPAIR/);

  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'vault-rehearsal-'));
  const keyPath = join(dir, 'devnet-key.json');
  writeFileSync(keyPath, '[]');
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: DEVNET_GENESIS }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const mainnetIdl = join(dir, 'mainnet-idl.json');
    writeFileSync(mainnetIdl, JSON.stringify({ address: 'Hg8sRWsUU5BsY2S3BJ3AwzwkesysVYjZTY6vR12QNQUL', instructions: [{ name: 'deposit' }] }));
    const refusedIdl = await runAsync('scripts/solana-vault-devnet-rehearsal.mjs', ['--send'], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${port}`,
      VAULT_ALLOW_SEND: '1',
      VAULT_REHEARSAL_IDL: mainnetIdl,
    });
    assert.notEqual(refusedIdl.status, 0);
    assert.match(refusedIdl.stderr, /devnet_set_rebalance_limits/);
    const blocked = await runAsync('scripts/solana-vault-devnet-rehearsal.mjs', ['--send'], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${port}`,
    });
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /VAULT_ALLOW_SEND=1/);
    const dry = await runAsync('scripts/solana-vault-devnet-rehearsal.mjs', [], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${port}`,
    });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /"dryRun": true/);
    const wrong = await runAsync('scripts/solana-vault-devnet-rehearsal.mjs', [], {
      SOLANA_CLUSTER: 'mainnet-beta',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${port}`,
    });
    assert.notEqual(wrong.status, 0);
  } finally {
    server.close();
  }

  const hung = createServer(() => {});
  await new Promise((resolve) => hung.listen(0, '127.0.0.1', resolve));
  const hungPort = hung.address().port;
  try {
    const timed = await runAsync('scripts/solana-vault-devnet-rehearsal.mjs', [], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${hungPort}`,
      SOLANA_GENESIS_TIMEOUT_MS: '300',
    });
    assert.notEqual(timed.status, 0);
    assert.match(timed.stderr, /TimeoutError|aborted|timeout/i);
  } finally {
    hung.closeAllConnections?.();
    hung.close();
  }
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

test('squads setup dry-run uses 72h for upgrade and 0 for admin', async (t) => {
  if (!squadsDepsReady()) {
    t.skip('scripts/squads dependencies are not installed');
    return;
  }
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

test('upgrade transfer refuses a Squad time lock under 72 hours', async (t) => {
  if (!squadsDepsReady()) {
    t.skip('scripts/squads dependencies are not installed');
    return;
  }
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

test('devnet setup refuses mainnet, a wrong genesis, and a missing key', async () => {
  const missing = run('scripts/solana-vault-devnet-setup.mjs', [], { SOLANA_CLUSTER: 'devnet' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /SOLANA_DEVNET_KEYPAIR/);

  const mainnet = run('scripts/solana-vault-devnet-setup.mjs', [], { SOLANA_CLUSTER: 'mainnet-beta' });
  assert.notEqual(mainnet.status, 0);
  assert.match(mainnet.stderr, /SOLANA_CLUSTER=devnet/);

  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'vault-devnet-setup-'));
  const keyPath = join(dir, 'devnet-key.json');
  writeFileSync(keyPath, '[]');
  const programKeyPath = join(dir, 'devnet-program.json');
  const programKey = require('@solana/web3.js').Keypair.generate();
  writeFileSync(programKeyPath, JSON.stringify(Array.from(programKey.secretKey)));
  const programId = programKey.publicKey.toBase58();
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '11111111111111111111111111111111' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const wrong = await runAsync('scripts/solana-vault-devnet-setup.mjs', [], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${port}`,
    });
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /genesis hash is not devnet/);
  } finally {
    server.close();
  }

  const okServer = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: DEVNET_GENESIS }));
  });
  await new Promise((resolve) => okServer.listen(0, '127.0.0.1', resolve));
  const okPort = okServer.address().port;
  try {
    const dry = await runAsync('scripts/solana-vault-devnet-setup.mjs', ['--send'], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${okPort}`,
    });
    assert.notEqual(dry.status, 0);
    assert.match(dry.stderr, /VAULT_ALLOW_SEND=1/);
    const allowed = await runAsync('scripts/solana-vault-devnet-setup.mjs', ['--send'], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${okPort}`,
      VAULT_ALLOW_SEND: '1',
    });
    assert.notEqual(allowed.status, 0);
    const mainnetSend = await runAsync('scripts/solana-vault-devnet-setup.mjs', ['--send'], {
      SOLANA_CLUSTER: 'mainnet-beta',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: 'https://api.mainnet-beta.solana.com',
      VAULT_ALLOW_SEND: '1',
    });
    assert.notEqual(mainnetSend.status, 0);
    assert.match(mainnetSend.stderr, /SOLANA_CLUSTER=devnet|mainnet/);
    const inRepoPath = 'programs/veriyield-vault/keys/program-keypair.json';
    const fs = await import('node:fs');
    fs.mkdirSync('programs/veriyield-vault/keys', { recursive: true });
    fs.writeFileSync(inRepoPath, fs.readFileSync(programKeyPath));
    let inRepo;
    try {
      inRepo = await runAsync('scripts/solana-vault-devnet-setup.mjs', [], {
        SOLANA_CLUSTER: 'devnet',
        SOLANA_DEVNET_KEYPAIR: keyPath,
        SOLANA_DEVNET_PROGRAM_KEYPAIR: inRepoPath,
        SOLANA_RPC_URL: `http://127.0.0.1:${okPort}`,
      });
    } finally {
      fs.rmSync(inRepoPath, { force: true });
    }
    assert.notEqual(inRepo.status, 0);
    assert.match(inRepo.stderr, /outside the repo/);
    const missingProgram = await runAsync('scripts/solana-vault-devnet-setup.mjs', [], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${okPort}`,
    });
    assert.notEqual(missingProgram.status, 0);
    assert.match(missingProgram.stderr, /SOLANA_DEVNET_PROGRAM_KEYPAIR/);
    const mismatched = await runAsync('scripts/solana-vault-devnet-setup.mjs', [], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_DEVNET_PROGRAM_KEYPAIR: programKeyPath,
      VAULT_DEVNET_PROGRAM_ID: '11111111111111111111111111111112',
      SOLANA_RPC_URL: `http://127.0.0.1:${okPort}`,
    });
    assert.notEqual(mismatched.status, 0);
    assert.match(mismatched.stderr, /does not match VAULT_DEVNET_PROGRAM_ID/);
    const plan = await runAsync('scripts/solana-vault-devnet-setup.mjs', [], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_DEVNET_PROGRAM_KEYPAIR: programKeyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${okPort}`,
    });
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /"dryRun": true/);
    assert.match(plan.stdout, /"pinsWritten": false/);
    assert.match(plan.stdout, new RegExp(programId));
    assert.match(plan.stdout, /"peakSol":/);
    const setupSource = await import('node:fs').then((fs) => fs.readFileSync('scripts/solana-vault-devnet-setup.mjs', 'utf8'));
    assert.match(setupSource, /priceType: 23/);
    assert.match(setupSource, /FixedPrice does not read a price account/);
    assert.match(setupSource, /one remaining account per token/);
    assert.match(setupSource, /buildDevnetVault\(program\);[\s\S]*signatures\.mint/);
    assert.match(setupSource, /SysvarRent111111111111111111111111111111111/);
    assert.match(setupSource, /fundAdminVault/);
    assert.match(setupSource, /resumeFromChain/);
    assert.match(setupSource, /confirmTransaction/);
    const rehearsalSource = await import('node:fs').then((fs) => fs.readFileSync('scripts/solana-vault-devnet-rehearsal.mjs', 'utf8'));
    assert.match(rehearsalSource, /confirmSig/);
    assert.match(rehearsalSource, /one remaining account per token|scopeRefreshIx|keys\.push/);
    const followup = await runAsync('scripts/solana-vault-devnet-followup.mjs', [], {
      SOLANA_CLUSTER: 'devnet',
      SOLANA_DEVNET_KEYPAIR: keyPath,
      SOLANA_RPC_URL: `http://127.0.0.1:${okPort}`,
    });
    assert.equal(followup.status, 0, followup.stderr);
    assert.match(followup.stdout, /2027-01-04T20:34:06Z/);
    assert.match(followup.stdout, /keeper-signed invest/);
  } finally {
    okServer.close();
  }
});
