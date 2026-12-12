/**
 * npm run sentinel:run (from cre/peg-rate-verification): Agent 1, the Risk & Depeg Sentinel, off-chain.
 * Read-only: one public-RPC eth_call (or a fixture), no keys, no signing, no transactions. See
 * cre/peg-rate-verification/sentinelCli.ts (--help) and docs/agent-1-sentinel.md.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSentinelCli } from "../peg-rate-verification/sentinelCli";

const base = join(dirname(fileURLToPath(import.meta.url)), "../peg-rate-verification");
const code = await runSentinelCli(
  process.argv.slice(2),
  {
    readText: (p) => readFileSync(p, "utf8"),
    writeText: (p, t) => writeFileSync(p, t),
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
  },
  base,
);
process.exit(code);
