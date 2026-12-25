import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';

const WALLET = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';
const RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
const WASM_NAME = 'orca_whirlpools_core_js_bindings_bg.wasm';
const ROOT = process.cwd();

function built() {
  return existsSync(join(ROOT, '.next', 'BUILD_ID'));
}

function serverFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) serverFiles(path, out);
    else out.push(path);
  }
  return out;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function startMockRpc() {
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let parsed = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        parsed = {};
      }
      const reply = (id) => ({ jsonrpc: '2.0', id: id ?? 1, result: 1 });
      const body = Array.isArray(parsed) ? parsed.map((item) => reply(item?.id)) : reply(parsed?.id);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function waitFor(url, child) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`next start exited ${child.exitCode}`);
    try {
      const response = await fetch(url);
      if (response.ok || response.status === 404) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timed out waiting for ${url}`);
}

test('rpc-websockets CJS cannot require the ESM uuid build under strict require', () => {
  const result = spawnSyncSafe();
  assert.equal(result.status === 0, false, result.stderr || result.stdout);
  assert.equal((result.stderr || result.stdout).includes('require() of ES Module'), true);
  assert.equal((result.stderr || result.stdout).includes('uuid/dist-node/index.js'), true);
});

function spawnSyncSafe() {
  return spawnSync(process.execPath, ['--no-experimental-require-module', '-e', "require('rpc-websockets')"], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

test('the production server build can load the Kamino SDK wasm', { timeout: 120_000 }, async (t) => {
  if (!built()) {
    t.skip('next build output is missing');
    return;
  }

  const files = serverFiles(join(ROOT, '.next', 'server'));
  const bundledLoader = files.filter((path) => path.endsWith('.js')).some((path) => {
    const text = readFileSync(path, 'utf8');
    return text.includes(`join(__dirname,"${WASM_NAME}")`) || text.includes(`join(__dirname, "${WASM_NAME}")`);
  });
  const wasmBesideChunk = files.some((path) => path.endsWith(WASM_NAME));
  assert.equal(
    bundledLoader && !wasmBesideChunk,
    false,
    'bundled Orca wasm loader is missing the .wasm file beside the server chunk',
  );
  assert.equal(
    existsSync(join(ROOT, 'node_modules', '@orca-so', 'whirlpools-core', 'dist', 'nodejs', WASM_NAME)),
    true,
  );

  const required = JSON.parse(readFileSync(join(ROOT, '.next', 'required-server-files.json'), 'utf8'));
  assert.deepEqual(required.config.serverExternalPackages, ['@orca-so/whirlpools-core']);

  for (const route of ['kamino-positions', 'kamino-simulate']) {
    const routeSource = readFileSync(join(ROOT, '.next', 'server', 'app', 'api', route, 'route.js'), 'utf8');
    assert.equal(routeSource.includes('require("@kamino-finance/klend-sdk")'), false, route);
    assert.equal(routeSource.includes('require("rpc-websockets")'), false, route);
    assert.equal(routeSource.includes('require("uuid")'), false, route);
    assert.equal(routeSource.includes('require("@orca-so/whirlpools-core")'), true, route);
    const nft = JSON.parse(readFileSync(join(ROOT, '.next', 'server', 'app', 'api', route, 'route.js.nft.json'), 'utf8'));
    const traced = nft.files.join('\n');
    assert.equal(traced.includes(`@orca-so/whirlpools-core/dist/nodejs/${WASM_NAME}`), true, route);
    assert.equal(traced.includes('rpc-websockets/dist/index.cjs'), false, route);
    assert.equal(traced.includes('rpc-websockets/node_modules/uuid/dist-node/index.js'), false, route);
  }

  const serverJs = files.filter((path) => path.endsWith('.js'));
  for (const path of serverJs) {
    const text = readFileSync(path, 'utf8');
    assert.equal(text.includes('require("rpc-websockets")'), false, path);
    assert.equal(text.includes('require("@kamino-finance/klend-sdk")'), false, path);
  }

  const rpc = await startMockRpc();
  const rpcPort = rpc.address().port;
  const port = await freePort();
  const child = spawn(join(ROOT, 'node_modules', '.bin', 'next'), ['start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      NEXT_PUBLIC_WC_PROJECT_ID: process.env.NEXT_PUBLIC_WC_PROJECT_ID || 'placeholder',
      SOLANA_RPC_PROXY_SECRET: 's'.repeat(32),
      SOLANA_RPC_URL: `http://127.0.0.1:${rpcPort}`,
      SOLANA_SIM_RPC_URL: `http://127.0.0.1:${rpcPort}`,
      VERCEL_ENV: 'development',
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--no-experimental-require-module'].filter(Boolean).join(' '),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  const remember = (chunk) => {
    logs = (logs + chunk.toString()).slice(-8000);
  };
  child.stdout.on('data', remember);
  child.stderr.on('data', remember);

  try {
    const origin = `http://127.0.0.1:${port}`;
    await waitFor(`${origin}/solana`, child);
    const session = await fetch(`${origin}/api/solana-rpc?wallet=${encodeURIComponent(WALLET)}`, {
      headers: {
        origin,
        'sec-fetch-site': 'same-origin',
      },
    });
    assert.equal(session.status, 200);
    const cookies = session.headers.getSetCookie();
    const cookieHeader = cookies.map((cookie) => cookie.split(';')[0]).join('; ');
    assert.equal(cookieHeader.includes('veriyield_solana_rpc='), true);

    const positions = await fetch(`${origin}/api/kamino-positions?wallet=${encodeURIComponent(WALLET)}`, {
      headers: {
        origin,
        'sec-fetch-site': 'same-origin',
        cookie: cookieHeader,
      },
    });
    const simulate = await fetch(`${origin}/api/kamino-simulate`, {
      method: 'POST',
      headers: {
        origin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        cookie: cookieHeader,
      },
      body: JSON.stringify({ wallet: WALLET, action: 'deposit', reserve: RESERVE, amount: '1' }),
    });

    assert.equal(logs.includes(WASM_NAME), false, logs);
    assert.equal(logs.includes('ENOENT'), false, logs);
    assert.equal(logs.includes('require() of ES Module'), false, logs);
    assert.equal(logs.includes('ERR_REQUIRE_ESM'), false, logs);
    // A no-op RPC cannot load the Kamino market, so 503 is still possible.
    // The wasm/SDK load failure is the missing-file crash this check rejects.
    assert.equal([200, 400, 503].includes(positions.status), true, `positions ${positions.status}`);
    assert.equal([200, 400, 503].includes(simulate.status), true, `simulate ${simulate.status}`);
    assert.notEqual(positions.status, 403);
    assert.notEqual(simulate.status, 403);
  } finally {
    child.stdout.destroy();
    child.stderr.destroy();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await new Promise((resolve) => rpc.close(resolve));
  }
});
