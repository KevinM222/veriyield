/** Static gate over .github/workflows/cre-simulate.yml (pure; the tests and CI feed it the file text). */

const BAD_COMMAND = /(cre\s+workflow\s+(deploy|activate|delete|build)|cre\s+account\s+(access|link-key)|cre\s+secrets\b|--broadcast\b|cre\s+login)/;

/** Split the `jobs:` section into { name: text } by its two-space-indented keys. */
export function jobBlocks(yamlText) {
  const i = yamlText.search(/^jobs:\s*$/m);
  if (i < 0) return {};
  const body = yamlText.slice(i).split("\n").slice(1);
  const jobs = {};
  let cur = null;
  for (const line of body) {
    const m = /^  ([a-z][\w-]*):\s*$/.exec(line);
    if (m) cur = jobs[m[1]] = [];
    else if (cur) cur.push(line);
  }
  return Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, v.join("\n")]));
}

export function simulateWorkflowGate(yamlText) {
  const problems = [];
  const lines = yamlText.split("\n").filter((l) => !/^\s*#/.test(l));
  const text = lines.join("\n");
  lines.forEach((l, n) => {
    if (BAD_COMMAND.test(l)) problems.push(`forbidden command on line ${n + 1}`);
  });
  if (/pull_request_target/.test(text)) problems.push("uses pull_request_target");
  if (!/^permissions:\s*\n\s+contents:\s*read\s*$/m.test(text)) problems.push("top-level permissions must be exactly contents: read");
  if (/\bwrite-all\b/.test(text)) problems.push("write-all permissions");
  if (!/^concurrency:/m.test(text)) problems.push("no concurrency group");
  const crons = [...text.matchAll(/cron:\s*"([^"]+)"/g)].map((m) => m[1]);
  if (crons.length !== 1) problems.push("expected exactly one cron schedule");
  for (const c of crons) if (c.trim().split(/\s+/).length !== 5) problems.push(`cron "${c}" is not five fields`);
  if (!/workflow_dispatch:/.test(text)) problems.push("no workflow_dispatch");
  for (const m of text.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)) if (!/@(v\d+(\.\d+)*|[0-9a-f]{40})$/.test(m[1])) problems.push(`action ${m[1]} is not version-pinned`);
  if (!/CRE_VERSION:\s*v\d+\.\d+\.\d+/.test(text) || !/CRE_SHA256:\s*[0-9a-f]{64}\b/.test(text) || !/sha256sum -c/.test(text)) problems.push("CLI download is not pinned and checksum-verified");

  const jobs = jobBlocks(yamlText);
  for (const name of ["preflight", "simulate", "publish"]) {
    if (!jobs[name]) problems.push(`missing job ${name}`);
    else if (!/timeout-minutes:\s*\d+/.test(jobs[name])) problems.push(`job ${name} has no timeout`);
  }
  // The API key may be referenced only by the simulate job, and never in a job that can write to the repository.
  const keyRefs = Object.entries(jobs).filter(([, t]) => /secrets\.CRE_API_KEY/.test(t)).map(([n]) => n);
  if (keyRefs.some((n) => n !== "simulate")) problems.push(`CRE_API_KEY referenced outside the simulate job: ${keyRefs.filter((n) => n !== "simulate").join(", ")}`);
  const otherSecrets = [...text.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]).filter((n) => n !== "CRE_API_KEY" && n !== "GITHUB_TOKEN");
  if (otherSecrets.length) problems.push(`references other secrets: ${[...new Set(otherSecrets)].join(", ")}`);
  if (jobs.simulate) {
    if (/contents:\s*write/.test(jobs.simulate)) problems.push("simulate job (holds the secret) can write contents");
    if (!/secrets\.CRE_API_KEY\s*!=\s*''/.test(jobs.simulate)) problems.push("simulate job does not check whether the secret is set (no clean skip)");
    if (!/steps\.key\.outputs\.present == 'true'/.test(jobs.simulate)) problems.push("simulate steps are not gated on the secret check");
    if (!/github\.event\.repository\.fork == false/.test(jobs.simulate)) problems.push("simulate job has no fork guard");
    if (!/cre-sim-record\.mjs/.test(jobs.simulate)) problems.push("simulate job does not run cre-sim-record.mjs");
  }
  if (jobs.publish && !/contents:\s*write/.test(jobs.publish)) problems.push("publish job lacks contents: write");
  if (jobs.preflight) {
    if (/secrets\./.test(jobs.preflight)) problems.push("preflight job uses secrets");
    if (!/--dry-run/.test(jobs.preflight)) problems.push("preflight job does not dry-run the publisher");
  }
  return problems.length ? { ok: false, detail: problems.slice(0, 4).join("; ") } : { ok: true, detail: "cron + dispatch, secret only in the read-only simulate job with a clean skip, publish job separate, pinned and checksum-verified CLI, no deploy/broadcast/login commands" };
}
