import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function loadAgentConfig(path = join(here, '..', 'config.json')) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function repoRoot() {
  return join(here, '..', '..', '..');
}
