/**
 * Static gate for the Base Sepolia v2 monitor profile (config.sepolia-v2.json). Pure: no network, no CRE login.
 * Kept in its own file so it stays additive next to gates.mjs.
 */
const lower = (s) => String(s ?? "").toLowerCase();

/**
 * The v2 config must (a) have alerting off and no URL, (b) carry exactly the addresses of the v2 deployments file
 * (`contracts/deployments/base-sepolia.v2.json`), (c) read the same feed as its hook, (d) use a six-field cron.
 * @param {object} v2Config   parsed config.sepolia-v2.json
 * @param {object} manifest   parsed contracts/deployments/base-sepolia.v2.json
 */
export function v2ConfigGate(v2Config, manifest) {
  const problems = [];
  const a = v2Config.alerting;
  if (!a || a.enabled !== false || a.relayUrl !== "") problems.push("alerting is on or has a URL");
  if (!/^\S+( \S+){5}$/.test(v2Config.cronSchedule ?? "")) problems.push("cron is not six fields");
  const s = v2Config.sepoliaV2;
  if (!s) return { ok: false, detail: 'config.sepolia-v2.json has no "sepoliaV2" profile' };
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
  if (lower(s.hook.priceFeed) !== lower(s.usdcUsdFeed)) problems.push("hook.priceFeed differs from usdcUsdFeed");
  if (!s.candidateManifest) problems.push("candidateManifest is missing");
  if (s.candidateManifest && s.manifest && s.candidateManifest !== s.manifest) {
    problems.push(`candidateManifest ${s.candidateManifest} differs from manifest ${s.manifest}`);
  }
  if (typeof s.expectShutdown !== "boolean") problems.push("expectShutdown must be a boolean");
  return problems.length
    ? { ok: false, detail: `v2 config drift: ${problems.slice(0, 4).join("; ")}${problems.length > 4 ? ` (+${problems.length - 4} more)` : ""}` }
    : { ok: true, detail: `${pairs.length} addresses match contracts/deployments/base-sepolia.v2.json (chain 84532), alerting off` };
}
