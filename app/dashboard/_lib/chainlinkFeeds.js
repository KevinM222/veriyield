import { getAddress, isAddress } from "viem";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";

/**
 * Official Chainlink Data Feed proxies used for read-only portfolio USD.
 *
 * Sources (2026-11-30):
 * - https://docs.chain.link/data-feeds/price-feeds/addresses
 * - https://reference-data-directory.vercel.app/feeds-mainnet.json
 * - https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-base-1.json
 * - https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-arbitrum-1.json
 * - https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-optimism-1.json
 * - https://reference-data-directory.vercel.app/feeds-matic-mainnet.json
 * - https://reference-data-directory.vercel.app/feeds-avalanche-mainnet.json
 * - https://docs.chain.link/data-feeds/l2-sequencer-feeds
 * - https://docs.chain.link/data-feeds/svr-feeds
 * - https://data.chain.link/feeds/base/base/eth-usd-shared-svr-2
 *
 * Rules: standard (non-Aave/Compound, non-18-decimal SVR) proxies only.
 * On Base, ETH/USD is SVR-by-default; the Shared SVR / Standard proxy
 * (8 decimals, path eth-usd-shared-svr-2) is what data.chain.link lists
 * as Standard. Polygon's official POL/USD product is still published
 * under path matic-usd (clicProductName POL/USD-RefPrice-DF-Matic-001).
 * Always call decimals() on the proxy before scaling.
 */

export const STALENESS_MARGIN_SECONDS = 60 * 60;
export const BASE_SEPOLIA_USDC_HEARTBEAT_SECONDS = 86_400;

function baseSepoliaUsdcFeed() {
  if (baseSepoliaManifest?.broadcast !== true) return null;
  if (Number(baseSepoliaManifest.chainId) !== 84532) return null;
  const raw = baseSepoliaManifest.usdcUsdFeed;
  if (typeof raw !== "string" || !isAddress(raw)) return null;
  return {
    address: getAddress(raw),
    heartbeat: BASE_SEPOLIA_USDC_HEARTBEAT_SECONDS,
    path: "base-sepolia-usdc-usd",
  };
}

const baseSepoliaUsdc = baseSepoliaUsdcFeed();

/**
 * L2 sequencer uptime feeds. Not used on Ethereum, Polygon, or Avalanche.
 * Base Sepolia has no Chainlink sequencer feed. The testnet hook reads
 * TestnetSequencerBypass from the manifest, which is not a Chainlink feed,
 * so it stays out of this map. A failed read here would hide every price.
 */
export const SEQUENCER_FEEDS = {
  8453: "0xBCF85224fc0756B9Fa45aA7892530B47e10b6433",
  42161: "0xFdB631F5EE196F0ed6FAa767959853A9F217697D",
  10: "0x371EAD81c9102C9BF4874A9075FFFf170F2Ee389",
};

/**
 * chainId -> pair -> { address, heartbeat, path }
 * pair is the display / lookup key (e.g. "ETH/USD", "POL/USD").
 */
