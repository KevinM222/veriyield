/**
 * `npm run monitor:live`: run every CRE monitor profile against public RPCs. Read-only; no CRE login, keys or
 * secrets. See cre/peg-rate-verification/liveCli.ts for flags (--help) and docs/cre-live-monitor.md.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../peg-rate-verification/liveCli";

const base = join(dirname(fileURLToPath(import.meta.url)), "../peg-rate-verification");
const code = await runCli(
  process.argv.slice(2),
  process.env,
  {
    readText: (p) => readFileSync(p, "utf8"),
    writeText: (p, t) => writeFileSync(p, t),
    appendText: (p, t) => appendFileSync(p, t),
    mkdir: (p) => mkdirSync(p, { recursive: true }),
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
  },
  base,
);
process.exit(code);
