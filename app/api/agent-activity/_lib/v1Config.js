import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import manifest from '../../../../contracts/deployments/base-sepolia.json';

const cfgPath = join(process.cwd(), 'scripts/agents/config.json');

export function loadAgentsConfig() {
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  const vault = String(manifest.vault).toLowerCase();
  if (vault !== String(cfg.vault).toLowerCase()) throw new Error('agents config vault drifted from deployments/base-sepolia.json');
  if (String(manifest.strategy).toLowerCase() !== String(cfg.aaveStrategy).toLowerCase()) throw new Error('agents config strategy drifted from the v1 manifest');
  if (String(manifest.allocatorGuard).toLowerCase() !== String(cfg.guard).toLowerCase()) throw new Error('agents config guard drifted from the v1 manifest');
  if (String(manifest.reporter).toLowerCase() !== String(cfg.reporter).toLowerCase()) throw new Error('agents config reporter drifted from the v1 manifest');
  return cfg;
}

export const V1_MANIFEST = manifest;
