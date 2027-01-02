/**
 * Pre-deploy gates that need no network and no CRE login (pure functions over file contents).
 * `scripts/predeploy-check.mjs` feeds them real files; the tests feed them fixtures.
 * None of these gates deploys anything; they only decide whether the repo is in a state worth
 * asking Kevin about.
 */

const lower = (s) => String(s ?? "").toLowerCase();

/** Secrets that must never be committed under cre/. */
const SECRET_PATTERNS = [
  [/0x[0-9a-fA-F]{64}\b/, "64-hex value (private-key shaped)"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "PEM private key"],
  [/\b(?:CRE_ETH_PRIVATE_KEY|CRE_API_KEY|PRIVATE_KEY|SECRET_KEY|API_KEY)\s*=\s*["']?[A-Za-z0-9_\-+/]{8,}/, "key assigned a value"],
  [/\b(?:xox[abp]-|gh[p]_|github_pa[t]_|sk-[A-Za-z0-9]{20,})/, "token-shaped string"],
  [/https:\/\/hooks\.slack\.com\/services\/\S+/, "Slack webhook URL"],
  [/https:\/\/(?:discord(?:app)?\.com)\/api\/webhooks\/\S+/, "Discord webhook URL"],
];

/** Files whose name alone is a problem. */
const FORBIDDEN_FILES = [/(^|\/)\.env(\.(?!example$|sample$|template$).*)?$/, /(^|\/)secrets\.ya?ml$/, /\.pem$/, /(^|\/)id_rsa/];

/**
 * @param {Record<string,string>} files path -> content (tracked files under cre/, minus lockfiles)
 * @returns {{ ok: boolean, detail: string }}
 */
export function secretScan(files) {
  const hits = [];
  for (const [path, text] of Object.entries(files)) {
    if (FORBIDDEN_FILES.some((re) => re.test(path))) hits.push(`${path}: forbidden file name`);
    for (const [re, label] of SECRET_PATTERNS) if (re.test(text)) hits.push(`${path}: ${label}`);
  }
  return hits.length
    ? { ok: false, detail: hits.slice(0, 5).join("; ") + (hits.length > 5 ? ` (+${hits.length - 5} more)` : "") }
    : { ok: true, detail: `${Object.keys(files).length} files scanned, no key, token or webhook patterns` };
}

/**
 * Nothing in package scripts or CI may deploy, broadcast or request access.
 * @param {Record<string,string>} files path -> content (package.json, workflow yml)
 */
export function forbiddenCommandScan(files) {
  const bad = /(cre\s+workflow\s+(deploy|activate|delete)|cre\s+account\s+access|--broadcast\b|cre\s+secrets\s+create|cre\s+account\s+link-key)/;
  const hits = [];
  for (const [path, text] of Object.entries(files)) {
    text.split("\n").forEach((line, i) => {
      if (bad.test(line) && !/^\s*(#|\/\/)/.test(line)) hits.push(`${path}:${i + 1}`);
    });
  }
  return hits.length ? { ok: false, detail: `deploy/broadcast command found at ${hits.join(", ")}` } : { ok: true, detail: `${Object.keys(files).length} files: no deploy, broadcast, secrets or access commands` };
}

/**
 * Targets that may ever be deployed. Everything else in workflow.yaml must stay "Do not deploy".
 * Adding a name here is a reviewed change; it does not by itself allow a deploy (see deployOptInGate).
 */
export const DEPLOYABLE_TARGETS = ["sepolia-settings"];
/** The environment variable that must name the target before a deploy is allowed. */
export const DEPLOY_OPT_IN_ENV = "VERIYIELD_CRE_DEPLOY_OK";

const targetBlocks = (yamlText) =>
  yamlText
    .split(/^(?=[a-z][\w-]*-settings:)/m)
    .map((b) => ({ name: /^([a-z][\w-]*-settings):/.exec(b)?.[1], text: b }))
    .filter((b) => b.name);

/**
 * workflow.yaml (static, no opt-in needed, runs in CI):
 *  - every target except DEPLOYABLE_TARGETS carries "Do not deploy";
 *  - a deployable target must NOT carry it, must be marked "Deploy candidate", use the private registry,
 *    no secrets file, a non-"-sim" workflow name and its own config, so it is unambiguous what a deploy ships.
 * Whether a deploy may actually happen is decided separately by deployOptInGate.
 */
export function workflowYamlGate(yamlText) {
  const blocks = targetBlocks(yamlText);
  const names = blocks.map((b) => b.name);
  if (blocks.length < 2) return { ok: false, detail: `expected at least two targets, found ${blocks.length}` };
  const problems = [];
  const candidates = [];
  for (const b of blocks) {
    const noted = /Do not deploy/i.test(b.text);
    if (!DEPLOYABLE_TARGETS.includes(b.name)) {
      if (!noted) problems.push(`${b.name} is missing its "Do not deploy" note`);
      continue;
    }
    candidates.push(b.name);
    if (noted) problems.push(`${b.name} is a deploy candidate but still says "Do not deploy"`);
    if (!/Deploy candidate/.test(b.text)) problems.push(`${b.name} is missing its "Deploy candidate" marker comment`);
    const wf = /workflow-name:\s*"([^"]+)"/.exec(b.text)?.[1] ?? "";
    if (!wf || /-sim$/.test(wf)) problems.push(`${b.name} workflow-name "${wf}" is empty or still a simulation name`);
    if (!/deployment-registry:\s*"private"/.test(b.text)) problems.push(`${b.name} must use deployment-registry "private" (no wallet, no gas)`);
    if (!/secrets-path:\s*""/.test(b.text)) problems.push(`${b.name} must have secrets-path ""`);
    if (!/config-path:\s*"\.\/config\.sepolia\.json"/.test(b.text)) problems.push(`${b.name} must use ./config.sepolia.json`);
  }
  const unknown = DEPLOYABLE_TARGETS.filter((t) => !names.includes(t));
  if (unknown.length) problems.push(`deployable target missing: ${unknown.join(", ")}`);
  if (problems.length) return { ok: false, detail: problems.slice(0, 4).join("; ") };
  const noted = blocks.length - candidates.length;
  return { ok: true, detail: `${blocks.length} targets (${names.join(", ")}): ${noted} marked "Do not deploy", ${candidates.join(", ")} is the read-only deploy candidate (private registry)` };
}

/**
 * Explicit opt-in. A deploy is blocked unless VERIYIELD_CRE_DEPLOY_OK names exactly the target.
 * It only ever allows a target in DEPLOYABLE_TARGETS, and a comma list is not accepted.
 * @param {Record<string,string|undefined>} env
 */
export function deployOptInGate(env, target = "sepolia-settings") {
  const v = (env[DEPLOY_OPT_IN_ENV] ?? "").trim();
  if (!DEPLOYABLE_TARGETS.includes(target)) return { ok: false, detail: `${target} is not a deployable target (allowed: ${DEPLOYABLE_TARGETS.join(", ")})` };
  if (v === target) return { ok: true, detail: `${DEPLOY_OPT_IN_ENV}=${target}` };
  return {
    ok: false,
    detail: v ? `${DEPLOY_OPT_IN_ENV}="${v}" does not equal "${target}"` : `deploy blocked: set ${DEPLOY_OPT_IN_ENV}=${target} only after Kevin's explicit approval`,
  };
}

/** Alerting must be off and carry no URL in every committed config. */
export function alertingOffGate(configs) {
  const bad = Object.entries(configs)
    .filter(([, c]) => !c.alerting || c.alerting.enabled !== false || c.alerting.relayUrl !== "")
    .map(([n]) => n);
  return bad.length ? { ok: false, detail: `alerting is on or has a URL in: ${bad.join(", ")}` } : { ok: true, detail: `alerting disabled with empty relayUrl in ${Object.keys(configs).join(", ")}` };
}

/** Committed Sepolia config addresses must equal the Vault bot's manifest. */
export function manifestGate(sepoliaConfig, manifest) {
  const s = sepoliaConfig.sepolia;
  const g = s.governance ?? {};
  const pairs = [
    ["vault", s.vault.vault, manifest.vault],
    ["usdc", s.vault.expectedAsset, manifest.usdc],
    ["strategy", s.vault.strategy, manifest.strategy],
    ["hook", s.vault.hook, manifest.hook],
    ["aUsdc", s.vault.aUsdc, manifest.aUsdc],
    ["usdcUsdFeed", s.usdcUsdFeed, manifest.usdcUsdFeed],
    ["guardian", g.guardian, manifest.guardian],
    ["guardianModule", g.guardianModule, manifest.guardianModule],
    ["allocator", g.allocator, manifest.allocator],
    ["allocatorGuard", g.allocatorGuard, manifest.allocatorGuard],
    ["reporter", g.reporter, manifest.reporter],
    ["roleManager", g.roleManager, manifest.roleManager],
    ["timelock48", g.timelock48, manifest.timelock48],
    ["timelock72", g.timelock72, manifest.timelock72],
  ];
  const bad = pairs.filter(([, a, b]) => !a || !b || lower(a) !== lower(b)).map(([n, a, b]) => `${n} (config ${a ?? "missing"}, manifest ${b ?? "missing"})`);
  if (manifest.chainId !== 84532) bad.push(`manifest chainId ${manifest.chainId} is not 84532`);
  return bad.length ? { ok: false, detail: `drift: ${bad.join("; ")}` } : { ok: true, detail: `${pairs.length} addresses match contracts/deployments/base-sepolia.json (chain 84532)` };
}

/** Basic sanity on the committed configs that the schema cannot know about. */
export function configSanityGate(monitorConfig, sepoliaConfig) {
  const problems = [];
  const m = monitorConfig.monitor;
  const seen = new Set();
  for (const c of m.chains) {
    for (const f of c.feeds) {
      const key = lower(f.address);
      if (seen.has(`${c.id}:${key}`)) problems.push(`duplicate feed address on ${c.id}`);
      seen.add(`${c.id}:${key}`);
      if (!/^https:\/\/docs\.chain\.link\//.test(f.source)) problems.push(`${c.id} ${f.pair}: source is not a docs.chain.link page`);
    }
    if (c.aave && !/^https:\/\/github\.com\/bgd-labs\/aave-address-book\//.test(c.aave.source)) problems.push(`${c.id}: aave source is not the Aave address book`);
  }
  if (m.chains.length > 15) problems.push(`${m.chains.length} chains exceeds CRE's 15 reads per run`);
  for (const [n, c] of [["monitor", monitorConfig], ["sepolia", sepoliaConfig]]) {
    if (!/^\S+( \S+){5}$/.test(c.cronSchedule)) problems.push(`${n}: cron is not six fields`);
  }
  return problems.length ? { ok: false, detail: problems.slice(0, 4).join("; ") } : { ok: true, detail: `${m.chains.length} chains, every feed sourced from docs.chain.link, six-field cron, reads within CRE's limit` };
}

/** Evaluate a simulation result for the pre-deploy gate: it must be a full, clean pass. */
export function simulationGate(label, report, expectedChecks) {
  if (!report) return { ok: false, detail: `${label}: no report returned` };
  if (!report.ok || report.severity !== "ok") return { ok: false, detail: `${label}: ${report.summary}` };
  const n = report.checks?.length ?? 0;
  if (expectedChecks && n !== expectedChecks) return { ok: false, detail: `${label}: ${n} checks ran, expected ${expectedChecks}` };
  if (report.alertDelivery?.status !== "disabled") return { ok: false, detail: `${label}: alert delivery is "${report.alertDelivery?.status}", expected "disabled" for committed configs` };
  return { ok: true, detail: `${label}: ${report.summary}` };
}

/**
 * Static sanity for the Solana profile (no network): sources are docs.chain.link RDD references, the
 * cross-check points at a configured feed, the read fits one getMultipleAccounts call, the cron is six
 * fields and project.yaml has both RPCs for the solana-settings target.
 * @param {object} solanaConfig   parsed config.solana.json
 * @param {string} projectYaml    text of cre/project.yaml
 */
export function solanaConfigGate(solanaConfig, projectYaml) {
  const s = solanaConfig.solana;
  const problems = [];
  if (!s) return { ok: false, detail: "config.solana.json has no solana profile" };
  if (!/^\S+( \S+){5}$/.test(solanaConfig.cronSchedule)) problems.push("cron is not six fields");
  if (s.feeds.length > 10) problems.push("more than 10 accounts in one getMultipleAccounts (public RPC limit)");
  if (new Set(s.feeds.map((f) => f.transmissionsAccount)).size !== s.feeds.length) problems.push("duplicate Transmissions account");
  for (const f of s.feeds) {
    if (!/\(RDD solana-mainnet, path [a-z0-9-]+\)/.test(f.source) || !/^https:\/\/docs\.chain\.link\//.test(f.source)) problems.push(`${f.id}: source is not a docs.chain.link RDD solana-mainnet reference`);
    if (f.kind === "stablecoin") problems.push(`${f.id}: no official USDC/USD or other USD-stablecoin feed is monitored on Solana here; do not add one without a docs source`);
  }
  for (const c of s.crossChecks ?? []) {
    if (!/\(RDD [a-z0-9-]+, path [a-z0-9-]+\)/.test(c.source) || !/^https:\/\/docs\.chain\.link\//.test(c.source)) problems.push(`cross-check ${c.feedId}: source is not a docs.chain.link RDD reference`);
  }
  const block = projectYaml.split(/^solana-settings:/m)[1] ?? "";
  const rpcs = [...block.matchAll(/chain-name:\s*(\S+)/g)].map((m) => m[1]);
  for (const need of [s.chainName, ...(s.crossChecks ?? []).map((c) => c.chainName)]) if (!rpcs.includes(need)) problems.push(`project.yaml solana-settings has no RPC for ${need}`);
  return problems.length ? { ok: false, detail: problems.slice(0, 4).join("; ") } : { ok: true, detail: `${s.feeds.length} feed(s) in one read, ${(s.crossChecks ?? []).length} cross-check(s), docs.chain.link sources, RPCs in project.yaml` };
}

/** A live (non-CRE) Solana harness report must be a clean pass of exactly `expectedChecks` checks. */
export function solanaLiveGate(report, expectedChecks) {
  if (!report) return { ok: false, detail: "solana live read: no report returned" };
  if (!report.ok || report.severity !== "ok") return { ok: false, detail: `solana live read: ${report.summary}` };
  const n = report.checks?.length ?? 0;
  if (expectedChecks && n !== expectedChecks) return { ok: false, detail: `solana live read: ${n} checks ran, expected ${expectedChecks}` };
  return { ok: true, detail: `solana live read: ${report.summary}` };
}

/**
 * The scheduled live-monitor workflow must stay read-only and secret-free:
 * minimal permissions (contents: read, issues: write only), a timeout, a concurrency group, a cron and
 * workflow_dispatch, version-pinned actions, no pull_request_target, and no secrets except the built-in GITHUB_TOKEN.
 * @param {string} yamlText   text of .github/workflows/cre-live-monitor.yml
 */
export function liveMonitorWorkflowGate(yamlText) {
  const problems = [];
  const lines = yamlText.split("\n").filter((l) => !/^\s*#/.test(l));
  const text = lines.join("\n");
  if (/pull_request_target/.test(text)) problems.push("uses pull_request_target");
  if (!/^permissions:\s*\n\s+contents:\s*read\s*$/m.test(text)) problems.push("top-level permissions must be exactly contents: read");
  const writes = [...text.matchAll(/^\s+([a-z-]+):\s*write\s*$/gm)].map((m) => m[1]);
  const extra = writes.filter((w) => w !== "issues");
  if (extra.length) problems.push(`write permission beyond issues: ${[...new Set(extra)].join(", ")}`);
  if (/\bwrite-all\b|permissions:\s*write/.test(text)) problems.push("write-all permissions");
  if (!/timeout-minutes:\s*\d+/.test(text)) problems.push("no timeout-minutes");
  if (!/^concurrency:/m.test(text)) problems.push("no concurrency group");
  if (!/cron:\s*"[^"]+"/.test(text)) problems.push("no cron schedule");
  else for (const m of text.matchAll(/cron:\s*"([^"]+)"/g)) if (m[1].trim().split(/\s+/).length !== 5) problems.push(`cron "${m[1]}" is not five fields`);
  if (!/workflow_dispatch:/.test(text)) problems.push("no workflow_dispatch");
  for (const m of text.matchAll(/uses:\s*(\S+)/g)) if (!/@(v\d+(\.\d+)*|[0-9a-f]{40})$/.test(m[1])) problems.push(`action ${m[1]} is not version-pinned`);
  const secretRefs = [...text.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]).filter((n) => n !== "GITHUB_TOKEN");
  if (secretRefs.length) problems.push(`references secrets: ${[...new Set(secretRefs)].join(", ")}`);
  if (/cre\s+(workflow|account|secrets)\b/.test(text)) problems.push("calls the cre CLI");
  if (!/github\.event\.repository\.fork == false/.test(text)) problems.push("no fork guard");
  return problems.length ? { ok: false, detail: problems.slice(0, 4).join("; ") } : { ok: true, detail: "cron + dispatch, contents: read (+ issues: write at job level), timeout, concurrency, pinned actions, no secrets beyond GITHUB_TOKEN, fork-guarded" };
}

/**
 * Writer static gate. The committed writer still points at the shut v2 vault and
 * placeholder adapters. This gate checks that shape. It does not approve a deploy.
 */
/** Read a CCIP selector from raw manifest text so JSON.parse cannot round it. */
export function rawManifestSelector(text) {
  const match = /"ccipChainSelector"\s*:\s*"?(\d+)"?/.exec(String(text ?? ""));
  return match ? match[1] : null;
}

export function selectorsMatch(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  if (!/^\d+$/.test(left) || !/^\d+$/.test(right)) return false;
  return BigInt(left) === BigInt(right);
}

/** Every configured chain matches its manifest. A missing vault, a mainnet row, or a blocked allocation stays unready. */
export function multichainGate(catalog, manifests) {
  const problems = [];
  const rows = catalog?.chains ?? [];
  if (rows.length < 11) problems.push(`expected 11 chain rows, found ${rows.length}`);
  for (const row of rows) {
    const manifest = manifests[row.name];
    if (!manifest) {
      problems.push(`${row.name}: manifest missing`);
      continue;
    }
    if (Number(manifest.chainId) !== Number(row.chainId)) problems.push(`${row.name}: chainId drift`);
    const rawSelector = manifest.rawCcipChainSelector ?? null;
    if (!selectorsMatch(String(row.ccipChainSelector ?? ""), String(rawSelector ?? ""))) {
      problems.push(`${row.name}: CCIP selector drift`);
    }
    if (String(manifest.sequencerMode) !== String(row.sequencerMode)) problems.push(`${row.name}: sequencerMode drift`);
    if (lower(manifest.usdcUsdFeed) !== lower(row.usdcUsdFeed)) problems.push(`${row.name}: USDC/USD feed drift`);
    if (lower(manifest.creForwarder) !== lower(row.creForwarder)) problems.push(`${row.name}: forwarder drift`);
    if (Number(row.gasLimit) > 10_000_000) problems.push(`${row.name}: gasLimit above CRE 10M cap`);
    if (row.mainnet && row.rebalancerEnabled) problems.push(`${row.name}: mainnet rebalancer must stay disabled`);
    if (!manifest.vault) problems.push(`${row.name}: vault TODO`);
  }
  const blocked = problems.filter((p) => p.endsWith("vault TODO"));
  const hard = problems.filter((p) => !p.endsWith("vault TODO"));
  if (hard.length) return { ok: false, detail: hard.slice(0, 4).join("; ") };
  return {
    ok: true,
    detail: `${rows.length} chains match their manifests; ${blocked.length} stay blocked until a vault is deployed`,
  };
}

/**
 * Mainnet deploy readiness. Fails when any mainnet row has an empty vault, a
 * placeholder address, or no explicit approval. Must pass before any mainnet deploy.
 * Testnet CI uses multichainGate, which stays informational about empty vaults.
 */
export function mainnetReadinessGate(catalog, manifests, { approved = false } = {}) {
  const problems = [];
  if (!approved) problems.push("mainnet deploy approval missing");
  for (const row of catalog?.chains ?? []) {
    if (!row.mainnet) continue;
    const manifest = manifests[row.name] ?? {};
    if (!manifest.vault) problems.push(`${row.name}: empty vault`);
    const placeholders = [manifest.vault, manifest.guard, manifest.strategy, manifest.keeper, row.vault];
    if (placeholders.some((v) => !v || /^0x0+$/.test(String(v)))) problems.push(`${row.name}: placeholder address`);
  }
  return problems.length
    ? { ok: false, detail: problems.slice(0, 6).join("; ") }
    : { ok: true, detail: "every mainnet row has a vault and an explicit approval" };
}

export function writerGate(yamlText, writerCfg, v2Cfg) {
  const problems = [];
  if (!/Do not deploy/i.test(yamlText)) problems.push('writer workflow.yaml is missing its "Do not deploy" note');
  if (!/deployment-registry:\s*"private"/.test(yamlText)) problems.push('writer must use deployment-registry "private"');
  if (!/workflow-name:\s*"[^"]*-sim"/.test(yamlText)) problems.push("writer workflow-name must stay a simulation name");
  for (const key of ["keeperSchedule", "rebalancerSchedule"]) {
    if (!/^\S+( \S+){5}$/.test(writerCfg[key] ?? "")) problems.push(`${key} is not six fields`);
  }
  if (lower(writerCfg.keeperAdapter) !== "0x0000000000000000000000000000000000000001") problems.push("keeperAdapter is not the placeholder");
  if (lower(writerCfg.rebalancerAdapter) !== "0x0000000000000000000000000000000000000002") problems.push("rebalancerAdapter is not the placeholder");
  const v2 = v2Cfg.sepoliaV2 ?? {};
  if (lower(writerCfg.vault) !== lower(v2.vault?.vault)) problems.push("writer vault differs from config.sepolia-v2.json");
  if (lower(writerCfg.strategy) !== lower(v2.vault?.strategy)) problems.push("writer strategy differs from config.sepolia-v2.json");
  if (lower(writerCfg.guard) !== lower(v2.governance?.allocatorGuard)) problems.push("writer guard differs from config.sepolia-v2.json");
  if (writerCfg.rebalancer?.proposalBlockedFromTier !== "WARNING") problems.push("proposalBlockedFromTier must stay WARNING");
  return problems.length
    ? { ok: false, detail: problems.slice(0, 4).join("; ") }
    : { ok: true, detail: "writer is simulation-only, placeholders set, addresses match the current v2 config; repoint before deploy" };
}
