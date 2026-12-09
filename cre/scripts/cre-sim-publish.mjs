#!/usr/bin/env node
/**
 * Publish a simulation record (from cre-sim-record.mjs) as `latest.json` on a dedicated data branch.
 *
 *   node cre/scripts/cre-sim-publish.mjs --in sim.json [--branch cre-sim-data] [--remote origin] [--dry-run]
 *
 * The branch is an orphan branch that holds only latest.json and a README, so it never shares history with the app.
 * The site reads https://raw.githubusercontent.com/<repo>/<branch>/latest.json (public repo, no secret). Pushing uses
 * whatever credentials the current git checkout already has (in GitHub Actions: the built-in GITHUB_TOKEN with
 * `contents: write`). It adds one normal commit per run and NEVER force-pushes; a rejected push is re-based on the
 * remote tip and retried. The record is validated first and anything without the honest labels is refused.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSimulationRecord } from "./lib/simRecord.mjs";

const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const input = opt("--in");
const branch = opt("--branch", "cre-sim-data");
const remote = opt("--remote", "origin");
const dryRun = argv.includes("--dry-run");
if (!input || !/^cre-sim[A-Za-z0-9._/-]{0,50}$/.test(branch) || !/^[A-Za-z0-9._-]{1,40}$/.test(remote)) {
  console.error("usage: cre-sim-publish.mjs --in <record.json> [--branch cre-sim-data] [--remote origin] [--dry-run]\n(the branch name must start with \"cre-sim\" so this can never overwrite main)");
  process.exit(2);
}

const text = readFileSync(input, "utf8");
let raw;
try {
  raw = JSON.parse(text);
} catch {
  console.error("refusing to publish: the record is not valid JSON");
  process.exit(1);
}
const view = validateSimulationRecord(raw);
if (!view || view.targetsRan < 1) {
  console.error("refusing to publish: the record failed validation (labels creDonRun:false / broadcast:false, shape) or no target ran");
  process.exit(1);
}
if (dryRun) {
  console.log(`dry run: would publish ${view.passed}/${view.total} checks (${view.targetsRan}/${view.targetsTotal} targets) to ${remote}/${branch}:latest.json`);
  process.exit(0);
}

const git = (args, cwd) => spawnSync("git", args, { cwd, encoding: "utf8" });
const must = (r, what) => {
  if (r.status !== 0) throw new Error(`${what} failed: ${(r.stderr || r.stdout || "").trim().slice(0, 300)}`);
  return r.stdout;
};
const README = `# CRE simulation data (generated)

This orphan branch holds \`latest.json\`: the newest result of \`cre workflow simulate\` for VeriYield's read-only workflow.
It is written by the \`cre-simulate\` GitHub Actions workflow and read by \`GET /api/chainlink-status\`.

It is a local-simulator result, not a Chainlink CRE DON run: nothing is deployed to CRE and broadcast is off.
Do not edit by hand; the next scheduled run overwrites it. Each run is one commit, so \`git log\` is the history.
`;

const wt = mkdtempSync(join(tmpdir(), "cre-sim-publish-"));
let exitCode = 0;
try {
  const atTip = () => {
    const f = git(["fetch", "--quiet", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`]);
    return f.status === 0; // false: the branch does not exist yet (or the remote is unreachable; push will then fail loudly)
  };
  let exists = atTip();
  must(git(["worktree", "add", "--detach", wt, exists ? `refs/remotes/${remote}/${branch}` : "HEAD"]), "git worktree add");
  if (!exists) {
    must(git(["checkout", "--orphan", `${branch}-new`], wt), "git checkout --orphan");
    git(["rm", "-rf", "--quiet", "."], wt);
  }
  let pushed = false;
  for (let attempt = 1; attempt <= 3 && !pushed; attempt++) {
    writeFileSync(join(wt, "latest.json"), text.endsWith("\n") ? text : `${text}\n`);
    writeFileSync(join(wt, "README.md"), README);
    must(git(["add", "latest.json", "README.md"], wt), "git add");
    if (git(["diff", "--cached", "--quiet"], wt).status === 0) {
      console.log("latest.json on the data branch is already identical; nothing to publish");
      pushed = true;
      break;
    }
    const msg = `cre simulation ${view.at}: ${view.passed}/${view.total} checks, ${view.targetsRan}/${view.targetsTotal} targets (local simulator, not a DON run)`;
    must(git(["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", "commit", "--quiet", "-m", msg], wt), "git commit");
    const p = git(["push", "--quiet", remote, `HEAD:refs/heads/${branch}`], wt);
    if (p.status === 0) {
      pushed = true;
      break;
    }
    // Rejected (someone pushed in between): move onto the new tip and try again. Never force.
    console.error(`push attempt ${attempt} rejected: ${(p.stderr || "").trim().split("\n").pop()}`);
    exists = atTip();
    if (!exists) throw new Error("push failed and the branch is not on the remote");
    must(git(["reset", "--hard", "--quiet", `refs/remotes/${remote}/${branch}`], wt), "git reset to remote tip");
  }
  if (!pushed) throw new Error("could not push after 3 attempts");
  console.log(`published ${view.passed}/${view.total} checks to ${remote}/${branch}:latest.json`);
} catch (e) {
  console.error(String(e.message ?? e));
  exitCode = 1;
} finally {
  git(["worktree", "remove", "--force", wt]);
  rmSync(wt, { recursive: true, force: true });
}
process.exit(exitCode);
