/**
 * Shared runner controls: dry-run by default, --live to send, stop file, JSON-lines log,
 * gas floor, key loaded from a file path in an env var (never logged).
 */
import { existsSync, readFileSync, appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';

export function parseRunnerArgs(argv) {
  const out = { live: false, help: false, once: true, loop: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--live') out.live = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--loop') { out.loop = true; out.once = false; }
    else if (a === '--dry-run') out.live = false;
    else if (a === '--private-key' || a.startsWith('--private-key=') || a === '--mnemonic') {
      throw new Error('refusing ' + a.split('=')[0] + ': pass a key file path in the env var, never a key on the command line');
    }
  }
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

export function redactForLog(value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.replace(/0x[0-9a-fA-F]{64}/g, '0x[redacted]');
}

export async function checkGasFloor(publicClient, address, floorWei) {
  const bal = await publicClient.getBalance({ address });
  const floor = BigInt(floorWei);
  return { ok: bal >= floor, balance: bal, floor };
}

export function envPaths(env = process.env, cfg = {}) {
  return {
    stopFile: env[cfg.stopFileEnv ?? 'VERIYIELD_AGENT_STOP_FILE'] ?? env.VERIYIELD_AGENT_STOP_FILE ?? null,
    logFile: env[cfg.logFileEnv ?? 'VERIYIELD_AGENT_LOG_FILE'] ?? env.VERIYIELD_AGENT_LOG_FILE ?? null,
    keyFileEnv: cfg.keyFileEnv ?? 'VERIYIELD_AGENT_KEY_FILE',
  };
}
