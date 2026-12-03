#!/usr/bin/env node
/**
 * Re-verify every address in cre/peg-rate-verification/config.simulation.json against its source:
 * - Chainlink price feeds: the reference-data JSON that docs.chain.link/data-feeds/price-feeds/addresses loads
 *   (proxy address, decimals, heartbeat must match; the feed must not be hidden).
 * - L2 sequencer uptime feeds: https://docs.chain.link/data-feeds/l2-sequencer-feeds.md
 * - Aave V3 pool data provider and USDC: https://github.com/bgd-labs/aave-address-book (official Aave address book)
 * Read-only network fetches; exits non-zero on any mismatch. Usage: node cre/scripts/verify-sources.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(readFileSync(join(here, "../peg-rate-verification/config.simulation.json"), "utf8")).monitor;

const get = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
};
const lc = (s) => s.toLowerCase();
let failures = 0;
const fail = (msg) => {
  failures += 1;
  console.log(`FAIL ${msg}`);
};

const rddCache = new Map();
const rdd = async (net) => {
  if (!rddCache.has(net)) rddCache.set(net, JSON.parse(await get(`https://reference-data-directory.vercel.app/feeds-${net}.json`)));
  return rddCache.get(net);
};

const seqPage = await get("https://docs.chain.link/data-feeds/l2-sequencer-feeds.md");

for (const chain of cfg.chains) {
  for (const f of chain.feeds) {
    const m = /\(RDD ([a-z0-9-]+), path ([a-z0-9-]+)\)/.exec(f.source);
    if (!m) {
      fail(`${chain.id} ${f.pair}: source does not name an RDD network and path`);
      continue;
    }
    const [, net, path] = m;
    const entry = (await rdd(net)).find((e) => e.path === path);
    if (!entry) fail(`${chain.id} ${f.pair}: path ${path} not found in ${net}`);
    else if (lc(entry.proxyAddress) !== lc(f.address)) fail(`${chain.id} ${f.pair}: docs proxy ${entry.proxyAddress} != ${f.address}`);
    else if (entry.decimals !== f.decimals) fail(`${chain.id} ${f.pair}: docs decimals ${entry.decimals} != ${f.decimals}`);
    else if (Number(entry.heartbeat) !== f.heartbeatSeconds) fail(`${chain.id} ${f.pair}: docs heartbeat ${entry.heartbeat} != ${f.heartbeatSeconds}`);
    else if (entry.docs?.hidden) fail(`${chain.id} ${f.pair}: feed is hidden in the docs`);
    else console.log(`ok   ${chain.id} ${f.pair} ${f.address} (${net} ${path}, ${entry.decimals} dec, ${entry.heartbeat}s)`);
  }
  if (chain.sequencerUptimeFeed) {
    if (seqPage.includes(chain.sequencerUptimeFeed)) console.log(`ok   ${chain.id} sequencer ${chain.sequencerUptimeFeed} (l2-sequencer-feeds)`);
    else fail(`${chain.id} sequencer ${chain.sequencerUptimeFeed} not on the L2 sequencer feeds page`);
  }
  if (chain.aave) {
    const m = /src\/(AaveV3\w+)\.sol \(AAVE_PROTOCOL_DATA_PROVIDER, (\w+)\)/.exec(chain.aave.source);
    if (!m) {
      fail(`${chain.id} aave: source does not name a book file and USDC constant`);
      continue;
    }
    const sol = await get(`https://raw.githubusercontent.com/bgd-labs/aave-address-book/main/src/${m[1]}.sol`);
    const dp = /AAVE_PROTOCOL_DATA_PROVIDER\s*=\s*IPoolDataProvider\(\s*(0x[0-9a-fA-F]{40})\s*\)/.exec(sol)?.[1];
    const usdc = new RegExp(`${m[2]}\\s*=\\s*(0x[0-9a-fA-F]{40})`).exec(sol)?.[1];
    if (!dp || lc(dp) !== lc(chain.aave.dataProvider)) fail(`${chain.id} aave data provider: book ${dp} != ${chain.aave.dataProvider}`);
    else if (!usdc || lc(usdc) !== lc(chain.aave.usdc)) fail(`${chain.id} aave ${m[2]}: book ${usdc} != ${chain.aave.usdc}`);
    else console.log(`ok   ${chain.id} aave data provider ${dp}, ${m[2]} ${usdc} (${m[1]}.sol)`);
  }
}

console.log(failures ? `\n${failures} mismatch(es)` : "\nall addresses match their sources");
process.exit(failures ? 1 : 0);
