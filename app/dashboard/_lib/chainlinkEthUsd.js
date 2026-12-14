// ETH/USD proxy addresses from the reference-data files that
// https://docs.chain.link/data-feeds/price-feeds/addresses renders
// (smartcontractkit/documentation src/features/data/chains.ts rddUrl).
// Each address was read on a public RPC: description() returned "ETH / USD".
// Prefer the visible path "eth-usd" proxy (no SVR label). Base and Robinhood
// Chain publish no separate eth-usd row; their Standard Proxy is the
// proxyAddress on the Shared SVR ETH/USD row. SVR-only secondary proxies
// are not used. No address here was guessed.

export const ETH_USD_FEEDS = {
  1: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
  8453: '0x50015f8b17fb2C290Dde41fDc246ed0dcEE93a8b',
  42161: '0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612',
  10: '0x13e3Ee699D1909E989722E753853AE30b17e08c5',
  137: '0xF9680D99D6C9589e2a93a78A04A279e509205945',
  43114: '0x976B3D034E162d8bD72D6b9C989d545b839003b0',
  4663: '0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9',
};

export const AGGREGATOR_V3_ABI = [
  {
    inputs: [],
    name: 'decimals',
    outputs: [{ name: '', type: 'uint8' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [],
    name: 'latestRoundData',
    outputs: [
      { name: 'roundId', type: 'uint80' },
      { name: 'answer', type: 'int256' },
      { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' },
      { name: 'answeredInRound', type: 'uint80' },
    ],
    stateMutability: 'view',
    type: 'function',
  },
];

export const STALE_AFTER_MS = 60 * 60 * 1000;
export const PRICE_REFETCH_MS = 60 * 1000;

export function feedForChain(chainId) {
  if (chainId == null) return null;
  return ETH_USD_FEEDS[chainId] || null;
}

export function formatEthUsdPrice(answer, decimals) {
  if (typeof answer !== 'bigint' || answer <= 0n) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
  const scale = 10n ** BigInt(decimals);
  const cents = (answer * 100n + scale / 2n) / scale;
  if (cents <= 0n) return null;
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (cents % 100n).toString().padStart(2, '0');
  return `$${whole}.${fraction}`;
}

export function formatUpdatedAge(updatedAtSeconds, nowMs, staleAfterMs = STALE_AFTER_MS) {
  const updatedMs = Number(updatedAtSeconds) * 1000;
  if (!Number.isFinite(updatedMs) || updatedMs <= 0) return null;
  const ageMs = Math.max(0, nowMs - updatedMs);
  const limit = Number.isFinite(staleAfterMs) && staleAfterMs >= 0 ? staleAfterMs : STALE_AFTER_MS;
  const minutes = Math.floor(ageMs / 60000);
  let label = '<1 min ago';
  if (minutes >= 1 && minutes < 60) label = `${minutes} min ago`;
  else if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const rem = minutes % 60;
    if (hours < 48) label = rem === 0 ? `${hours}h ago` : `${hours}h ${rem}m ago`;
    else label = `${Math.floor(hours / 24)}d ago`;
  }
  return { stale: ageMs > limit, label, ageMs };
}

export function readRoundFields(data) {
  if (!data) return null;
  const answer = Array.isArray(data) ? data[1] : data.answer;
  const updatedAt = Array.isArray(data) ? data[3] : data.updatedAt;
  if (typeof answer !== 'bigint') return null;
  const updated = typeof updatedAt === 'bigint' ? Number(updatedAt) : Number(updatedAt);
  if (!Number.isFinite(updated)) return null;
  return { answer, updatedAt: updated };
}

export function readDecimals(data) {
  if (typeof data === 'number' && Number.isInteger(data)) return data;
  if (typeof data === 'bigint' && data >= 0n && data <= 36n) return Number(data);
  return null;
}

export function ethUsdLine({
  connected,
  chainId,
  answer,
  decimals,
  updatedAt,
  failed,
  nowMs,
  staleAfterMs = STALE_AFTER_MS,
}) {
  if (!connected) return { status: 'disconnected', text: 'ETH/USD — connect a wallet' };
  if (!feedForChain(chainId)) {
    return { status: 'unsupported', text: 'Price feed not available on this network' };
  }
  const price = formatEthUsdPrice(answer, decimals);
  const age = price ? formatUpdatedAge(updatedAt, nowMs, staleAfterMs) : null;
  if (!price || !age) {
    if (failed || answer != null || updatedAt != null) {
      return { status: 'unavailable', text: 'ETH/USD unavailable' };
    }
    return { status: 'loading', text: 'ETH/USD …' };
  }
  if (age.stale) {
    return {
      status: 'stale',
      text: `ETH/USD ${price} · stale · updated ${age.label} · Chainlink feed`,
    };
  }
  return {
    status: 'live',
    text: `ETH/USD ${price} · updated ${age.label} · Chainlink feed`,
  };
}

/**
 * Base Sepolia's live Chainlink read is the manifest USDC/USD feed.
 * Other networks keep the ETH/USD line.
 */
export function baseSepoliaUsdcFeedLine({ connected, peg }) {
  if (!connected) return { status: 'disconnected', text: 'USDC/USD — connect a wallet' };
  if (!peg || peg.status === 'loading' || !peg.text) return { status: 'loading', text: 'USDC/USD …' };
  if (peg.status === 'none') return { status: 'unavailable', text: 'USDC/USD unavailable' };
  if (peg.status === 'live') {
    const text = /Chainlink feed/.test(peg.text) ? peg.text : `${peg.text} · Chainlink feed`;
    return { status: 'live', text };
  }
  return { status: peg.status, text: peg.text };
}

export function networkPriceFeedLine({ chainId, connected, ethLine, usdcPeg }) {
  if (Number(chainId) === 84532) return baseSepoliaUsdcFeedLine({ connected, peg: usdcPeg });
  return ethLine || { status: 'loading', text: 'ETH/USD …' };
}
