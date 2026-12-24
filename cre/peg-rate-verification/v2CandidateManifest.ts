/**
 * THE cutover switch for the Base Sepolia v2 monitor profile.
 *
 * Change this one path (and the matching `candidateManifest` field in
 * config.sepolia-v2.json) to switch the live monitor. The fresh v2 redeploy
 * writes `contracts/deployments/base-sepolia.v2.redeploy.json`. That file is
 * gitignored and is not a live broadcast until `"broadcast": true`.
 *
 * Do not invent addresses here. The file this path names is the source.
 * A missing file, or a dry-run with broadcast false, is pending: the live
 * monitor keeps checking the current v2 deployment and notes that the
 * candidate is not live yet.
 */
export const V2_CANDIDATE_MANIFEST = "contracts/deployments/base-sepolia.v2.redeploy.json";

export type V2CandidateManifest = {
  chainId: number;
  usdc: string;
  aUsdc: string;
  usdcUsdFeed: string;
  vault: string;
  strategy: string;
  hook: string;
  sequencerBypass: string;
  guardian: string;
  guardianModule: string;
  allocator: string;
  allocatorGuard: string;
  reporter: string;
  roleManager: string;
  timelock48: string;
  timelock72: string;
  deployer: string;
  owner: string;
  proposer2?: string;
};

const ADDRESS_KEYS = [
  "usdc",
  "aUsdc",
  "usdcUsdFeed",
  "vault",
  "strategy",
  "hook",
  "sequencerBypass",
  "guardian",
  "guardianModule",
  "allocator",
  "allocatorGuard",
  "reporter",
  "roleManager",
  "timelock48",
  "timelock72",
  "deployer",
  "owner",
] as const;

const isAddress = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

export function parseV2CandidateManifest(raw: unknown): V2CandidateManifest {
  if (!raw || typeof raw !== "object") throw new Error("v2 candidate manifest is not an object");
  const m = raw as Record<string, unknown>;
  if (m.chainId !== 84532) throw new Error(`v2 candidate manifest chainId ${String(m.chainId)} is not 84532`);
  for (const k of ADDRESS_KEYS) {
    if (!isAddress(m[k])) throw new Error(`v2 candidate manifest missing address ${k}`);
  }
  if (m.proposer2 !== undefined && !isAddress(m.proposer2)) throw new Error("v2 candidate manifest proposer2 is not an address");
  return m as unknown as V2CandidateManifest;
}

/** True only when the candidate is a live broadcast with every required address. */
export function candidateManifestIsLive(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const m = raw as Record<string, unknown>;
  if (m.broadcast !== true || m.chainId !== 84532) return false;
  try {
    parseV2CandidateManifest(raw);
    return true;
  } catch {
    return false;
  }
}

const lc = (a: string) => a.toLowerCase();

function rewriteHolder(holder: string, from: Record<string, string>, to: V2CandidateManifest): string {
  if (holder === "self") return holder;
  for (const [k, prev] of Object.entries(from)) {
    const next = (to as unknown as Record<string, unknown>)[k];
    if (lc(holder) === lc(prev) && isAddress(next)) return next;
  }
  return holder;
}

/**
 * Overlay the candidate manifest onto a parsed sepoliaV2 profile. Policy
 * numbers stay in the profile. Addresses come from the manifest.
 */
export function hydrateSepoliaV2<T extends {
  candidateManifest?: string;
  manifest: string;
  usdcUsdFeed: string;
  vault: { vault: string; expectedAsset: string; strategy?: string; hook?: string; aUsdc?: string };
  hook: { priceFeed: string; sequencerFeed: string };
  governance?: {
    guardian: string;
    guardianModule: string;
    allocator: string;
    allocatorGuard: string;
    reporter: string;
    roleManager: string;
    timelock48: string;
    timelock72: string;
  };
  holders: {
    owner: string;
    deployer: string;
    tempSigners: string[];
    timelockRoles: { holder: string; label: string; expected: string[]; temporary?: boolean }[];
    vaultRoles: { holder: string; label: string; mask: number }[];
  };
  rebalancer?: { ethUsdFeed: string; weth: string; receiver: string | null; tradingStrategy: string | null };
}>(cfg: T, manifest: V2CandidateManifest): T {
  const prev: Record<string, string> = {
    usdc: cfg.vault.expectedAsset,
    aUsdc: cfg.vault.aUsdc ?? "",
    usdcUsdFeed: cfg.usdcUsdFeed,
    vault: cfg.vault.vault,
    strategy: cfg.vault.strategy ?? "",
    hook: cfg.vault.hook ?? "",
    sequencerBypass: cfg.hook.sequencerFeed,
    guardian: cfg.governance?.guardian ?? "",
    guardianModule: cfg.governance?.guardianModule ?? "",
    allocator: cfg.governance?.allocator ?? "",
    allocatorGuard: cfg.governance?.allocatorGuard ?? "",
    reporter: cfg.governance?.reporter ?? "",
    roleManager: cfg.governance?.roleManager ?? "",
    timelock48: cfg.governance?.timelock48 ?? "",
    timelock72: cfg.governance?.timelock72 ?? "",
    deployer: cfg.holders.deployer,
    owner: cfg.holders.owner,
  };
  const next = structuredClone(cfg);
  next.manifest = next.candidateManifest ?? next.manifest;
  next.vault.vault = manifest.vault;
  next.vault.expectedAsset = manifest.usdc;
  next.vault.strategy = manifest.strategy;
  next.vault.hook = manifest.hook;
  next.vault.aUsdc = manifest.aUsdc;
  next.usdcUsdFeed = manifest.usdcUsdFeed;
  next.hook.priceFeed = manifest.usdcUsdFeed;
  next.hook.sequencerFeed = manifest.sequencerBypass;
  if (next.governance) {
    next.governance.guardian = manifest.guardian;
    next.governance.guardianModule = manifest.guardianModule;
    next.governance.allocator = manifest.allocator;
    next.governance.allocatorGuard = manifest.allocatorGuard;
    next.governance.reporter = manifest.reporter;
    next.governance.roleManager = manifest.roleManager;
    next.governance.timelock48 = manifest.timelock48;
    next.governance.timelock72 = manifest.timelock72;
  }
  next.holders.owner = manifest.owner;
  next.holders.deployer = manifest.deployer;
  if (manifest.proposer2) {
    next.holders.tempSigners = next.holders.tempSigners.map((a) => (lc(a) === lc(prev.owner) ? a : a));
    const oldProposer = next.holders.tempSigners[0];
    if (oldProposer) {
      next.holders.tempSigners = next.holders.tempSigners.map((a) => (lc(a) === lc(oldProposer) ? manifest.proposer2! : a));
      prev.proposer2 = oldProposer;
    }
  }
  next.holders.timelockRoles = next.holders.timelockRoles.map((r) => ({
    ...r,
    holder: rewriteHolder(r.holder, prev, manifest),
  }));
  next.holders.vaultRoles = next.holders.vaultRoles.map((r) => ({
    ...r,
    holder: rewriteHolder(r.holder, prev, manifest),
  }));
  return next;
}
