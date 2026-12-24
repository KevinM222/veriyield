// Optional Surfpool helper. Default npm test never imports this file.
// The runner skips cleanly when neither the npm package nor a local binary exists.

import { spawnSync } from 'node:child_process';

export async function loadSurfpool() {
  try {
    return await import('@solana/surfpool');
  } catch {
    // The optional package is not installed.
  }
  const probe = spawnSync('surfpool', ['--version'], { encoding: 'utf8' });
  if (probe.status === 0) {
    return { cli: true, version: String(probe.stdout || probe.stderr || '').trim() };
  }
  return null;
}
