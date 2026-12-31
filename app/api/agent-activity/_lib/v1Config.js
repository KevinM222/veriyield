import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import manifest from '../../../../contracts/deployments/base-sepolia.json';

const cfgPath = join(process.cwd(), 'scripts/agents/config.json');
const ADDR = /^0x[0-9a-fA-F]{40}$/;

function envAddr(name, fallback) {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  if (v === 'null') return null;
  if (!ADDR.test(v)) throw new Error(name + ' must be a 0x address or null');
  return v;
}

export function loadAgentsConfig() {
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  const vault = String(manifest.vault).toLowerCase();
  if (vault !== String(cfg.vault).toLowerCase()) throw new Error('agents config vault drifted from deployments/base-sepolia.json');
  if (String(manifest.strategy).toLowerCase() !== String(cfg.aaveStrategy).toLowerCase()) throw new Error('agents config strategy drifted from the v1 manifest');
  if (String(manifest.allocatorGuard).toLowerCase() !== String(cfg.guard).toLowerCase()) throw new Error('agents config guard drifted from the v1 manifest');
  if (String(manifest.reporter).toLowerCase() !== String(cfg.reporter).toLowerCase()) throw new Error('agents config reporter drifted from the v1 manifest');
  cfg.keeper = envAddr('VERIYIELD_KEEPER', cfg.keeper);
  const standin = cfg.profiles?.standin ?? {};
  // Keeper and 3B stay on the v1 vault. Trading4 reads the stand-in profile.
  cfg.tradingVault = envAddr('VERIYIELD_STANDIN_VAULT', standin.vault ?? null);
  cfg.tradingStrategy = envAddr('VERIYIELD_TRADING_STRATEGY', standin.tradingStrategy ?? null);
  cfg.wantToken = standin.wantToken ?? cfg.weth;
  cfg.standinPool = standin.pool ?? null;
  cfg.standinPoolFee = standin.poolFee ?? 500;
  cfg.activity = cfg.activity ?? {};
  cfg.activity.rebalancerSigner = envAddr('VERIYIELD_3B_SIGNER', cfg.activity.rebalancerSigner);
  cfg.activity.traderSigner = envAddr('VERIYIELD_TRADER_SIGNER', standin.traderSigner ?? cfg.activity.traderSigner);
  cfg.activity.keeperSigner = envAddr('VERIYIELD_KEEPER_SIGNER', cfg.activity.keeperSigner);
  return cfg;
}

export const V1_MANIFEST = manifest;
