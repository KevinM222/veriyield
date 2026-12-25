/**
 * npm run rebalancer:execute (from cre/peg-rate-verification): Agent 3B dry run.
 * Encodes an action-5 CRE report from a 3A proposal. Never signs, broadcasts, or calls writeReport.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runRebalancerExecuteCli } from "../peg-rate-verification/rebalancerExecuteCli";

const base = join(dirname(fileURLToPath(import.meta.url)), "../peg-rate-verification");
const code = await runRebalancerExecuteCli(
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
