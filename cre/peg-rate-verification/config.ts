/**
 * Config schemas for both targets. Pure (zod only) so tests can validate the committed JSON files.
 *
 * - Mainnet monitor (`config.simulation.json`): a `chains` array, one entry per chain.
 * - Base Sepolia vault check (`config.sepolia.json`): a `vault` block.
 */
import { z } from "zod";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 20-byte hex address");

export const feedSchema = z.object({
  /** Display pair, e.g. "USDC/USD". */
  pair: z.string(),
  /** "stablecoin" failures are critical; "asset" (ETH, POL, AVAX) failures are warnings. */
  kind: z.enum(["stablecoin", "asset"]),
  address,
  /** Expected decimals() as listed in the Chainlink docs; a mismatch fails the price check. */
  decimals: z.number().int().min(0).max(36),
  heartbeatSeconds: z.number().int().positive(),
  /** Sanity band for the scaled price. For stablecoins this is the peg band. */
  minPrice: z.number().positive(),
  maxPrice: z.number().positive(),
  /** Where the address was verified (Chainlink docs page). */
  source: z.string(),
});

export const chainSchema = z.object({
  /** Short id used in check names, e.g. "base". */
  id: z.string().regex(/^[a-z0-9-]+$/),
  label: z.string(),
  /** CRE chain selector name, e.g. "ethereum-mainnet-base-1". */
  chainName: z.string(),
  chainId: z.number().int().positive(),
  /** Multicall3; every feed/Aave/sequencer read for a chain is one aggregate3 call (one EVM read). */
  multicall3: address,
  feeds: z.array(feedSchema).min(1),
  sequencerUptimeFeed: address.optional(),
  sequencerSource: z.string().optional(),
  aave: z
    .object({
      dataProvider: address,
      usdc: address,
      source: z.string(),
    })
    .optional(),
});

export const monitorSchema = z.object({
  /** Chain whose readings fill the legacy top-level peg/rate/freshness/ethUsd/sequencer fields. */
  primaryChain: z.string(),
  apyMin: z.number().min(0),
  apyMax: z.number().max(10),
  stalenessMarginSeconds: z.number().int().min(0),
  sequencerGracePeriodSeconds: z.number().int().min(0),
  chains: z.array(chainSchema).min(1),
});

export const vaultSchema = z.object({
  vault: address,
  expectedAsset: address,
  // Listed for reference; not read yet.
  strategy: address.optional(),
  hook: address.optional(),
  aUsdc: address.optional(),
  sharePriceMin: z.number().positive(),
  sharePriceMax: z.number().positive(),
});

export const sepoliaSchema = z.object({
  chainName: z.string(),
  usdcUsdFeed: address,
  pegMin: z.number(),
  pegMax: z.number(),
  feedHeartbeatSeconds: z.number().int().positive(),
  stalenessMarginSeconds: z.number().int().min(0),
  vault: vaultSchema,
});

/** Workflow config: common cron schedule plus exactly one of the two profiles. */
export const configSchema = z
  .object({
    cronSchedule: z.string(),
    monitor: monitorSchema.optional(),
    sepolia: sepoliaSchema.optional(),
  })
  .refine((c) => (c.monitor ? 1 : 0) + (c.sepolia ? 1 : 0) === 1, {
    message: 'config must contain exactly one of "monitor" or "sepolia"',
  });

export type FeedConfig = z.infer<typeof feedSchema>;
export type ChainConfig = z.infer<typeof chainSchema>;
export type MonitorConfig = z.infer<typeof monitorSchema>;
export type SepoliaConfig = z.infer<typeof sepoliaSchema>;
export type Config = z.infer<typeof configSchema>;
