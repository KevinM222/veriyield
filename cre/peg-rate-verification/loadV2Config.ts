/**
 * Load the sepoliaV2 profile and overlay addresses from the candidate manifest.
 * CRE's workflow runtime only sees the JSON config, so the committed JSON still
 * carries the same addresses; live Node/bun loaders call this so a cutover is
 * one path change.
 */
import { readFileSync as nodeRead } from "node:fs";
const readFileSync = nodeRead as unknown as (path: string, enc: string) => string;
import { configSchema, type Config, type SepoliaV2Config } from "./config";
import {
  V2_CANDIDATE_MANIFEST,
  candidateManifestIsLive,
  hydrateSepoliaV2,
  parseV2CandidateManifest,
} from "./v2CandidateManifest";

export function hydrateV2Profile(cfg: SepoliaV2Config, manifestRaw: unknown): SepoliaV2Config {
  const path = cfg.candidateManifest || cfg.manifest;
  if (path !== V2_CANDIDATE_MANIFEST) {
    throw new Error(`sepoliaV2.candidateManifest ${path} != V2_CANDIDATE_MANIFEST ${V2_CANDIDATE_MANIFEST}`);
  }
  if (!candidateManifestIsLive(manifestRaw)) {
    // Keep watching the current v2 deployment. The pending candidate is a note,
    // not a reason to skip checks.
    return { ...cfg, candidateLive: false };
  }
  // A live candidate is the fresh vault. It is expected to be open.
  return {
    ...hydrateSepoliaV2(cfg, parseV2CandidateManifest(manifestRaw)),
    candidateLive: true,
    expectShutdown: false,
  };
}

export function readCandidateManifest(readText: (path: string) => string, absPath: string): unknown {
  try {
    return JSON.parse(readText(absPath));
  } catch {
    return null;
  }
}

/**
 * Shared disk load for the dashboard routes. The redeploy candidate is
 * gitignored and absent until broadcast; a missing or unreadable file is
 * pending (`null`), never a throw.
 */
export function loadCandidateManifestFromDisk(
  repoRoot: string = process.cwd(),
  readText: (path: string) => string = defaultReadText,
): unknown {
  const abs = candidateManifestAbs(repoRoot, { candidateManifest: V2_CANDIDATE_MANIFEST, manifest: V2_CANDIDATE_MANIFEST });
  return readCandidateManifest(readText, abs);
}

function defaultReadText(path: string): string {
  return readFileSync(path, "utf8");
}

export function parseAndHydrateV2Config(configRaw: unknown, manifestRaw: unknown): Config {
  const cfg = configSchema.parse(configRaw);
  if (!cfg.sepoliaV2) throw new Error('config has no "sepoliaV2" profile');
  return { ...cfg, sepoliaV2: hydrateV2Profile(cfg.sepoliaV2, manifestRaw) };
}

export function candidateManifestAbs(repoRoot: string, cfg: { candidateManifest?: string; manifest: string }): string {
  const rel = cfg.candidateManifest || cfg.manifest || V2_CANDIDATE_MANIFEST;
  return `${repoRoot.replace(/\/$/, "")}/${rel}`;
}
