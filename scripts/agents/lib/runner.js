/**
 * Shared runner controls: dry-run by default, --live to send, stop file, JSON-lines log,
 * gas floor, key loaded from a file path in an env var (never logged).
 */
import { existsSync, readFileSync, appendFileSync, writeFileSync, mkdirSync, openSync, closeSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { privateKeyToAccount } from 'viem/accounts';

export const DEFAULT_STATE_DIR_NAME = '.veriyield-testnet';

export function defaultStateDir(env = process.env) {
  if (env.VERIYIELD_STATE_DIR) return env.VERIYIELD_STATE_DIR;
  return join(env.HOME || homedir(), DEFAULT_STATE_DIR_NAME);
}

const KNOWN_FLAGS = new Set(['--live', '--dry-run', '--help', '-h', '--loop', '--init-state']);

export function parseRunnerArgs(argv) {
  const out = { live: false, dryRun: false, help: false, once: true, loop: false, initState: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--private-key' || a.startsWith('--private-key=') || a === '--mnemonic') {
      throw new Error('refusing ' + a.split('=')[0] + ': pass a key file path in the env var, never a key on the command line');
    }
    if (!KNOWN_FLAGS.has(a)) throw new Error('unknown flag ' + a);
    if (a === '--live') out.live = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--loop') { out.loop = true; out.once = false; }
    else if (a === '--init-state') out.initState = true;
  }
  if (out.live && out.dryRun) throw new Error('pass only one of --live and --dry-run');
  if (out.dryRun) out.live = false;
  return out;
}

export function stopFilePresent(path) {
  return Boolean(path) && existsSync(path);
}

export function writeStopFile(path, reason) {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, (reason ?? 'halt') + '\n', { mode: 0o600 });
}

export function appendLog(path, event) {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  const line = JSON.stringify({ ...event, loggedAt: new Date().toISOString() });
  appendFileSync(path, line + '\n');
}

export function loadAccountFromEnv(env = process.env, keyFileEnv = 'VERIYIELD_AGENT_KEY_FILE') {
  const path = env[keyFileEnv];
  if (!path) return null;
  if (!existsSync(path)) throw new Error('key file path from ' + keyFileEnv + ' does not exist');
  const raw = readFileSync(path, 'utf8').trim();
  const hex = raw.startsWith('0x') ? raw : '0x' + raw;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new Error('key file does not contain a 32-byte hex key');
  return privateKeyToAccount(hex);
}

export function assertExpectedSigner(account, expected, label = 'signer') {
  if (!expected) throw new Error(label + ' is not configured; refusing to sign');
  if (!account) throw new Error('no account loaded for ' + label);
  if (account.address.toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error('loaded key address ' + account.address + ' does not match expected ' + label + ' ' + expected);
  }
  return true;
}

export function redactForLog(value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.replace(/0x[0-9a-fA-F]{64}/g, '0x[redacted]');
}

export async function checkGasFloor(publicClient, address, floorWei) {
  const bal = await publicClient.getBalance({ address });
  const floor = BigInt(floorWei);
  return { ok: bal >= floor, balance: bal, floor };
}

export function envPaths(env = process.env, cfg = {}, agent = 'agent') {
  const dir = defaultStateDir(env);
  const stopDefault = join(dir, agent === 'trading4' ? 'agent4.stop' : 'agent3b.stop');
  const logDefault = join(dir, agent === 'trading4' ? 'agent4.jsonl' : 'agent3b.jsonl');
  return {
    stateDir: dir,
    stopFile: env[cfg.stopFileEnv ?? 'VERIYIELD_AGENT_STOP_FILE'] ?? env.VERIYIELD_AGENT_STOP_FILE ?? stopDefault,
    logFile: env[cfg.logFileEnv ?? 'VERIYIELD_AGENT_LOG_FILE'] ?? env.VERIYIELD_AGENT_LOG_FILE ?? logDefault,
    lockFile: env.VERIYIELD_SIGNER_LOCK ?? cfg.lockFile ?? join(dir, 'signer.lock'),
    stateFile: env.VERIYIELD_AGENT4_STATE_FILE ?? join(dir, 'agent4-state.json'),
    keyFileEnv: cfg.keyFileEnv ?? 'VERIYIELD_AGENT_KEY_FILE',
  };
}

/**
 * Exclusive lock compatible with `flock(1)` on the same path.
 * Holds the lock until the returned release() runs.
 */
export async function acquireSignerLock(lockPath, { timeoutMs = 60_000 } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const started = Date.now();
  const tryPython = () => new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', `
import fcntl, sys
f = open(sys.argv[1], "a")
fcntl.flock(f, fcntl.LOCK_EX)
sys.stdout.write("LOCKED\\n")
sys.stdout.flush()
sys.stdin.read()
`, lockPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('signer lock timeout'));
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      buf += d.toString();
      if (buf.includes('LOCKED')) {
        clearTimeout(timer);
        resolve(async () => {
          child.stdin.end();
          await new Promise((r) => child.on('close', r));
        });
      }
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('exit', (code) => {
      if (!buf.includes('LOCKED')) {
        clearTimeout(timer);
        reject(new Error('signer lock helper exited ' + code));
      }
    });
  });
  try {
    return await tryPython();
  } catch {
    // Fallback exclusive create if python3/flock is unavailable.
    for (;;) {
      try {
        const fd = openSync(lockPath + '.excl', 'wx');
        writeSync(fd, String(process.pid));
        return async () => {
          closeSync(fd);
          try { unlinkSync(lockPath + '.excl'); } catch { /* already gone */ }
        };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        if (Date.now() - started > timeoutMs) throw new Error('signer lock timeout');
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
}

export async function withSignerLock(lockPath, fn) {
  const release = await acquireSignerLock(lockPath);
  try {
    return await fn();
  } finally {
    await release();
  }
}

export async function sendAndWait({ publicClient, wallet, account, request, stopFile, logFile, agent, chainId, type }) {
  if (stopFilePresent(stopFile)) {
    const err = new Error('stop file present');
    err.code = 'STOP';
    throw err;
  }
  const nonce = await publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' });
  const hash = await wallet.writeContract({ ...request, nonce, account });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const status = receipt.status === 'success' || receipt.status === 1 || receipt.status === '0x1' ? 1 : 0;
  appendLog(logFile, {
    type,
    agent,
    chainId,
    txHash: hash,
    blockNumber: receipt.blockNumber?.toString?.() ?? null,
    status,
    nonce,
  });
  if (status !== 1) {
    const err = new Error('transaction ' + hash + ' failed with status ' + receipt.status);
    err.receipt = receipt;
    throw err;
  }
  return { hash, receipt, status, nonce };
}

export function gasFloorFor(cfg, agent) {
  if (agent === 'trading4') return cfg.runner?.agent4GasFloorWei ?? cfg.trading?.gasFloorWei ?? '1000000000000000';
  return cfg.runner?.agent3bGasFloorWei ?? cfg.rebalancer?.gasFloorWei ?? '300000000000000';
}
