import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ADDR = /^0x[0-9a-fA-F]{40}$/;

function envAddr(name, fallback) {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  if (v === 'null') return null;
  if (!ADDR.test(v)) throw new Error(name + ' must be a 0x address or null');
  return v;
}

export function loadAgentConfig(path = join(here, '..', 'config.json')) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Agent 4 and the trading daily report. Keeper and 3B keep loadAgentConfig(). */
export function loadStandinConfig(path = join(here, '..', 'config.json')) {
  const cfg = loadAgentConfig(path);
  const standin = cfg.profiles?.standin;
  if (!standin?.wantToken || !standin?.pool) throw new Error('standin profile is missing wantToken or pool');
  const vault = envAddr('VERIYIELD_STANDIN_VAULT', standin.vault ?? null);
  const tradingStrategy = envAddr('VERIYIELD_TRADING_STRATEGY', standin.tradingStrategy ?? null);
  const traderSigner = envAddr('VERIYIELD_TRADER_SIGNER', standin.traderSigner ?? null);
  return {
    ...cfg,
    profile: 'standin',
    v1Vault: cfg.vault,
    vault,
    tradingVault: vault,
    tradingStrategy,
    wantToken: standin.wantToken,
    weth: standin.wantToken,
    ethUsdFeed: standin.priceFeed ?? cfg.ethUsdFeed,
    uniswap: {
      ...cfg.uniswap,
      poolFee: standin.poolFee ?? 500,
      standinPool: standin.pool,
    },
    activity: {
      ...cfg.activity,
      traderSigner,
    },
    trading: {
      ...cfg.trading,
      maxSlippageBps: Math.min(cfg.trading.maxSlippageBps, standin.maxSlippageBps ?? 100),
      hardDrawdownBps: Math.min(cfg.trading.hardDrawdownBps, standin.maxDrawdownBps ?? 500),
      maxTradeUsdc: standin.maxTradeUsdc ?? '150000000',
      cooldownSeconds: Math.max(cfg.trading.cooldownSeconds ?? 0, standin.cooldownSeconds ?? 900),
    },
    standin,
  };
}

export function repoRoot() {
  return join(here, '..', '..', '..');
}
