/**
 * Alert-issue logic for the scheduled live monitor (pure + a tiny GitHub REST client with injectable fetch).
 *
 * Policy (keeps noise low): at most ONE open issue per profile, identified by the alert key
 * `cre-monitor:<profile>` (in the title and in a hidden marker in the body).
 *  - unhealthy (warning or critical) and no open issue  -> create it (label `cre-monitor` + `critical` or `warning`)
 *  - unhealthy and an open issue with the SAME failed set + severity -> do nothing (no edits, no comments)
 *  - unhealthy and the failed set or severity changed   -> update body/labels and add one comment
 *  - healthy and an open issue                          -> comment and close it
 *  - healthy and no open issue                          -> nothing
 * Nothing here runs unless the CLI is given `--issues apply`; `--issues dry-run` only prints the requests.
 */
import type { LiveEnvelope, ProfileName, ProfileReport } from "./live";
import { PROFILES } from "./live";

export const BASE_LABEL = "cre-monitor";
export const MANAGED_LABELS = [BASE_LABEL, "critical", "warning"];

export const alertKey = (profile: string) => `cre-monitor:${profile}`;
export const markerFor = (profile: string) => `<!-- cre-monitor-key:${alertKey(profile)} -->`;
export const titleFor = (profile: string) => `CRE monitor alert: ${profile} [${alertKey(profile)}]`;

/** Stable fingerprint of what is wrong: severity plus the sorted failed check names. */
export const fingerprint = (r: Pick<ProfileReport, "severity" | "failedChecks">) => `${r.severity}:${[...r.failedChecks].sort().join(",")}`;
const fpMarker = (fp: string) => `<!-- cre-monitor-fp:${fp} -->`;

export type OpenIssue = { number: number; title: string; body: string; labels: string[] };

export type IssueAction =
  | { type: "create"; profile: string; payload: { title: string; body: string; labels: string[] } }
  | { type: "update"; profile: string; number: number; payload: { body: string; labels: string[] }; comment: string }
  | { type: "close"; profile: string; number: number; comment: string }
  | { type: "noop"; profile: string; reason: string };

