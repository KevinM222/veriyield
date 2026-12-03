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

/** Cross-chain divergence check for one pair (e.g. USDC/USD read on every chain). */
export const crossCheckSchema = z
  .object({
    pair: z.string(),
    /** Spread above this (max-min over median, in bps) fails as a warning. */
    warnSpreadBps: z.number().positive().max(10_000),
    /** Optional: spread above this fails as critical. */
    criticalSpreadBps: z.number().positive().max(10_000).optional(),
    /** Fewer readable chains than this fails the check (default 2). */
    minChains: z.number().int().min(2).optional(),
  })
  .refine((c) => c.criticalSpreadBps === undefined || c.criticalSpreadBps >= c.warnSpreadBps, {
    message: "criticalSpreadBps must be >= warnSpreadBps",
  });

const relayUrl = z
  .string()
  // No URL/URLSearchParams globals in QuickJS, so validate with a regex. https only, except local
  // loopback for testing a relay on your own machine during simulation.
  .regex(/^(https:\/\/[^\s/$.?#][^\s]*|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[^\s]*)?)$/, "must be https:// (or http://127.0.0.1 / localhost for local tests)");

/**
 * Optional alert delivery. OFF by default in every committed config. When enabled, a failing run
 * POSTs one JSON alert to `relayUrl` (a user-owned relay that authenticates, rate-limits and
 * deduplicates; do not point it straight at a chat webhook) through the CRE HTTP capability.
 */
export const alertingSchema = z
  .object({
    enabled: z.boolean(),
    relayUrl: z.union([z.literal(""), relayUrl]),
    /** Lowest overall severity that is sent: "warning" sends warnings and criticals. */
    minSeverity: z.enum(["warning", "critical"]),
    /** Same failure set inside one window shares a dedupe key (relay drops repeats). */
    dedupeWindowSeconds: z.number().int().min(60).max(86_400),
  })
  .refine((a) => !a.enabled || a.relayUrl !== "", { message: "alerting.enabled requires a relayUrl" });

export const monitorSchema = z.object({
  /** Chain whose readings fill the legacy top-level peg/rate/freshness/ethUsd/sequencer fields. */
  primaryChain: z.string(),
  apyMin: z.number().min(0),
  apyMax: z.number().max(10),
  stalenessMarginSeconds: z.number().int().min(0),
  sequencerGracePeriodSeconds: z.number().int().min(0),
  chains: z.array(chainSchema).min(1),
  crossChecks: z.array(crossCheckSchema).optional(),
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

/** Backing cross-check: vault cash + strategy assets vs the vault's booked totalAssets. */
export const backingSchema = z.object({
  /** Backing may fall short of totalAssets by at most this many bps (rounding) before it fails. */
  shortfallToleranceBps: z.number().min(0).max(1_000),
  /** Unreported gain (backing above booked totalAssets) above this fails as a warning. */
  maxUnreportedGainBps: z.number().positive().max(10_000),
});

/**
 * Read-only coverage of the guardian / allocator-guard / reporter / deposit-hook contracts.
 * Addresses come from contracts/deployments/base-sepolia.json (config.test.ts fails on drift);
 * `allocatorExpected` pins the allocator guard's limits so any LOOSENING is flagged.
 */
export const governanceSchema = z.object({
  guardian: address,
  guardianModule: address,
  allocator: address,
  allocatorGuard: address,
  reporter: address,
  roleManager: address,
  timelock48: address,
  timelock72: address,
  allocatorExpected: z.object({
    capAbs: z.number().int().positive(),
    capBps: z.number().int().min(1).max(10_000),
    epochMoveBps: z.number().int().min(1).max(10_000),
    cooldown: z.number().int().min(0),
    minIdleBps: z.number().int().min(0).max(10_000),
  }),
  /** Warn when totalAssets / hook cap reaches this many bps. */
  capUtilizationWarnBps: z.number().int().min(1).max(10_000),
  /** Warn when the strategy's last report on the vault is older than this. */
  maxReportAgeSeconds: z.number().int().positive(),
});

/**
 * Flow reconciliation (flow.ts): units are raw 6-decimal USDC units (1_000_000 = 1 USDC).
 * Optional; absent means the flow checks are skipped.
 */
export const flowSchema = z.object({
  /** USDC the vault may be short of its booked idle before this fails (rounding). */
  cashShortfallToleranceUnits: z.number().int().min(0),
  /** Warn when the vault holds more USDC than it books as idle by more than this. */
  cashSurplusWarnUnits: z.number().int().min(0),
  /** Allowed rounding difference between the vault's conversion functions and its totals. */
  conversionToleranceUnits: z.number().int().min(0),
  /** Minimum shares that must stay locked at the dead address (the launch seed). */
  seedSharesMin: z.number().int().min(0),
  /** One withdrawal of this size (capped at totalAssets) must be payable from idle + Aave right now. */
  maxSingleWithdrawalUnits: z.number().int().positive(),
  /** Warn when the block this run read is older than this. */
  maxReadLagSeconds: z.number().int().positive(),
});

export const sepoliaSchema = z.object({
  /**
   * Block the Sepolia reads use. "finalized" (when omitted) is the safest for prices but on Base Sepolia
   * trails the head by ~20+ minutes, so a flow that opens and closes inside that window is never
   * seen. "latest" shows current state; on a testnet vault monitor that is the better trade.
   */
  readBlock: z.enum(["finalized", "latest"]).optional(),
  chainName: z.string(),
  /** Multicall3 on Base Sepolia; all Sepolia reads go through one aggregate3 call. */
  multicall3: address,
  backing: backingSchema,
  governance: governanceSchema.optional(),
  flow: flowSchema.optional(),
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
    // Six-field CRE cron (seconds first). CRE's fastest allowed interval is 30s.
    cronSchedule: z.string().regex(/^\S+( \S+){5}$/, "cron must have six fields (seconds first)"),
    alerting: alertingSchema.optional(),
    monitor: monitorSchema.optional(),
    sepolia: sepoliaSchema.optional(),
  })
  .refine((c) => (c.monitor ? 1 : 0) + (c.sepolia ? 1 : 0) === 1, {
    message: 'config must contain exactly one of "monitor" or "sepolia"',
  });

export type CrossCheckConfig = z.infer<typeof crossCheckSchema>;
export type AlertingConfig = z.infer<typeof alertingSchema>;
export type FlowConfig = z.infer<typeof flowSchema>;
export type GovernanceConfig = z.infer<typeof governanceSchema>;
export type BackingConfig = z.infer<typeof backingSchema>;
export type FeedConfig = z.infer<typeof feedSchema>;
export type ChainConfig = z.infer<typeof chainSchema>;
export type MonitorConfig = z.infer<typeof monitorSchema>;
export type SepoliaConfig = z.infer<typeof sepoliaSchema>;
export type Config = z.infer<typeof configSchema>;
