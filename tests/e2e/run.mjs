/**
 * Build the production app and run the browser smoke tests against `next start`.
 * Vercel keeps using `next build` alone. This script is only `npm run test:e2e`.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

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

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      env,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} exited ${code}`));
    });
  });
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 60_000;
  let last = '';
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`next start exited ${child.exitCode} before it was ready. ${last}`);
    try {
      const response = await fetch(url);
      if (response.ok || response.status === 404) return;
      last = `status ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Timed out waiting for ${url}. ${last}`);
}

async function main() {
  const env = {
    ...process.env,
    NEXT_PUBLIC_WC_PROJECT_ID: process.env.NEXT_PUBLIC_WC_PROJECT_ID || 'placeholder',
  };
  if (process.env.E2E_SKIP_BUILD !== '1') {
    await run('npx', ['next', 'build'], env);
  }
  const port = Number(process.env.E2E_PORT || await freePort());
  const baseUrl = process.env.BASE_URL || `http://127.0.0.1:${port}`;
  let server = null;
  if (!process.env.BASE_URL) {
    server = spawn('npx', ['next', 'start', '-H', '127.0.0.1', '-p', String(port)], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    const remember = (chunk) => {
      logs = (logs + chunk.toString()).slice(-4000);
      process.stdout.write(chunk);
    };
    server.stdout.on('data', remember);
    server.stderr.on('data', remember);
    try {
      await waitForServer(baseUrl, server);
    } catch (error) {
      server.kill('SIGTERM');
      throw new Error(`${error.message}\n${logs}`);
    }
  }
  const testEnv = { ...env, BASE_URL: baseUrl };
  const test = spawn(process.execPath, [
    '--test',
    '--test-concurrency=1',
    '--test-force-exit',
    'tests/e2e/smoke.mjs',
    'tests/e2e/solana-mobile.mjs',
  ], { env: testEnv, stdio: 'inherit' });
  let code = 1;
  try {
    code = await new Promise((resolve, reject) => {
      test.on('error', reject);
      test.on('exit', resolve);
    });
  } finally {
    if (server && server.exitCode == null) server.kill('SIGTERM');
  }
  process.exit(code || 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