/** Keep text GitHub-safe: no accidental @mentions or issue refs, bounded length. */
export const sanitize = (s: string, max = 600) => s.replace(/@/g, "(at)").replace(/#(\d)/g, "# $1").replace(/\s+/g, " ").slice(0, max);

export function issueBody(profile: string, r: ProfileReport, env: Pick<LiveEnvelope, "generatedAt">, runUrl?: string): string {
  const failed = r.checks.filter((c) => c.status === "fail");
  const rows = failed.slice(0, 20).map((c) => `- \`${c.name}\` (${(c as { severity?: string }).severity ?? "n/a"}): ${sanitize(String((c as { detail?: string }).detail ?? ""))}`);
  return [
    markerFor(profile),
    fpMarker(fingerprint(r)),
    `**${r.severity.toUpperCase()}** on profile \`${profile}\` (${sanitize(r.summary, 300)}).`,
    ``,
    `Detected ${env.generatedAt} by the scheduled live monitor (public RPCs, read-only, not a CRE run).${runUrl ? ` Run: ${runUrl}` : ""}`,
    ``,
    `Failed checks${failed.length > 20 ? ` (first 20 of ${failed.length})` : ""}:`,
    ...rows,
    ``,
    `What to do: \`docs/cre-alert-runbook.md\` has a row per check. Re-run \`npm run monitor:live\` from \`cre/peg-rate-verification\` to confirm. This issue is updated when the failed set changes and closed automatically when the profile is healthy again; do not edit the markers above.`,
  ].join("\n");
}

const labelsFor = (r: ProfileReport, existing: string[] = []) => [...existing.filter((l) => !MANAGED_LABELS.includes(l)), BASE_LABEL, r.severity === "critical" ? "critical" : "warning"];

export function planIssues(env: LiveEnvelope, open: OpenIssue[], runUrl?: string, minSeverity: "warning" | "critical" = "warning"): IssueAction[] {
  const actions: IssueAction[] = [];
  const rank = { ok: 0, warning: 1, critical: 2 } as const;
  for (const profile of PROFILES) {
    const r = env.profiles[profile as ProfileName];
    if (!r) continue; // profile not run this time: leave its issue alone
    const existing = open.find((i) => i.body.includes(markerFor(profile)) && i.title.includes(alertKey(profile)));
    // Below the configured threshold counts as healthy for issue purposes (a warning issue is closed once only warnings remain and min is critical).
    if (rank[r.severity] < rank[minSeverity]) {
      if (!existing) actions.push({ type: "noop", profile, reason: r.severity === "ok" ? "healthy, no open issue" : `severity ${r.severity} is below the issue threshold ${minSeverity}` });
      else actions.push({ type: "close", profile, number: existing.number, comment: `Healthy again at ${env.generatedAt}: ${sanitize(r.summary, 200)}. Closing.` });
      continue;
    }
    const body = issueBody(profile, r, env, runUrl);
    if (!existing) {
      actions.push({ type: "create", profile, payload: { title: titleFor(profile), body, labels: labelsFor(r) } });
      continue;
    }
    if (existing.body.includes(fpMarker(fingerprint(r)))) {
      actions.push({ type: "noop", profile, reason: `issue #${existing.number} already describes this failure set` });
      continue;
    }
    actions.push({
      type: "update",
      profile,
      number: existing.number,
      payload: { body, labels: labelsFor(r, existing.labels) },
      comment: `Failure set changed at ${env.generatedAt}: now ${r.severity} (${r.failedChecks.join(", ") || "none"}).`,
    });
  }
  return actions;
}

// ------------------------------------------------------------------ GitHub REST (injectable fetch)

export type GhRequest = { method: "GET" | "POST" | "PATCH"; url: string; body?: unknown };
export type GhOptions = { repo: string; token?: string; fetchImpl?: typeof fetch; apiBase?: string };

export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export class GitHubIssues {
  readonly sent: GhRequest[] = [];
  constructor(private readonly o: GhOptions) {
    if (!REPO_RE.test(o.repo)) throw new Error(`invalid repository "${o.repo}" (expected owner/name)`);
  }
  private get base() {
    return `${this.o.apiBase ?? "https://api.github.com"}/repos/${this.o.repo}`;
  }
  private async call(req: GhRequest): Promise<any> {
    if (!this.o.token) throw new Error("GITHUB_TOKEN is required");
    this.sent.push(req);
    const res = await (this.o.fetchImpl ?? fetch)(req.url, {
      method: req.method,
      headers: { authorization: `Bearer ${this.o.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json", "user-agent": "veriyield-cre-live-monitor" },
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
    });
    if (!res.ok) throw new Error(`GitHub ${req.method} ${req.url.replace(this.base, "")} -> HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  }
  async listOpen(): Promise<OpenIssue[]> {
    const rows = (await this.call({ method: "GET", url: `${this.base}/issues?state=open&labels=${BASE_LABEL}&per_page=100` })) as {
      number: number; title: string; body: string | null; labels: ({ name: string } | string)[]; pull_request?: unknown;
    }[];
    return rows.filter((r) => !r.pull_request).map((r) => ({ number: r.number, title: r.title, body: r.body ?? "", labels: r.labels.map((l) => (typeof l === "string" ? l : l.name)) }));
  }
  /** The exact REST requests an action needs (what dry-run prints and apply sends). */
  requestsFor(a: IssueAction): GhRequest[] {
    switch (a.type) {
      case "create":
        return [{ method: "POST", url: `${this.base}/issues`, body: a.payload }];
      case "update":
        return [
          { method: "PATCH", url: `${this.base}/issues/${a.number}`, body: a.payload },
          { method: "POST", url: `${this.base}/issues/${a.number}/comments`, body: { body: a.comment } },
        ];
      case "close":
        return [
          { method: "POST", url: `${this.base}/issues/${a.number}/comments`, body: { body: a.comment } },
          { method: "PATCH", url: `${this.base}/issues/${a.number}`, body: { state: "closed", state_reason: "completed" } },
        ];
      default:
        return [];
    }
  }
  async apply(actions: IssueAction[]): Promise<GhRequest[]> {
    for (const a of actions) for (const r of this.requestsFor(a)) await this.call(r);
    return this.sent.filter((r) => r.method !== "GET");
  }
}
