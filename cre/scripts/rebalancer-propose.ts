/**
 * npm run rebalancer:propose (from cre/peg-rate-verification): Agent 3A, the Rebalancer, PROPOSE-ONLY dry run.
 * Read-only: public-RPC eth_calls (or a fixture), no keys, no signing, no transactions, no CRE writeReport. See
 * cre/peg-rate-verification/rebalancerCli.ts (--help) and docs/agent-3a-rebalancer.md.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runRebalancerCli } from "../peg-rate-verification/rebalancerCli";

const base = join(dirname(fileURLToPath(import.meta.url)), "../peg-rate-verification");
const code = await runRebalancerCli(
  process.argv.slice(2),
  {
    readText: (p) => readFileSync(p, "utf8"),
    writeText: (p, t) => writeFileSync(p, t),
    appendText: (p, t) => appendFileSync(p, t),
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
  },
  base,
);
process.exit(code);
