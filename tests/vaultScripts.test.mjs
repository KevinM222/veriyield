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
    const { symlinkSync, unlinkSync } = await import('node:fs');
    const linkPath = join(dir, 'program-link.json');
    const inRepoTarget = 'programs/veriyield-vault/keys/program-keypair.json';
    fs.mkdirSync('programs/veriyield-vault/keys', { recursive: true });
    fs.writeFileSync(inRepoTarget, fs.readFileSync(programKeyPath));
    symlinkSync(join(process.cwd(), inRepoTarget), linkPath);
    let linked;
    try {
      linked = await runAsync('scripts/solana-vault-devnet-setup.mjs', [], {
        SOLANA_CLUSTER: 'devnet',
        SOLANA_DEVNET_KEYPAIR: keyPath,
        SOLANA_DEVNET_PROGRAM_KEYPAIR: linkPath,
        SOLANA_RPC_URL: `http://127.0.0.1:${okPort}`,
      });
    } finally {
      try { unlinkSync(linkPath); } catch {}
      fs.rmSync(inRepoTarget, { force: true });
    }
    assert.notEqual(linked.status, 0);
    assert.match(linked.stderr, /outside the repo/);
    assert.doesNotMatch(linked.stderr, /\n\s+at /);
  } finally {
    okServer.close();
  }
});

function vaultAccountBytes({ paused, keeper, lastRebalanceTs = 0 }) {
  const { PublicKey } = require('@solana/web3.js');
  const buf = Buffer.alloc(320);
  buf[208] = paused ? 1 : 0;
  new PublicKey(keeper).toBuffer().copy(buf, 214);
  buf.writeBigInt64LE(BigInt(lastRebalanceTs), 278);
  return buf;
}

function followupIdl(programId) {
  return {
    address: programId,
    instructions: [
      { name: 'devnet_set_rebalance_limits', discriminator: [1, 1, 1, 1, 1, 1, 1, 1], accounts: [] },
      {
        name: 'execute_config',
        discriminator: [2, 2, 2, 2, 2, 2, 2, 2],
        accounts: [
          { name: 'admin', signer: true, writable: true },
          { name: 'vault', writable: true },
          { name: 'proposal', writable: true },
          { name: 'admin_multisig' },
        ],
      },
      {
        name: 'keeper_rebalance',
        discriminator: [158, 65, 87, 10, 252, 92, 9, 169],
        accounts: [{ name: 'caller', signer: true }],
      },
    ],
  };
}

test('follow-up plans the four idempotent sequences from vault state', async () => {
  const { planFollowUp, UNPAUSE_ETA, KEEPER_ETA } = await import('../scripts/solana-vault-devnet-followup.mjs');
  const payer = 'Payer111111111111111111111111111111111111111';
  const other = 'Other111111111111111111111111111111111111111';
  const afterBoth = KEEPER_ETA + 10;

  const fresh = planFollowUp({
    now: afterBoth,
    paused: true,
    keeper: other,
    payer,
    unpauseProposalExists: true,
    keeperProposalExists: true,
    keeperInvestDone: false,
    keeperDivestDone: false,
  });
  assert.equal(fresh.error, undefined);
  assert.deepEqual(fresh.sends, [
    'execute unpause',
    'execute keeper',
    'keeper-signed invest',
    'keeper-signed divest',
  ]);

  const afterUnpause = planFollowUp({
    now: afterBoth,
    paused: false,
    keeper: other,
    payer,
    unpauseProposalExists: false,
    keeperProposalExists: true,
    keeperInvestDone: false,
    keeperDivestDone: false,
  });
  assert.equal(afterUnpause.error, undefined);
  assert.deepEqual(afterUnpause.sends, [
    'execute keeper',
    'keeper-signed invest',
    'keeper-signed divest',
  ]);
  assert.ok(afterUnpause.steps.includes('skip unpause'));

  const done = planFollowUp({
    now: afterBoth,
    paused: false,
    keeper: payer,
    payer,
    unpauseProposalExists: false,
    keeperProposalExists: false,
    keeperInvestDone: true,
    keeperDivestDone: true,
  });
  assert.equal(done.error, undefined);
  assert.deepEqual(done.sends, []);

  const missing = planFollowUp({
    now: UNPAUSE_ETA + 10,
    paused: true,
    keeper: other,
    payer,
    unpauseProposalExists: false,
    keeperProposalExists: true,
    keeperInvestDone: false,
    keeperDivestDone: false,
  });
  assert.match(missing.error, /unpause proposal is missing and the vault is still paused/);
});

