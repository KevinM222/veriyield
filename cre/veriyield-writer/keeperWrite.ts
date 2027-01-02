/**
 * Pure read / check / encode plan for handler 0. Encoding reuses creKeeperReport.ts.
 */
import {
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
  gasLimit: string;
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

/** Per-chain write gas. Base Sepolia stays 950000. CRE's cap is 10,000,000. */
export function checkedGasLimit(gasLimit: string): string {
  if (!/^[1-9][0-9]*$/.test(gasLimit)) throw new Error("gasLimit must be a positive integer string");
  const n = BigInt(gasLimit);
  if (n <= 0n || n > 10_000_000n) throw new Error("gasLimit must be between 1 and 10000000");
  return gasLimit;
}

export function planKeeperWrite(cfg: WriterConfig, read: CreKeeperRead, nowSeconds: number): KeeperWritePlan {
  const gasLimit = checkedGasLimit(cfg.gasLimit);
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
