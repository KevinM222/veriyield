import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ETH_USD_FEEDS,
  STALE_AFTER_MS,
  ethUsdLine,
  feedForChain,
  networkPriceFeedLine,
  formatEthUsdPrice,
  formatUpdatedAge,
} from '../app/dashboard/_lib/chainlinkEthUsd.js';

const NOW = Date.UTC(2026, 10, 30, 22, 0, 0);

test('formats an 8-decimal Chainlink answer and never prints zero', () => {
  assert.equal(formatEthUsdPrice(165549141758n, 8), '$1,655.49');
  assert.equal(formatEthUsdPrice(0n, 8), null);
  assert.equal(formatEthUsdPrice(-1n, 8), null);
  assert.equal(formatEthUsdPrice(1n, 8), null);
});

test('marks a read older than one hour stale and keeps a fresh read live', () => {
  const fresh = formatUpdatedAge(Math.floor((NOW - 4 * 60 * 1000) / 1000), NOW);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.label, '4 min ago');
  const edge = formatUpdatedAge(Math.floor((NOW - STALE_AFTER_MS) / 1000), NOW);
  assert.equal(edge.stale, false);
  const stale = formatUpdatedAge(Math.floor((NOW - STALE_AFTER_MS - 1000) / 1000), NOW);
  assert.equal(stale.stale, true);
  assert.match(stale.label, /1h/);
});

test('line copy covers disconnected, unsupported, loading, failed, live, and stale', () => {
  assert.equal(ethUsdLine({ connected: false, chainId: 1, nowMs: NOW }).text, 'ETH/USD — connect a wallet');
  assert.equal(
    ethUsdLine({ connected: true, chainId: 999999, nowMs: NOW }).text,
    'Price feed not available on this network',
  );
  assert.equal(
    ethUsdLine({ connected: true, chainId: 1, answer: null, decimals: null, failed: false, nowMs: NOW }).text,
    'ETH/USD …',
  );
  assert.equal(
    ethUsdLine({ connected: true, chainId: 1, answer: 0n, decimals: 8, failed: true, nowMs: NOW }).text,
    'ETH/USD unavailable',
  );
  assert.equal(
    ethUsdLine({ connected: true, chainId: 1, answer: 0n, decimals: 8, failed: false, nowMs: NOW }).text,
    'ETH/USD unavailable',
  );
  assert.equal(
    ethUsdLine({
      connected: true,
      chainId: 8453,
      answer: 165207307311n,
      decimals: 8,
      updatedAt: Math.floor((NOW - 14 * 60 * 1000) / 1000),
      failed: false,
      nowMs: NOW,
    }).text,
    'ETH/USD $1,652.07 · updated 14 min ago · Chainlink feed',
  );
  const mainnetLimit = (3600 + 3600) * 1000;
  const withinHeartbeat = ethUsdLine({
    connected: true,
    chainId: 1,
    answer: 165549141758n,
    decimals: 8,
    updatedAt: Math.floor((NOW - 90 * 60 * 1000) / 1000),
    failed: false,
    nowMs: NOW,
    staleAfterMs: mainnetLimit,
  }).text;
  assert.equal(withinHeartbeat, 'ETH/USD $1,655.49 · updated 1h 30m ago · Chainlink feed');
  const staleText = ethUsdLine({
    connected: true,
    chainId: 1,
    answer: 165549141758n,
    decimals: 8,
    updatedAt: Math.floor((NOW - mainnetLimit - 60_000) / 1000),
    failed: false,
    nowMs: NOW,
    staleAfterMs: mainnetLimit,
  }).text;
  assert.match(staleText, /^ETH\/USD \$1,655\.49 · stale · updated 2h 1m ago · Chainlink feed$/);
  const baseStillFresh = ethUsdLine({
    connected: true,
    chainId: 8453,
    answer: 165207307311n,
    decimals: 8,
    updatedAt: Math.floor((NOW - 70 * 60 * 1000) / 1000),
    failed: false,
    nowMs: NOW,
    staleAfterMs: (1200 + 3600) * 1000,
  });
  assert.equal(baseStillFresh.status, 'live');
});

test('Base Sepolia price line uses the USDC feed and other networks keep ETH/USD', () => {
  const live = networkPriceFeedLine({
    chainId: 84532,
    connected: true,
    ethLine: { status: 'unsupported', text: 'Price feed not available on this network' },
    usdcPeg: { status: 'live', text: 'USDC/USD $1.00' },
  });
  assert.equal(live.text, 'USDC/USD $1.00 · Chainlink feed');
  assert.equal(live.text.includes('Price feed not available'), false);
  assert.equal(live.text.includes('not available on this network'), false);
  const missing = networkPriceFeedLine({
    chainId: 84532,
    connected: true,
    usdcPeg: { status: 'none', text: 'USDC/USD not available on this network' },
  });
  assert.equal(missing.text, 'USDC/USD unavailable');
  const mainnet = networkPriceFeedLine({
    chainId: 1,
    connected: true,
    ethLine: { status: 'live', text: 'ETH/USD $1,655.49 · updated 14 min ago · Chainlink feed' },
    usdcPeg: { status: 'live', text: 'USDC/USD $1.00' },
  });
  assert.equal(mainnet.text, 'ETH/USD $1,655.49 · updated 14 min ago · Chainlink feed');
  assert.equal(
    networkPriceFeedLine({ chainId: 84532, connected: false }).text,
    'USDC/USD — connect a wallet',
  );
});

test('feed map is only the verified official proxies, keyed by chain id', () => {
  assert.equal(feedForChain(1), ETH_USD_FEEDS[1]);
  assert.equal(ETH_USD_FEEDS[1], '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419');
  assert.equal(ETH_USD_FEEDS[8453], '0x50015f8b17fb2C290Dde41fDc246ed0dcEE93a8b');
  assert.equal(ETH_USD_FEEDS[42161], '0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612');
  assert.equal(ETH_USD_FEEDS[10], '0x13e3Ee699D1909E989722E753853AE30b17e08c5');
  assert.equal(ETH_USD_FEEDS[137], '0xF9680D99D6C9589e2a93a78A04A279e509205945');
  assert.equal(ETH_USD_FEEDS[43114], '0x976B3D034E162d8bD72D6b9C989d545b839003b0');
  assert.equal(ETH_USD_FEEDS[4663], '0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9');
  assert.equal(feedForChain(11155111), null);
  assert.equal(Object.keys(ETH_USD_FEEDS).length, 7);
});
