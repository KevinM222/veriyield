/**
 * npm run keeper:cre (from cre/peg-rate-verification): action-4 CRE keeper dry run.
 * Read-only: public-RPC eth_calls (or a fixture), no keys, no signing, no transactions. See
 * cre/peg-rate-verification/creKeeperCli.ts (--help) and docs/agent-2-keeper.md.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCreKeeperCli } from "../peg-rate-verification/creKeeperCli";

const base = join(dirname(fileURLToPath(import.meta.url)), "../peg-rate-verification");
const code = await runCreKeeperCli(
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
