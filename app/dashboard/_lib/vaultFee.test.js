import { describe, expect, it } from "vitest";
import {
  FEE_UNAVAILABLE_LINE,
  TESTNET_NO_FEE_LINE,
  feeCapableVaultForChain,
  formatFeeLine,
  readFeeLine,
  testnetV1Strategy,
} from "./vaultFee";

const STRATEGY = "0x1111111111111111111111111111111111111111";
const SAFE = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";

function feeClient(values, calls = []) {
  return {
    async getBlockNumber() {
      calls.push({ functionName: "getBlockNumber" });
      if (values.block instanceof Error) throw values.block;
      return values.block ?? 100n;
    },
    async readContract(call) {
      calls.push(call);
      const value = values[call.functionName];
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

const LIVE = {
  performanceFee: 800,
  performanceFeeRecipient: SAFE,
  balanceOf: 12_500_000n,
  convertToAssets: 12_750_000n,
};

describe("vault card fee line", () => {
  it("shows the fixed testnet line, and no chain has a fee-capable vault configured yet", () => {
    expect(TESTNET_NO_FEE_LINE).toBe("Fees: 0% (testnet)");
    expect(feeCapableVaultForChain(8453)).toBeNull();
    expect(feeCapableVaultForChain(84532)).toBeNull();
    expect(feeCapableVaultForChain(undefined)).toBeNull();
    expect(testnetV1Strategy()).toBe("0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd");
  });

  it("only accepts a configured fee-capable strategy address", () => {
    expect(feeCapableVaultForChain(8453, { 8453: { strategy: STRATEGY, safe: SAFE } })).toEqual({ strategy: STRATEGY, safe: SAFE });
    expect(feeCapableVaultForChain(8453, { 8453: { strategy: "0x0000000000000000000000000000000000000000" } })).toBeNull();
    expect(feeCapableVaultForChain(8453, { 8453: { strategy: STRATEGY } })).toEqual({ strategy: STRATEGY, safe: null });
  });

  it("formats the live mainnet fee with Kevin's wording", () => {
    expect(formatFeeLine({ feeBps: 800, recipient: SAFE, accruedAssets: 12_750_000n, safe: SAFE }))
      .toBe("Fees: 8% of profit (max 25%) · goes to VeriYield Safe · accrued 12.75 USDC · fee changes take 72 hours");
    expect(formatFeeLine({ feeBps: 0, recipient: SAFE, accruedAssets: 0n }))
      .toBe("Fees: 0% of profit (max 25%) · goes to VeriYield Safe · accrued 0 USDC · fee changes take 72 hours");
    expect(formatFeeLine({ feeBps: 2_500, recipient: SAFE, accruedAssets: 1_000_000_000n }))
      .toContain("Fees: 25% of profit (max 25%)");
    expect(formatFeeLine({ feeBps: 825, recipient: SAFE, accruedAssets: 0n })).toContain("Fees: 8.25% of profit");
  });

  it("never shows a fake fee: unread, out-of-range, or missing recipient is Unavailable", () => {
    expect(formatFeeLine({ feeBps: undefined, recipient: SAFE, accruedAssets: 0n })).toBe(FEE_UNAVAILABLE_LINE);
    expect(formatFeeLine({ feeBps: 2_501, recipient: SAFE, accruedAssets: 0n })).toBe(FEE_UNAVAILABLE_LINE);
    expect(formatFeeLine({ feeBps: 800, recipient: "0x0000000000000000000000000000000000000000", accruedAssets: 0n })).toBe(FEE_UNAVAILABLE_LINE);
    expect(formatFeeLine({ feeBps: 800, recipient: SAFE, accruedAssets: null })).toContain("accrued Unavailable");
  });

  it("does not call a different recipient the VeriYield Safe", () => {
    expect(formatFeeLine({ feeBps: 800, recipient: OTHER, accruedAssets: 0n, safe: SAFE }))
      .toContain("goes to the fee recipient 0x3333…3333");
  });

  it("reads the fee, recipient, and accrued fee shares at one block", async () => {
    const calls = [];
    const line = await readFeeLine(feeClient(LIVE, calls), { strategy: STRATEGY, safe: SAFE });
    expect(line).toBe("Fees: 8% of profit (max 25%) · goes to VeriYield Safe · accrued 12.75 USDC · fee changes take 72 hours");
    const reads = calls.filter((call) => call.functionName !== "getBlockNumber");
    expect(reads.map((call) => call.functionName)).toEqual(["performanceFee", "performanceFeeRecipient", "balanceOf", "convertToAssets"]);
    for (const call of reads) {
      expect(call.address).toBe(STRATEGY);
      expect(call.blockNumber).toBe(100n);
    }
    expect(reads[2].args).toEqual([SAFE]);
    expect(reads[3].args).toEqual([12_500_000n]);
  });

  it("shows Unavailable when the strategy has no fee getter (a revert), never 8%", async () => {
    const revert = Object.assign(new Error("Execution reverted."), { name: "ContractFunctionExecutionError" });
    const line = await readFeeLine(feeClient({ ...LIVE, performanceFee: revert }), { strategy: STRATEGY });
    expect(line).toBe(FEE_UNAVAILABLE_LINE);
    expect(await readFeeLine(feeClient(LIVE), { strategy: null })).toBe(FEE_UNAVAILABLE_LINE);
  });

  it("keeps the fee when only the accrued amount could not be read", async () => {
    const line = await readFeeLine(feeClient({ ...LIVE, convertToAssets: new Error("rpc") }), { strategy: STRATEGY });
    expect(line).toContain("Fees: 8% of profit (max 25%)");
    expect(line).toContain("accrued Unavailable");
  });
});
