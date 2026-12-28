/**
 * Pure read / check / encode plan for the CRE keeper write workflow.
 * Encoding reuses creKeeperReport.ts. This file does not call CRE or write on-chain.
 */
import { z } from "zod";
import {
  CRE_KEEPER_GAS_LIMIT,
  V1_TESTNET_KEEPER,
  buildCreKeeperPoke,
  type CreKeeperDecision,
} from "../peg-rate-verification/creKeeperReport";
import {
  creKeeperCalls,
  decodeCreKeeperRead,
  type CreKeeperRead,
  type CreKeeperTarget,
} from "../peg-rate-verification/creKeeperRead";
import type { Call, CallResult } from "../peg-rate-verification/multicall";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const keeperWriteConfigSchema = z.object({
  _note: z.string().optional(),
  schedule: z.string().regex(/^\S+ \S+ \S+ \S+ \S+ \S+$/, "CRE cron needs six fields, seconds first"),
  chainSelectorName: z.literal("ethereum-testnet-sepolia-base-1"),
  readBlock: z.literal("latest"),
  multicall3: address,
  keeper: address,
  /** VeriYieldCreKeeperAdapter. Null until the adapter is deployed. */
  adapter: address.nullable(),
  gasLimit: z.literal("950000"),
  reportExpirySeconds: z.number().int().positive().max(86_400).optional(),
});
export type KeeperWriteConfig = z.infer<typeof keeperWriteConfigSchema>;

export const SKIP_ADAPTER_UNSET =
  "SKIP: VeriYieldCreKeeperAdapter is not deployed and config.adapter is null. No report is encoded and writeReport is not called.";
export const SKIP_ADAPTER_MISSING =
  "SKIP: the configured adapter did not return nonce state (no contract, or a read failed). No report is encoded and writeReport is not called.";

export type KeeperWritePlan = {
  status: "SKIP" | "HOLD" | "WRITE";
  detail: string;
  decision: CreKeeperDecision | null;
  report: `0x${string}` | null;
  gasLimit: "950000";
  sent: false;
  broadcast: false;
};

export function keeperWriteTarget(cfg: KeeperWriteConfig): CreKeeperTarget {
  return {
    chainName: cfg.chainSelectorName,
    multicall3: cfg.multicall3,
    readBlock: "latest",
    keeper: cfg.keeper,
    adapter: cfg.adapter,
  };
}

export function keeperWriteCalls(cfg: KeeperWriteConfig): Call[] {
  return creKeeperCalls(keeperWriteTarget(cfg));
}

export function decodeKeeperWriteRead(
  cfg: KeeperWriteConfig,
  results: CallResult[] | null,
  error: string | undefined,
  nowSeconds: number,
): CreKeeperRead {
  return decodeCreKeeperRead(keeperWriteTarget(cfg), results, error, nowSeconds);
}

/** Decide SKIP / HOLD / WRITE from a decoded read. Does not sign or send. */
export function planKeeperWrite(cfg: KeeperWriteConfig, read: CreKeeperRead): KeeperWritePlan {
  const gasLimit = "950000" as const;
  if (cfg.gasLimit !== "950000" || CRE_KEEPER_GAS_LIMIT !== 950_000) {
    throw new Error("gasLimit must stay 950000, the adapter fork assertion");
  }
  if (!cfg.adapter) {
    return { status: "SKIP", detail: SKIP_ADAPTER_UNSET, decision: null, report: null, gasLimit, sent: false, broadcast: false };
  }
  if (read.readError || !read.adapterState) {
    return {
      status: "SKIP",
      detail: SKIP_ADAPTER_MISSING + (read.readError ? " " + read.readError : ""),
      decision: null,
      report: null,
      gasLimit,
      sent: false,
      broadcast: false,
    };
  }
  const decision = buildCreKeeperPoke({
    readAt: read.readAt,
    keeper: cfg.keeper || V1_TESTNET_KEEPER,
    adapter: cfg.adapter,
    reportExpirySeconds: cfg.reportExpirySeconds,
    preview: read.preview,
    adapterState: read.adapterState,
    errors: read.errors,
  });
  if (!decision.transmit || !decision.report) {
    return {
      status: "HOLD",
      detail: decision.summary,
      decision,
      report: decision.report,
      gasLimit,
      sent: false,
      broadcast: false,
    };
  }
  return {
    status: "WRITE",
    detail: decision.summary,
    decision,
    report: decision.report,
    gasLimit,
    sent: false,
    broadcast: false,
  };
}