test('follow-up send path skips completed steps and refuses a missing paused proposal', async () => {
  if (!squadsDepsReady()) {
    assert.fail('squads dependencies are required for the follow-up script test');
  }
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { PublicKey } = require('@solana/web3.js');
  const dir = mkdtempSync(join(tmpdir(), 'vault-followup-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.config/veriyield-devnet'), { recursive: true });
  const payer = require('@solana/web3.js').Keypair.generate();
  const member2 = require('@solana/web3.js').Keypair.generate();
  const keyPath = join(dir, 'devnet-key.json');
  writeFileSync(keyPath, JSON.stringify(Array.from(payer.secretKey)));
  writeFileSync(join(home, '.config/veriyield-devnet/member-2.json'), JSON.stringify(Array.from(member2.secretKey)));
  const programId = require('@solana/web3.js').Keypair.generate().publicKey;
  const mint = require('@solana/web3.js').Keypair.generate().publicKey;
  const vault = PublicKey.findProgramAddressSync([Buffer.from('vault'), mint.toBuffer()], programId)[0];
  const unpauseProposal = PublicKey.findProgramAddressSync(
    [Buffer.from('proposal'), vault.toBuffer(), Buffer.from([4])],
    programId,
  )[0];
  const idlPath = join(dir, 'followup-idl.json');
  writeFileSync(idlPath, JSON.stringify(followupIdl(programId.toBase58())));
  const cfg = {
    programId: programId.toBase58(),
    vault: vault.toBase58(),
    mint: mint.toBase58(),
    vaultAuthority: payer.publicKey.toBase58(),
    vaultUsdc: payer.publicKey.toBase58(),
    vaultCtoken: payer.publicKey.toBase58(),
    scopeTwaps: payer.publicKey.toBase58(),
    adminSquad: {
      vaultPda: payer.publicKey.toBase58(),
      multisigPda: member2.publicKey.toBase58(),
    },
    pins: {
      scopePrices: payer.publicKey.toBase58(),
      klendProgram: payer.publicKey.toBase58(),
      reserve: payer.publicKey.toBase58(),
      market: payer.publicKey.toBase58(),
      marketAuthority: payer.publicKey.toBase58(),
      liquiditySupply: payer.publicKey.toBase58(),
      collateralMint: payer.publicKey.toBase58(),
    },
  };
  writeFileSync(join(home, '.config/veriyield-devnet/devnet-rehearsal.json'), JSON.stringify(cfg));

  const sends = [];
  let paused = false;
  let keeper = payer.publicKey.toBase58();
  let proposalPresent = false;
  const investSig = 'Invest1111111111111111111111111111111111111111111111111111111111';
  const divestSig = 'Divest1111111111111111111111111111111111111111111111111111111111';
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const reply = (result) => {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, result }));
      };
      if (body.method === 'getGenesisHash') return reply(DEVNET_GENESIS);
      if (body.method === 'getAccountInfo') {
        const key = body.params[0];
        if (key === vault.toBase58()) {
          return reply({
            context: { slot: 1 },
            value: {
              data: [vaultAccountBytes({ paused, keeper, lastRebalanceTs: 1_700_000_000 }).toString('base64'), 'base64'],
              executable: false,
              lamports: 1,
              owner: programId.toBase58(),
              rentEpoch: 0,
              space: 320,
            },
          });
        }
        if (proposalPresent && key === unpauseProposal.toBase58()) {
          return reply({
            context: { slot: 1 },
            value: {
              data: [Buffer.alloc(16).toString('base64'), 'base64'],
              executable: false,
              lamports: 1,
              owner: programId.toBase58(),
              rentEpoch: 0,
              space: 16,
            },
          });
        }
        return reply({ context: { slot: 1 }, value: null });
      }
      if (body.method === 'getSignaturesForAddress') {
        return reply([
          { signature: investSig, slot: 1, err: null, memo: null, blockTime: 1 },
          { signature: divestSig, slot: 1, err: null, memo: null, blockTime: 1 },
        ]);
      }
      if (body.method === 'getTransaction') {
        const signature = body.params[0];
        const direction = signature === investSig ? 0 : 1;
        const data = Buffer.concat([
          Buffer.from([158, 65, 87, 10, 252, 92, 9, 169]),
          Buffer.from([direction]),
          Buffer.alloc(8),
        ]);
        const bs58 = require('bs58');
        return reply({
          slot: 1,
          blockTime: 1,
          meta: {
            err: null,
            fee: 5000,
            preBalances: [1, 1, 1],
            postBalances: [1, 1, 1],
            logMessages: [],
            innerInstructions: [],
            preTokenBalances: [],
            postTokenBalances: [],
          },
          transaction: {
            signatures: [signature],
            message: {
              accountKeys: [payer.publicKey.toBase58(), vault.toBase58(), programId.toBase58()],
              header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
              instructions: [{
                programIdIndex: 2,
                accounts: [0, 1],
                data: bs58.encode(data),
              }],
              recentBlockhash: '11111111111111111111111111111111',
            },
          },
        });
      }
      if (body.method === 'sendTransaction' || body.method === 'sendRawTransaction') {
        sends.push(body.method);
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, error: { code: -1, message: 'test refused a send' } }));
        return;
      }
      reply(null);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const env = {
    HOME: home,
    SOLANA_CLUSTER: 'devnet',
    SOLANA_DEVNET_KEYPAIR: keyPath,
    SOLANA_RPC_URL: `http://127.0.0.1:${port}`,
    VAULT_ALLOW_SEND: '1',
    VAULT_FOLLOWUP_IDL: idlPath,
  };
  try {
    const rerun = await runAsync('scripts/solana-vault-devnet-followup.mjs', ['--send'], env);
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.match(rerun.stdout, /skip unpause/);
    assert.match(rerun.stdout, /skip keeper/);
    assert.match(rerun.stdout, /skip invest/);
    assert.match(rerun.stdout, /skip divest/);
    assert.equal(sends.length, 0, rerun.stdout + rerun.stderr);

    paused = true;
    keeper = member2.publicKey.toBase58();
    proposalPresent = false;
    const refused = await runAsync('scripts/solana-vault-devnet-followup.mjs', ['--send'], env);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /unpause proposal is missing and the vault is still paused/);
    assert.doesNotMatch(refused.stderr, /\n\s+at /);
    assert.equal(sends.length, 0);

    const mainnet = await runAsync('scripts/solana-vault-devnet-followup.mjs', ['--send'], {
      ...env,
      SOLANA_CLUSTER: 'mainnet-beta',
    });
    assert.notEqual(mainnet.status, 0);
    assert.match(mainnet.stderr, /SOLANA_CLUSTER=devnet|mainnet/);
    const ungated = await runAsync('scripts/solana-vault-devnet-followup.mjs', ['--send'], {
      ...env,
      VAULT_ALLOW_SEND: '',
    });
    assert.notEqual(ungated.status, 0);
    assert.match(ungated.stderr, /VAULT_ALLOW_SEND=1/);
  } finally {
    server.close();
  }
});

test('cap script prints a one-line refusal', async () => {
  const refused = run('scripts/solana-vault-devnet-cap.mjs', [], { SOLANA_CLUSTER: 'devnet' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /SOLANA_DEVNET_KEYPAIR/);
  const refusal = refused.stderr.split('\n').find((line) => line.includes('SOLANA_DEVNET_KEYPAIR'));
  assert.ok(refusal);
  assert.doesNotMatch(refusal, /\s+at /);
});
