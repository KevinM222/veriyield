/**
 * Static gate for the Base Sepolia v2 monitor profile (config.sepolia-v2.json). Pure: no network, no CRE login.
 * Kept in its own file so it stays additive next to gates.mjs.
 */
const lower = (s) => String(s ?? "").toLowerCase();

/**
 * The v2 config must (a) have alerting off and no URL, (b) name the candidate
 * manifest path, (c) read the same feed as its hook, (d) use a six-field cron.
 * When the candidate is missing or not a live broadcast, address drift against
 * that file is not required: nothing is deployed yet.
 * @param {object} v2Config   parsed config.sepolia-v2.json
 * @param {object|null} manifest   parsed candidate manifest, or null when absent
 */
export function v2ConfigGate(v2Config, manifest) {
  const problems = [];
  const a = v2Config.alerting;
  if (!a || a.enabled !== false || a.relayUrl !== "") problems.push("alerting is on or has a URL");
  if (!/^\S+( \S+){5}$/.test(v2Config.cronSchedule ?? "")) problems.push("cron is not six fields");
  const s = v2Config.sepoliaV2;
  if (!s) return { ok: false, detail: 'config.sepolia-v2.json has no "sepoliaV2" profile' };
  if (s.candidateManifest !== "contracts/deployments/base-sepolia.v2.redeploy.json") {
    problems.push(`candidateManifest ${s.candidateManifest ?? "missing"} is not the redeploy candidate path`);
  }
  if (typeof s.expectShutdown !== "boolean") problems.push("expectShutdown must be a boolean");
  if (lower(s.hook?.priceFeed) !== lower(s.usdcUsdFeed)) problems.push("hook.priceFeed differs from usdcUsdFeed");
  if (!manifest || manifest.broadcast !== true) {
    return problems.length
      ? { ok: false, detail: `v2 config drift: ${problems.slice(0, 4).join("; ")}` }
      : { ok: true, detail: "candidate manifest is not a live broadcast yet; address checks wait for deploy, alerting off" };
  }
  const g = s.governance ?? {};
  const pairs = [
    ["vault", s.vault.vault, manifest.vault],
    ["usdc", s.vault.expectedAsset, manifest.usdc],
    ["strategy", s.vault.strategy, manifest.strategy],
    ["hook", s.vault.hook, manifest.hook],
    ["aUsdc", s.vault.aUsdc, manifest.aUsdc],
    ["usdcUsdFeed", s.usdcUsdFeed, manifest.usdcUsdFeed],
    ["hook.priceFeed", s.hook.priceFeed, manifest.usdcUsdFeed],
    ["hook.sequencerFeed", s.hook.sequencerFeed, manifest.sequencerBypass],
    ["guardian", g.guardian, manifest.guardian],
    ["guardianModule", g.guardianModule, manifest.guardianModule],
    ["allocator", g.allocator, manifest.allocator],
    ["allocatorGuard", g.allocatorGuard, manifest.allocatorGuard],
    ["reporter", g.reporter, manifest.reporter],
    ["roleManager", g.roleManager, manifest.roleManager],
    ["timelock48", g.timelock48, manifest.timelock48],
    ["timelock72", g.timelock72, manifest.timelock72],
    ["owner", s.holders?.owner, manifest.owner],
    ["deployer", s.holders?.deployer, manifest.deployer],
  ];
  for (const [n, x, y] of pairs) if (!x || !y || lower(x) !== lower(y)) problems.push(`${n} (config ${x ?? "missing"}, manifest ${y ?? "missing"})`);
  if (manifest.chainId !== 84532) problems.push(`manifest chainId ${manifest.chainId} is not 84532`);
  return problems.length
    ? { ok: false, detail: `v2 config drift: ${problems.slice(0, 4).join("; ")}${problems.length > 4 ? ` (+${problems.length - 4} more)` : ""}` }
    : { ok: true, detail: `${pairs.length} addresses match contracts/deployments/base-sepolia.v2.redeploy.json (chain 84532), alerting off` };
}