export const PRICE_FEEDS = {
  1: {
    "ETH/USD": { address: "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419", heartbeat: 3600, path: "eth-usd" },
    "BTC/USD": { address: "0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c", heartbeat: 3600, path: "btc-usd" },
    "LINK/USD": { address: "0x2c1d072e956AFFC0D435Cb7AC38EF18d24d9127c", heartbeat: 3600, path: "link-usd" },
    "USDC/USD": { address: "0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6", heartbeat: 82800, path: "usdc-usd" },
    "USDT/USD": { address: "0x3E7d1eAB13ad0104d2750B8863b489D65364e32D", heartbeat: 86400, path: "usdt-usd" },
    "DAI/USD": { address: "0xAed0c38402a5d19df6E4c03F4E2DceD6e29c1ee9", heartbeat: 3600, path: "dai-usd" },
    "cbBTC/USD": { address: "0x2665701293fCbEB223D11A08D826563EDcCE423A", heartbeat: 86400, path: "cbbtc-usd" },
  },
  8453: {
    "ETH/USD": { address: "0x50015f8b17fb2C290Dde41fDc246ed0dcEE93a8b", heartbeat: 1200, path: "eth-usd-shared-svr-2" },
    "USDC/USD": { address: "0x7e860098F58bBFC8648a4311b374B1D669a2bc6B", heartbeat: 86400, path: "usdc-usd" },
    "USDT/USD": { address: "0xf19d560eB8d2ADf07BD6D13ed03e1D11215721F9", heartbeat: 86400, path: "usdt-usd" },
    "DAI/USD": { address: "0x591e79239a7d679378eC8c847e5038150364C78F", heartbeat: 86400, path: "dai-usd" },
    "LINK/USD": { address: "0x17CAb8FE31E32f08326e5E27412894e49B0f9D65", heartbeat: 86400, path: "link-usd" },
    "cbBTC/USD": { address: "0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D", heartbeat: 1200, path: "cbbtc-usd" },
    "WBTC/USD": { address: "0xCCADC697c55bbB68dc5bCdf8d3CBe83CdD4E071E", heartbeat: 1200, path: "wbtc-usd" },
  },
  42161: {
    "ETH/USD": { address: "0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612", heartbeat: 1755, path: "eth-usd" },
    "BTC/USD": { address: "0x6ce185860a4963106506C203335A2910413708e9", heartbeat: 1755, path: "btc-usd" },
    "LINK/USD": { address: "0x86E53CF1B870786351Da77A57575e79CB55812CB", heartbeat: 1755, path: "link-usd" },
    "USDC/USD": { address: "0x50834F3163758fcC1Df9973b6e91f0F0F0434aD3", heartbeat: 255, path: "usdc-usd" },
    "USDT/USD": { address: "0x3f3f5dF88dC9F13eac63DF89EC16ef6e7E25DdE7", heartbeat: 255, path: "usdt-usd" },
    "DAI/USD": { address: "0xc5C8E77B397E531B8EC06BFb0048328B30E9eCfB", heartbeat: 86400, path: "dai-usd" },
    "WBTC/USD": { address: "0xd0C7101eACbB49F3deCcCc166d238410D6D46d57", heartbeat: 86400, path: "wbtc-usd" },
  },
  10: {
    "ETH/USD": { address: "0x13e3Ee699D1909E989722E753853AE30b17e08c5", heartbeat: 1200, path: "eth-usd" },
    "BTC/USD": { address: "0xD702DD976Fb76Fffc2D3963D037dfDae5b04E593", heartbeat: 1200, path: "btc-usd" },
    "LINK/USD": { address: "0xCc232dcFAAE6354cE191Bd574108c1aD03f86450", heartbeat: 1200, path: "link-usd" },
    "USDC/USD": { address: "0x16a9FA2FDa030272Ce99B29CF780dFA30361E0f3", heartbeat: 86400, path: "usdc-usd" },
    "USDT/USD": { address: "0xECef79E109e997bCA29c1c0897ec9d7b03647F5E", heartbeat: 86400, path: "usdt-usd" },
    "DAI/USD": { address: "0x8dBa75e83DA73cc766A7e5a0ee71F656BAb470d6", heartbeat: 86400, path: "dai-usd" },
    "WBTC/USD": { address: "0x718A5788b89454aAE3A028AE9c111A29Be6c2a6F", heartbeat: 1200, path: "wbtc-usd" },
  },
  137: {
    // Official product is POL/USD-RefPrice-DF-Matic-001; directory path remains matic-usd.
    "POL/USD": { address: "0xAB594600376Ec9fD91F8e885dADF0CE036862dE0", heartbeat: 27, path: "matic-usd" },
    "ETH/USD": { address: "0xF9680D99D6C9589e2a93a78A04A279e509205945", heartbeat: 27, path: "eth-usd" },
    "BTC/USD": { address: "0xc907E116054Ad103354f2D350FD2514433D57F6f", heartbeat: 27, path: "btc-usd" },
    "LINK/USD": { address: "0xd9FFdb71EbE7496cC440152d43986Aae0AB76665", heartbeat: 27, path: "link-usd" },
    "USDC/USD": { address: "0xfE4A8cc5b5B2366C1B58Bea3858e81843581b2F7", heartbeat: 27, path: "usdc-usd" },
    "USDT/USD": { address: "0x0A6513e40db6EB1b165753AD52E80663aeA50545", heartbeat: 27, path: "usdt-usd" },
    "DAI/USD": { address: "0x4746DeC9e833A82EC7C2C1356372CcF2cfcD2F3D", heartbeat: 27, path: "dai-usd" },
    "WBTC/USD": { address: "0xDE31F8bFBD8c84b5360CFACCa3539B938dd78ae6", heartbeat: 300, path: "wbtc-usd" },
  },
  4663: {
    // Shared SVR row; docs list this proxyAddress as the Standard Proxy (8 decimals).
    "ETH/USD": { address: "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9", heartbeat: 86400, path: "eth-usd-shared-svr" },
  },
  43114: {
    "AVAX/USD": { address: "0x0A77230d17318075983913bC2145DB16C7366156", heartbeat: 120, path: "avax-usd" },
    "ETH/USD": { address: "0x976B3D034E162d8bD72D6b9C989d545b839003b0", heartbeat: 86400, path: "eth-usd" },
    "BTC/USD": { address: "0x2779D32d5166BAaa2B2b658333bA7e6Ec0C65743", heartbeat: 86400, path: "btc-usd" },
    "LINK/USD": { address: "0x49ccd9ca821EfEab2b98c60dC60F518E765EDe9a", heartbeat: 86400, path: "link-usd" },
    "USDC/USD": { address: "0xF096872672F44d6EBA71458D74fe67F9a77a23B9", heartbeat: 86400, path: "usdc-usd" },
    "USDT/USD": { address: "0xEBE676ee90Fe1112671f19b6B7459bC678B67e8a", heartbeat: 86400, path: "usdt-usd" },
    "DAI/USD": { address: "0x51D7180edA2260cc4F6e4EebB82FEF5c3c2B8300", heartbeat: 86400, path: "dai-usd" },
    "WBTC/USD": { address: "0x86442E3a98558357d46E6182F4b262f76c4fa26F", heartbeat: 86400, path: "wbtc-usd" },
    "POL/USD": { address: "0x7B0e7d292d414788B080EfCa58b04B6372789639", heartbeat: 86400, path: "pol-usd" },
  },
  ...(baseSepoliaUsdc ? { 84532: { "USDC/USD": baseSepoliaUsdc } } : {}),
};

