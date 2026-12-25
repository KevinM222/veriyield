/**
 * Config schemas for both targets. Pure (zod only) so tests can validate the committed JSON files.
 *
 * - Mainnet monitor (`config.simulation.json`): a `chains` array, one entry per chain.
 * - Base Sepolia vault check (`config.sepolia.json`): a `vault` block.
 */
import { z } from "zod";
import { creKeeperConfigSchema } from "./creKeeperReport";
import { keeperConfigSchema } from "./keeper";
import { rebalancerConfigSchema } from "./rebalancer";
import { rebalancerExecuteConfigSchema } from "./creRebalancerReport";
import { sentinelConfigSchema } from "./sentinel";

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
  /** The vault's deposit hook rejects the feed round at heartbeat + this margin (BaseConstants.STALENESS = 86,400 + 3,600). */
  stalenessMarginSeconds: z.number().int().min(0),
  /** Early warning: warn once the round is older than heartbeat + this (default 300; observed daily jitter is under 100 s). */
  feedLateGraceSeconds: z.number().int().min(0).optional(),
  /** Early warning: critical once the round is within this many seconds of the vault's cutoff (heartbeat + margin). */
  feedCriticalHeadroomSeconds: z.number().int().min(0).optional(),
  vault: vaultSchema,
  /**
   * CRE keeper adapter dry run (creKeeperReport.ts). Read only by keeper:cre. Absent, or adapter null:
   * the live dry run is a labeled preview, because VeriYieldCreKeeperAdapter is not deployed.
   */
  creKeeper: creKeeperConfigSchema.optional(),
});

/**
 * Base Sepolia v2 vault profile (config.sepolia-v2.json, target sepolia-v2-settings). The v2 contracts expose the
 * same ABI as v1 (TestnetVault, OracleDepositHook, GuardianModule, ...), so this is a full `sepoliaSchema` block
 * (vault, governance, flow, backing, feed) plus the v2-only expectations below. Read-only.
 */
const roleName = z.enum(["ADMIN", "PROPOSER", "EXECUTOR", "CANCELLER"]);
export const sepoliaV2Schema = sepoliaSchema
  .extend({
    /** Where the v2 addresses were published (drift-tested against contracts/deployments/base-sepolia.v2.json). */
    manifest: z.string(),
    /**
     * THE cutover switch. Live loaders overlay vault / governance / holder
     * addresses from this repo-relative manifest. Keep it equal to
     * `V2_CANDIDATE_MANIFEST` in v2CandidateManifest.ts.
     */
    candidateManifest: z.string().min(1),
    /**
     * Set by live loaders. false: the candidate file is missing or not a live
     * broadcast. Checks still run against the current v2 deployment in
     * `manifest` (`contracts/deployments/base-sepolia.v2.json`). true: overlay
     * addresses from the live candidate.
     */
    candidateLive: z.boolean().optional(),
    /**
     * true: the watched deployment is the current v2 vault, deliberately shut
     * down on 16 Dec 2026 (first shut block 72,539,597) ahead of the fresh
     * redeploy. Shutdown checks pass only while that vault stays shut, and
     * fail if it is unexpectedly open.
     * false: the watched vault must be open. Live loaders set this when a
     * candidate manifest is a live broadcast, so a fresh vault is not judged
     * against the retired vault's expected shutdown.
     */
    expectShutdown: z.boolean(),
    hook: z.object({
      /** Hook's `priceFeed()` / `sequencerFeed()` must equal these (feed = usdcUsdFeed). */
      priceFeed: address,
      sequencerFeed: address,
      /** DEPEG_MIN / DEPEG_MAX of BaseConstants.sol (8 decimals); a drift test compares them. */
      depegMin: z.number().int().positive(),
      depegMax: z.number().int().positive(),
      /** SEQUENCER_GRACE of BaseConstants.sol. */
      sequencerGraceSeconds: z.number().int().min(0),
      /** Warn once the feed is this many seconds past its heartbeat (the hook rejects at heartbeat + margin). */
      feedLateGraceSeconds: z.number().int().min(0),
      /** `TESTNET_PROFILE()` must read this. */
      expectTestnetProfile: z.boolean(),
    }),
    timelocks: z.object({
      /** The delay the names "48h" / "72h" imply. A lower on-chain minDelay is reported as a warning. */
      expectedMinDelay48Seconds: z.number().int().positive(),
      expectedMinDelay72Seconds: z.number().int().positive(),
    }),
    /** Role holders. `self` means the timelock itself (OpenZeppelin: the timelock administers itself). */
    holders: z.object({
      owner: address,
      deployer: address,
      /** Temporary testnet signers (see the revoke runbook). Holding roles is reported as informational. */
      tempSigners: z.array(address),
      timelockRoles: z.array(
        z.object({
          holder: z.union([z.literal("self"), address]),
          label: z.string(),
          expected: z.array(roleName),
          /** Temporary key: a mismatch is a warning, not critical. */
          temporary: z.boolean().optional(),
        }),
      ),
      /** Expected `vault.roles(address)` bit masks (VaultRoles.sol). Any other listed holder must be 0. */
      vaultRoles: z.array(z.object({ holder: address, label: z.string(), mask: z.number().int().min(0) })),
    }),
    /** Agent 1 (Risk & Depeg Sentinel) thresholds. Absent: the report carries no sentinel block (sentinel.ts). */
    sentinel: sentinelConfigSchema.optional(),
    /** Agent 2 (Keeper / Reporter) policy. Absent: the report carries no keeper block and no keeper read (keeper.ts). */
    keeper: keeperConfigSchema.optional(),
    /** Agent 3A (Rebalancer, propose-only) policy. Read only by rebalancer:propose; the CRE workflow ignores it (rebalancer.ts). */
    rebalancer: rebalancerConfigSchema.optional(),
    /** Agent 3B (Rebalancer execute). Absent: no 3B decision. executeEnabled stays false in committed config. */
    rebalancerExecute: rebalancerExecuteConfigSchema.optional(),
  })
  .refine((c) => c.hook.priceFeed.toLowerCase() === c.usdcUsdFeed.toLowerCase(), { message: "hook.priceFeed must equal usdcUsdFeed" })
  .refine((c) => c.hook.depegMin < c.hook.depegMax, { message: "hook.depegMin must be below depegMax" });

