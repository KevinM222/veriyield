/**
 * Load the sepoliaV2 profile and overlay addresses from the candidate manifest.
 * CRE's workflow runtime only sees the JSON config, so the committed JSON still
 * carries the same addresses; live Node/bun loaders call this so a cutover is
 * one path change.
 */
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
    return { ...cfg, candidateLive: false };
  }
  return { ...hydrateSepoliaV2(cfg, parseV2CandidateManifest(manifestRaw)), candidateLive: true };
}

export function readCandidateManifest(readText: (path: string) => string, absPath: string): unknown {
  try {
    return JSON.parse(readText(absPath));
  } catch {
    return null;
  }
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