const SYMBOL_TO_PAIR = {
  ETH: "ETH/USD",
  WETH: "ETH/USD",
  LINK: "LINK/USD",
  USDC: "USDC/USD",
  USDT: "USDT/USD",
  "USD₮0": "USDT/USD",
  USDT0: "USDT/USD",
  USDt: "USDT/USD",
  DAI: "DAI/USD",
  "DAI.e": "DAI/USD",
  POL: "POL/USD",
  WPOL: "POL/USD",
  AVAX: "AVAX/USD",
  WAVAX: "AVAX/USD",
  cbBTC: "cbBTC/USD",
  WBTC: "WBTC/USD",
};

/**
 * Pair used to price a deposit-list symbol on this chain.
 * Falls back to BTC/USD for WBTC or cbBTC only when that specific feed
 * is absent and BTC/USD exists. Returns null when there is no feed.
 */
export function pairForSymbol(symbol, chainId) {
  const direct = SYMBOL_TO_PAIR[symbol];
  const feeds = PRICE_FEEDS[chainId];
  if (!feeds) return null;
  if (direct && feeds[direct]) return direct;
  if ((symbol === "WBTC" || symbol === "cbBTC") && feeds["BTC/USD"]) return "BTC/USD";
  return null;
}

export function getPriceFeed(chainId, pair) {
  return PRICE_FEEDS[chainId]?.[pair] ?? null;
}

/** Portfolio prices go stale after heartbeat plus one hour. The ETH/USD line uses the same limit. */
export function ethUsdStaleAfterMs(chainId) {
  const heartbeat = Number(getPriceFeed(chainId, "ETH/USD")?.heartbeat);
  if (!Number.isFinite(heartbeat) || heartbeat < 0) return null;
  return (heartbeat + STALENESS_MARGIN_SECONDS) * 1000;
}

export function feedsForChain(chainId) {
  return PRICE_FEEDS[chainId] ?? null;
}

export function sequencerAddress(chainId) {
  return SEQUENCER_FEEDS[chainId] ?? null;
}

export function hasAnyPriceFeed(chainId) {
  return Boolean(PRICE_FEEDS[chainId] && Object.keys(PRICE_FEEDS[chainId]).length);
}
