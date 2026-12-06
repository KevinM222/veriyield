/** Run one `cre workflow simulate` (read-only, never --broadcast) and return its raw output. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { extractReport } from "./summary.mjs";

export function creBinary() {
  if (process.env.VERIYIELD_CRE_BIN) return process.env.VERIYIELD_CRE_BIN; // tests point this at a fake CLI
  const home = join(homedir(), ".cre", "cre");
  return existsSync(home) ? home : "cre";
}

/**
 * @returns {{ report: object|null, log: string, error?: string }}
 * Retries up to `attempts` times: the CRE API sometimes answers with a transient HTTP 520.
 */
export function simulate(creDir, target, { configPath, attempts = 3 } = {}) {
  const args = ["workflow", "simulate", "peg-rate-verification", "--target", target, "--non-interactive", "--trigger-index", "0"];
  if (configPath) args.push("--config", configPath);
  let log = "";
  let error;
  for (let i = 0; i < attempts; i++) {
    const r = spawnSync(creBinary(), args, { cwd: creDir, encoding: "utf8", timeout: 240_000, maxBuffer: 32 * 1024 * 1024 });
    log = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
    if (r.error) {
      error = r.error.code === "ENOENT" ? "the `cre` CLI was not found (install it, then `cre login`)" : String(r.error.message);
      break; // not transient
    }
    const report = extractReport(log);
    if (report) return { report, log };
    const lines = log.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    const hit = /HTTP 5\d\d/.exec(log)?.[0] ?? lines.find((l) => /must be|not logged in|please log in/i.test(l)) ?? lines.find((l) => /error|failed/i.test(l) && !/^! Using default private key/.test(l));
    error = (hit ?? `exit ${r.status}`).slice(0, 120);
  }
  return { report: null, log, error };
}
