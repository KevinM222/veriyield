import { encodeFunctionResult } from "viem";
import { describe, expect, it } from "vitest";
import { encodeAggregate3 } from "../peg-rate-verification/multicall";
import { creKeeperReadAbi } from "../peg-rate-verification/creKeeperRead";
import { ACTION_POKE, decodeKeeperPokeReport } from "../peg-rate-verification/creKeeperReport";
import configJson from "./config.sepolia.json";
import { RECEIVER_EXECUTION_REVERTED, RECEIVER_EXECUTION_SUCCESS, TX_STATUS_SUCCESS, assertWriteReportOk } from "./writeReportCheck";
import {
  SKIP_ADAPTER_MISSING,
  SKIP_ADAPTER_UNSET,
  decodeKeeperWriteRead,
  keeperWriteCalls,
  keeperWriteConfigSchema,
  planKeeperWrite,
} from "./keeperWrite";

const cfg = keeperWriteConfigSchema.parse(configJson);
const NOW = 1_700_000_000;

const ok = (returnData: string) => ({ success: true as const, returnData: returnData as `0x${string}` });

function previewResult(canReport: boolean, canAllocate: boolean) {
  return ok(
    encodeFunctionResult({
      abi: creKeeperReadAbi.keeper,
      functionName: "preview",
      result: [canReport, canAllocate, 0n, 0n, ("0x" + "00".repeat(32)) as `0x${string}`, ("0x" + "00".repeat(32)) as `0x${string}`],
    }),
  );
}

describe("keeper write config", () => {
  it("is Base Sepolia only, 12h cron, placeholder adapter, gasLimit 950000", () => {
    expect(cfg.chainSelectorName).toBe("ethereum-testnet-sepolia-base-1");
    expect(cfg.schedule).toBe("0 0 */12 * * *");
    expect(cfg.adapter).toBeNull();
    expect(cfg.readBlock).toBe("latest");
    expect(cfg.gasLimit).toBe("950000");
    expect(cfg.keeper.toLowerCase()).toBe("0x50fbcf3d2bf63c923b8f710a82aa919714b06513");
  });
});

describe("read, check, encode", () => {
  it("reads keeper preview only while the adapter address is unset", () => {
    const calls = keeperWriteCalls(cfg);
    expect(calls).toHaveLength(3);
    expect(encodeAggregate3(calls).startsWith("0x")).toBe(true);
  });

  it("SKIPs when the adapter is the placeholder null default", () => {
    const results = [
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.multicall, functionName: "getCurrentBlockTimestamp", result: BigInt(NOW) })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.multicall, functionName: "getBlockNumber", result: 1n })),
      previewResult(true, false),
    ];
    const read = decodeKeeperWriteRead(cfg, results, undefined, NOW);
    const plan = planKeeperWrite(cfg, read);
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toBe(SKIP_ADAPTER_UNSET);
    expect(plan.report).toBeNull();
    expect(plan.broadcast).toBe(false);
  });

  it("SKIPs when a configured adapter cannot be read", () => {
    const withAdapter = { ...cfg, adapter: "0x1111111111111111111111111111111111111111" };
    const calls = keeperWriteCalls(withAdapter);
    expect(calls).toHaveLength(9);
    const read = decodeKeeperWriteRead(withAdapter, null, "multicall failed", NOW);
    const plan = planKeeperWrite(withAdapter, read);
    expect(plan.status).toBe("SKIP");
    expect(plan.detail).toContain(SKIP_ADAPTER_MISSING);
  });

  it("encodes an action-4 poke when the adapter is readable and preview is due", () => {
    const adapter = "0x1111111111111111111111111111111111111111";
    const withAdapter = { ...cfg, adapter };
    const results = [
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.multicall, functionName: "getCurrentBlockTimestamp", result: BigInt(NOW) })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.multicall, functionName: "getBlockNumber", result: 1n })),
      previewResult(true, false),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "lastNonce", result: 0n })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "highestSeenNonce", result: 0n })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "maxNonceGap", result: 1000n })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "paused", result: false })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "CHAIN_SELECTOR", result: 10_344_971_235_874_465_080n })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "KEEPER", result: cfg.keeper as `0x${string}` })),
    ];
    const read = decodeKeeperWriteRead(withAdapter, results, undefined, NOW);
    const plan = planKeeperWrite(withAdapter, read);
    expect(plan.status).toBe("WRITE");
    expect(plan.report).toBeTruthy();
    const decoded = decodeKeeperPokeReport(plan.report!);
    expect(decoded.action).toBe(ACTION_POKE);
    expect(decoded.nonce).toBe(1n);
    expect(decoded.receiver.toLowerCase()).toBe(adapter);
    expect(plan.gasLimit).toBe("950000");
  });

  it("HOLDs when preview says the poke is not due", () => {
    const adapter = "0x1111111111111111111111111111111111111111";
    const withAdapter = { ...cfg, adapter };
    const results = [
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.multicall, functionName: "getCurrentBlockTimestamp", result: BigInt(NOW) })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.multicall, functionName: "getBlockNumber", result: 1n })),
      previewResult(false, false),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "lastNonce", result: 0n })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "highestSeenNonce", result: 0n })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "maxNonceGap", result: 1000n })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "paused", result: false })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "CHAIN_SELECTOR", result: 10_344_971_235_874_465_080n })),
      ok(encodeFunctionResult({ abi: creKeeperReadAbi.adapter, functionName: "KEEPER", result: cfg.keeper as `0x${string}` })),
    ];
    const plan = planKeeperWrite(withAdapter, decodeKeeperWriteRead(withAdapter, results, undefined, NOW));
    expect(plan.status).toBe("HOLD");
    expect(plan.report).toBeTruthy();
  });
});

describe("writeReport reply checks", () => {
  const hash = new Uint8Array(32).fill(7);
  it("accepts SUCCESS with a txHash and a successful receiver execution", () => {
    expect(
      assertWriteReportOk({
        txStatus: TX_STATUS_SUCCESS,
        txHash: hash,
        receiverContractExecutionStatus: RECEIVER_EXECUTION_SUCCESS,
      }).length,
    ).toBe(32);
  });
  it("throws when SUCCESS has no txHash", () => {
    expect(() => assertWriteReportOk({ txStatus: TX_STATUS_SUCCESS })).toThrow(/txHash/);
  });
  it("throws when the receiver execution reverted", () => {
    expect(() =>
      assertWriteReportOk({
        txStatus: TX_STATUS_SUCCESS,
        txHash: hash,
        receiverContractExecutionStatus: RECEIVER_EXECUTION_REVERTED,
      }),
    ).toThrow(/receiver contract execution/);
  });
});