const base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "must be a base58 Solana address");

/** One Chainlink Data Feed on Solana. The price lives in the feed's Store "Transmissions" account. */
export const solanaFeedSchema = z.object({
  /** Display pair, also the identity check: must equal the on-chain description (e.g. "SOL / USD"). */
  pair: z.string().min(1).max(32),
  /** Short id used in check names, e.g. "sol-usd". */
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** Transmissions account (owned by the Store program): where the latest round is read. */
  transmissionsAccount: base58,
  /** OCR2 aggregator account ("contractAddress" in Chainlink's directory). Documentation only; not read. */
  aggregatorAccount: base58.optional(),
  /** Expected decimals; a mismatch fails the identity check. */
  decimals: z.number().int().min(0).max(36),
  heartbeatSeconds: z.number().int().positive(),
  /** Sanity band for the scaled price. */
  minPrice: z.number().positive(),
  maxPrice: z.number().positive(),
  /** "stablecoin" band/freshness failures are critical; "asset" ones are warnings. */
  kind: z.enum(["stablecoin", "asset"]),
  /** Where the address was verified (Chainlink docs / reference data directory). */
  source: z.string(),
});

/** Compare one Solana feed with the same pair on an EVM chain (read through Multicall3, 1 EVM read). */
export const solanaCrossCheckSchema = z
  .object({
    /** Solana feed id this check compares (a `solanaFeedSchema.id`). */
    feedId: z.string(),
    chainName: z.string(),
    multicall3: address,
    feed: address,
    decimals: z.number().int().min(0).max(36),
    heartbeatSeconds: z.number().int().positive(),
    /** Absolute difference over the EVM price, in bps. Above this fails as a warning. */
    warnDeviationBps: z.number().positive().max(10_000),
    criticalDeviationBps: z.number().positive().max(10_000).optional(),
    source: z.string(),
  })
  .refine((c) => c.criticalDeviationBps === undefined || c.criticalDeviationBps >= c.warnDeviationBps, {
    message: "criticalDeviationBps must be >= warnDeviationBps",
  });

/** Solana read-only monitor (config.solana.json, target solana-settings). */
export const solanaSchema = z
  .object({
    /** CRE chain name, e.g. "solana-mainnet". */
    chainName: z.string(),
    /** Must equal the SDK's selector for chainName; checked in code, kept here so the config is explicit. */
    chainSelector: z.string().regex(/^\d+$/),
    /** Read consistency. "finalized" trails ~13s on Solana; "confirmed" is faster. */
    commitment: z.enum(["finalized", "confirmed"]).optional(),
    /** Program that must own every Transmissions account (the Chainlink Data Feeds Store program). */
    storeProgram: base58,
    stalenessMarginSeconds: z.number().int().min(0),
    /**
     * Slack on the EVM side of a Solana cross-check. The Solana profile margin
     * (120 s) matches the 180 s Solana heartbeat. The Ethereum SOL/USD feed
     * heartbeats every 86,400 s, so it uses the same 3,600 s EVM margin as the
     * mainnet monitor. Absent: fall back to stalenessMarginSeconds.
     */
    crossCheckStalenessMarginSeconds: z.number().int().min(0).optional(),
    feeds: z.array(solanaFeedSchema).min(1).max(10),
    crossChecks: z.array(solanaCrossCheckSchema).optional(),
  })
  .refine((s) => new Set(s.feeds.map((f) => f.id)).size === s.feeds.length, { message: "feed ids must be unique" })
  .refine((s) => (s.crossChecks ?? []).every((c) => s.feeds.some((f) => f.id === c.feedId)), {
    message: "every crossChecks[].feedId must name a feed",
  })
  .refine((s) => s.feeds.every((f) => f.minPrice < f.maxPrice), { message: "minPrice must be below maxPrice" });

/** Workflow config: common cron schedule plus exactly one of the four profiles. */
export const configSchema = z
  .object({
    // Six-field CRE cron (seconds first). CRE's fastest allowed interval is 30s.
    cronSchedule: z.string().regex(/^\S+( \S+){5}$/, "cron must have six fields (seconds first)"),
    alerting: alertingSchema.optional(),
    monitor: monitorSchema.optional(),
    sepolia: sepoliaSchema.optional(),
    sepoliaV2: sepoliaV2Schema.optional(),
    solana: solanaSchema.optional(),
  })
  .refine((c) => (c.monitor ? 1 : 0) + (c.sepolia ? 1 : 0) + (c.sepoliaV2 ? 1 : 0) + (c.solana ? 1 : 0) === 1, {
    message: 'config must contain exactly one of "monitor", "sepolia", "sepoliaV2" or "solana"',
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
export type SepoliaV2Config = z.infer<typeof sepoliaV2Schema>;
export type SolanaFeedConfig = z.infer<typeof solanaFeedSchema>;
export type SolanaConfig = z.infer<typeof solanaSchema>;
export type Config = z.infer<typeof configSchema>;
