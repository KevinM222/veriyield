/**
 * Shared config for the combined CRE writer. Both handlers read this object.
 * Adapter addresses are placeholders until the contracts are deployed. A config
 * change changes the workflow id, so the rebalancer is gated on-chain, not by a flag.
 */
import { z } from "zod";
import { rebalancerConfigSchema } from "../peg-rate-verification/rebalancer";
import { sentinelConfigSchema } from "../peg-rate-verification/sentinel";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const cron = z.string().regex(/^\S+ \S+ \S+ \S+ \S+ \S+$/, "CRE cron needs six fields, seconds first");

/** No code on Base Sepolia. Simulation reads these and returns SKIP. */
export const PLACEHOLDER_KEEPER_ADAPTER = "0x0000000000000000000000000000000000000001";
export const PLACEHOLDER_REBALANCER_ADAPTER = "0x0000000000000000000000000000000000000002";

export const writerConfigSchema = z.object({
  _note: z.string().optional(),
  chainSelectorName: z.literal("ethereum-testnet-sepolia-base-1"),
  readBlock: z.literal("latest"),
  multicall3: address,
  keeperSchedule: cron,
  rebalancerSchedule: cron,
  keeper: address,
  keeperAdapter: address,
  rebalancerAdapter: address,
  gasLimit: z.literal("950000"),
  reportExpirySeconds: z.number().int().positive().max(86_400),
  vault: address,
  strategy: address,
  guard: address,
  asset: address,
  usdcUsdFeed: address,
  feedHeartbeatSeconds: z.number().int().positive(),
  stalenessMarginSeconds: z.number().int().nonnegative(),
  pegMin: z.number().positive(),
  pegMax: z.number().positive(),
  hook: address,
  guardianModule: address,
  sequencerFeed: address,
  feedLateGraceSeconds: z.number().int().nonnegative(),
  feedCriticalHeadroomSeconds: z.number().int().positive(),
  hookDepegMin: z.number().int().positive(),
  hookDepegMax: z.number().int().positive(),
  sequencerGraceSeconds: z.number().int().positive(),
  /** Writer policy: a shut vault is CRITICAL. The monitor's expectShutdown flag is not copied. */
  expectShutdown: z.literal(false),
  sentinel: sentinelConfigSchema,
  rebalancer: rebalancerConfigSchema,
});
export type WriterConfig = z.infer<typeof writerConfigSchema>;
