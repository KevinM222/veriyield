/**
 * Pure read / check / encode plan for handler 0. Encoding reuses creKeeperReport.ts.
 */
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
import type { WriterConfig } from "./config";

export const SKIP_KEEPER_ADAPTER =
  "SKIP: VeriYieldCreKeeperAdapter did not return nonce state (placeholder address, no contract, or a read failed). No report is encoded and writeReport is not called.";

export type KeeperWritePlan = {
  handler: "keeper";
  status: "SKIP" | "HOLD" | "WRITE";
  detail: string;
  decision: CreKeeperDecision | null;
  report: `0x${string}` | null;
  gasLimit: "950000";
  sent: false;
  broadcast: false;
};

export function keeperWriteTarget(cfg: WriterConfig): CreKeeperTarget {
  return {
    chainName: cfg.chainSelectorName,
    multicall3: cfg.multicall3,
    readBlock: "latest",
    keeper: cfg.keeper,
    adapter: cfg.keeperAdapter,
  };
}

export function keeperWriteCalls(cfg: WriterConfig): Call[] {
  return creKeeperCalls(keeperWriteTarget(cfg));
}

export function decodeKeeperWriteRead(
  cfg: WriterConfig,
  results: CallResult[] | null,
  error: string | undefined,
  nowSeconds: number,
): CreKeeperRead {
  return decodeCreKeeperRead(keeperWriteTarget(cfg), results, error, nowSeconds);
}

export function planKeeperWrite(cfg: WriterConfig, read: CreKeeperRead, nowSeconds: number): KeeperWritePlan {
  const gasLimit = "950000" as const;
  if (cfg.gasLimit !== "950000" || CRE_KEEPER_GAS_LIMIT !== 950_000) {
    throw new Error("gasLimit must stay 950000, the adapter fork assertion");
  }
  if (read.readError || !read.adapterState) {
    return {
      handler: "keeper",
      status: "SKIP",
      detail: SKIP_KEEPER_ADAPTER + (read.readError ? " " + read.readError : ""),
      decision: null,
      report: null,
      gasLimit,
      sent: false,
      broadcast: false,
    };
  }
  const decision = buildCreKeeperPoke({
    readAt: nowSeconds,
    keeper: cfg.keeper || V1_TESTNET_KEEPER,
    adapter: cfg.keeperAdapter,
    reportExpirySeconds: cfg.reportExpirySeconds,
    preview: read.preview,
    adapterState: read.adapterState,
    errors: read.errors,
  });
  if (!decision.transmit || !decision.report) {
    return {
      handler: "keeper",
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
    handler: "keeper",
    status: "WRITE",
    detail: decision.summary,
    decision,
    report: decision.report,
    gasLimit,
    sent: false,
    broadcast: false,
  };
}
