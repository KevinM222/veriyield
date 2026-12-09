#!/usr/bin/env node
/**
 * npm run probe:rpcs: read-only health check of every public RPC in peg-rate-verification/live.rpcs.json.
 * Exit 0: every chain has >= 2 comparable endpoints. 1: some chain has only one. 2: some chain has none.
 * Flags: --json (machine output). It only sends eth_chainId, one eth_call at `finalized`, and Solana getHealth.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assessChain, buildTargets, formatReport, probeEndpoint } from "./lib/rpcProbe.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "../peg-rate-verification");
const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const groups = buildTargets(read("live.rpcs.json"), read("config.simulation.json"), read("config.sepolia.json"));
const chains = [];
for (const g of groups) {
  const results = [];
  for (const t of g.targets) results.push(await probeEndpoint(fetch, t)); // sequential: polite to public endpoints
  chains.push({ chain: g.chain, assessment: assessChain(results) });
}
if (process.argv.includes("--json")) console.log(JSON.stringify(chains, null, 2));
else console.log(formatReport(chains));
const worst = chains.some((c) => c.assessment.severity === "critical") ? 2 : chains.some((c) => c.assessment.severity === "warning") ? 1 : 0;
console.log(`\nRPC probe: ${worst === 0 ? "every chain has at least two comparable endpoints" : worst === 1 ? "WARNING: a chain has a single comparable endpoint" : "CRITICAL: a chain has no working endpoint"}`);
process.exit(worst);
