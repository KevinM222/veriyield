/**
 * Command line for `npm run monitor:live` (see ../scripts/monitor-live.ts). All side effects are injected so
 * the tests drive it with a fake chain and a fake GitHub. Exit codes: 0 ok, 1 warning, 2 critical,
 * 3 the harness itself could not run (bad flag or config); issue-API trouble never changes 0/1/2.
 */
import { configSchema, type Config } from "./config";
import { candidateManifestAbs, hydrateV2Profile, readCandidateManifest } from "./loadV2Config";
import { GitHubIssues, planIssues, type GhRequest, type IssueAction } from "./issues";
import { httpTransport, PROFILES, runLive, toMarkdown, type LiveEnvelope, type ProfileName, type RpcMap, type Transport } from "./live";
import defaultRpcs from "./live.rpcs.json";

export type CliDeps = {
  transport?: Transport;
  fetchImpl?: typeof fetch;
  readText: (path: string) => string;
  writeText: (path: string, text: string) => void;
  appendText: (path: string, text: string) => void;
  mkdir: (path: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  out: (s: string) => void;
  err: (s: string) => void;
};

const CONFIG_FILES: Record<ProfileName, string> = { monitor: "config.simulation.json", sepolia: "config.sepolia.json", sepoliaV2: "config.sepolia-v2.json", solana: "config.solana.json" };

export const USAGE = `monitor:live — run the VeriYield CRE checks against public RPCs (read-only; no CRE login, keys or secrets)

  --profile <all|monitor,sepolia,sepoliaV2,solana>   default all
  --json                  print the report JSON (schema veriyield.monitor.live/v1) instead of the summary
  --markdown              print the markdown report
  --out <dir>             write report.json, report.md and issues.json there
  --config-monitor|--config-sepolia|--config-sepoliaV2|--config-solana <file>   local failure-injection copies
  --rpc <chain>=<url>[,<url>]   override a chain's endpoint list (repeatable)
  --confirm-delay <seconds>     re-read an unhealthy profile once after this delay (default 0)
  --aligned-recheck on|off      re-check a failing cross-chain spread on aligned latest reads (default on)
  --issues-min <warning|critical>  lowest severity that opens an issue (default warning)
  --issues <off|dry-run|apply>  default off. dry-run prints the GitHub requests it WOULD make and sends none.
                                apply needs GITHUB_ACTIONS=true, GITHUB_TOKEN and GITHUB_REPOSITORY.
Exit code: 0 ok, 1 warning, 2 critical, 3 harness error.`;

type Parsed = {
  profiles: ProfileName[];
  json: boolean;
  markdown: boolean;
  outDir?: string;
  configs: Partial<Record<ProfileName, string>>;
  rpcs: RpcMap;
  confirmDelay: number;
  alignedRecheck: boolean;
  issues: "off" | "dry-run" | "apply";
  issuesMin: "warning" | "critical";
  help: boolean;
};

export function parseArgs(argv: string[]): Parsed {
  const p: Parsed = { profiles: [...PROFILES], json: false, markdown: false, configs: {}, rpcs: {}, confirmDelay: 0, alignedRecheck: true, issues: "off", issuesMin: "warning", help: false };
  const val = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    switch (a) {
      case "--help":
      case "-h":
        p.help = true;
        break;
      case "--json":
        p.json = true;
        break;
      case "--markdown":
        p.markdown = true;
        break;
      case "--profile": {
        const v = val(i++, a);
        const list = v === "all" ? [...PROFILES] : v.split(",");
        const bad = list.filter((x) => !PROFILES.includes(x as ProfileName));
        if (bad.length) throw new Error(`unknown profile "${bad[0]}" (use all, ${PROFILES.join(", ")})`);
        p.profiles = list as ProfileName[];
        break;
      }
      case "--out":
        p.outDir = val(i++, a);
        break;
      case "--config-monitor":
      case "--config-sepolia":
      case "--config-sepoliaV2":
      case "--config-solana":
        p.configs[a.slice("--config-".length) as ProfileName] = val(i++, a);
        break;
      case "--rpc": {
        const v = val(i++, a);
        const eq = v.indexOf("=");
        if (eq < 1) throw new Error("--rpc expects chain=url[,url]");
        const urls = v.slice(eq + 1).split(",").filter(Boolean);
        if (!urls.length || urls.some((u) => !/^https?:\/\//.test(u))) throw new Error("--rpc urls must start with http(s)://");
        p.rpcs[v.slice(0, eq)] = urls;
        break;
      }
      case "--confirm-delay": {
        const n = Number(val(i++, a));
        if (!Number.isFinite(n) || n < 0 || n > 600) throw new Error("--confirm-delay must be 0-600 seconds");
        p.confirmDelay = n;
        break;
      }
      case "--aligned-recheck": {
        const v = val(i++, a);
        if (v !== "on" && v !== "off") throw new Error("--aligned-recheck must be on or off");
        p.alignedRecheck = v === "on";
        break;
      }
      case "--issues": {
        const v = val(i++, a);
        if (v !== "off" && v !== "dry-run" && v !== "apply") throw new Error("--issues must be off, dry-run or apply");
        p.issues = v;
        break;
      }
      case "--issues-min": {
        const v = val(i++, a);
        if (v !== "warning" && v !== "critical") throw new Error("--issues-min must be warning or critical");
        p.issuesMin = v;
        break;
      }
      default:
        throw new Error(`unknown option ${a}`);
    }
  }
  return p;
}

export async function runCli(argv: string[], env: Record<string, string | undefined>, d: CliDeps, baseDir: string): Promise<number> {
  let args: Parsed;
  const configs: Partial<Record<ProfileName, Config>> = {};
  try {
    args = parseArgs(argv);
    if (args.help) {
      d.out(`${USAGE}\n`);
      return 0;
    }
    if (args.issues === "apply") {
      if (env.GITHUB_ACTIONS !== "true") throw new Error("--issues apply only runs inside GitHub Actions (GITHUB_ACTIONS=true); use dry-run locally");
      if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) throw new Error("--issues apply needs GITHUB_TOKEN and GITHUB_REPOSITORY");
    }
    for (const n of args.profiles) {
      const path = args.configs[n] ?? `${baseDir}/${CONFIG_FILES[n]}`;
      const cfg = configSchema.parse(JSON.parse(d.readText(path)));
      if (!cfg[n]) throw new Error(`${path} has no "${n}" profile`);
      if (n === "sepoliaV2" && cfg.sepoliaV2) {
        const repoRoot = `${baseDir}/../..`;
        const manifestPath = candidateManifestAbs(repoRoot, cfg.sepoliaV2);
        cfg.sepoliaV2 = hydrateV2Profile(cfg.sepoliaV2, readCandidateManifest(d.readText, manifestPath));
      }
      configs[n] = cfg;
    }
  } catch (e) {
    d.err(`monitor:live: ${e instanceof Error ? e.message : String(e)}\n`);
    return 3;
  }

  const transport = d.transport ?? httpTransport({ rpcs: { ...(defaultRpcs as RpcMap), ...args.rpcs }, fetchImpl: d.fetchImpl, sleep: d.sleep });
  const env1: LiveEnvelope = await runLive(configs, transport, { now: d.now, sleep: d.sleep, confirmDelayMs: args.confirmDelay * 1000, alignedRecheck: args.alignedRecheck });
  const markdown = toMarkdown(env1);

  // ---- issues (off by default)
  let actions: IssueAction[] = [];
  let requests: GhRequest[] = [];
  let issuesError: string | undefined;
  if (args.issues !== "off") {
    const runUrl = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : undefined;
    try {
      const repo = env.GITHUB_REPOSITORY ?? "owner/repo";
      const gh = new GitHubIssues({ repo, token: env.GITHUB_TOKEN, fetchImpl: d.fetchImpl });
      // dry-run lists existing issues only if a token is present (read-only GET); otherwise assumes none.
      const open = args.issues === "apply" || env.GITHUB_TOKEN ? await gh.listOpen() : [];
      actions = planIssues(env1, open, runUrl, args.issuesMin);
      requests = actions.flatMap((a) => gh.requestsFor(a));
      if (args.issues === "apply") await gh.apply(actions);
    } catch (e) {
      issuesError = e instanceof Error ? e.message : String(e);
      d.err(`monitor:live: issue handling failed (the monitor result is unaffected): ${issuesError}\n`);
    }
  }
  const issuesDoc = { mode: args.issues, actions, requests: args.issues === "dry-run" ? requests : undefined, sent: args.issues === "apply" && !issuesError ? requests : undefined, error: issuesError };

  if (args.outDir) {
    d.mkdir(args.outDir);
    d.writeText(`${args.outDir}/report.json`, `${JSON.stringify(env1, null, 2)}\n`);
    d.writeText(`${args.outDir}/report.md`, markdown);
    d.writeText(`${args.outDir}/issues.json`, `${JSON.stringify(issuesDoc, null, 2)}\n`);
  }
  if (env.GITHUB_STEP_SUMMARY) {
    const issuesNote = args.issues === "off" ? "" : `\n\nIssues (${args.issues}): ${actions.map((a) => `${a.profile}=${a.type}`).join(", ") || "none"}${issuesError ? ` — ERROR: ${issuesError}` : ""}\n`;
    d.appendText(env.GITHUB_STEP_SUMMARY, `${markdown}${issuesNote}`);
  }

  if (args.json) d.out(`${JSON.stringify(env1, null, 2)}\n`);
  else if (args.markdown) d.out(markdown);
  else {
    d.out(`VeriYield live monitor (public RPCs, NOT a CRE run) - ${env1.summary} (severity ${env1.severity})\n`);
    for (const n of PROFILES) {
      const r = env1.profiles[n];
      if (!r) continue;
      d.out(`\n[${n}] ${r.summary} (severity ${r.severity})\n`);
      const shown = r.checks.length <= 12 ? r.checks : r.checks.filter((c) => c.status === "fail");
      for (const c of shown) d.out(`  [${c.status.toUpperCase()}] ${c.name}: ${c.detail}\n`);
      if (r.alert) d.out(`  ALERT ${r.alert}\n`);
    }
  }
  if (args.issues === "dry-run") {
    d.out(`\nISSUES (dry-run: nothing was sent). ${actions.map((a) => `${a.profile}=${a.type}`).join(", ")}\n`);
    for (const r of requests) d.out(`  ${r.method} ${r.url}\n${r.body ? `    ${JSON.stringify(r.body).slice(0, 1200)}\n` : ""}`);
  }
  return env1.exitCode;
}
